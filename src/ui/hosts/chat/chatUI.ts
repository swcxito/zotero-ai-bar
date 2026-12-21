/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatUI.ts
 *
 * This file is part of Zotero AI Bar.
 */

import type { ChatBackendKind, ChatMessageSnapshot, ChatViewCommands } from '../../../types/chatUIMessage';
import type { Session, TokenUsage } from '../../../modules/chatManager';
import type { AskUserPayload } from '../../../utils/agentSchemas';
import type { RequestToken } from '../../../modules/turnHistory';
import { metadataItem, creatorNames } from '../../../utils/attachments';
import { windowServices } from '../../../runtime/windowServices';
import { getChatUI, ownChatView, releaseChatTree, releaseChatView } from '../../../runtime/chatRuntime';
import { ChatBox, clearChatMessages, getBoundScroller, getChatMessageView } from './messages';
import { renderMarkdown } from '../../../utils/markdown';
import { updateMarkdownContent } from '../../../utils/markdownContent';
import { ensureSkinStyles, registerChatSkinRoot } from '../../../utils/chatSkin';
import { getString } from '../../../utils/locale';
import { showChatImages } from './imagePreview';
import { broadcastContextTokens, broadcastStreaming } from './inputArea';
import { getActiveModelContextLimit, saveV2Config } from '../../../utils/providers';
import { contextTokenInfo, normalizeUsage } from '../../../utils/tokenUsage';
import { openCitation } from '../../../modules/citationAction';
import { getItemFullTextByPage } from '../../../utils/zoteroItemAccess';
import { commitTurnHistory } from '../../../modules/turnHistory';
import {
  createUnifiedStreamRunner,
  sharedAskUserRegistry,
  sharedDisplayPayloadStore,
  type UnifiedStreamRunner,
} from '../../../modules/uiMessageStream';
import { chatStreamStore } from '../../../modules/chatStreamStore';

if (typeof Zotero !== 'undefined') Zotero.debug?.('[zaibar-chatUI] module loaded');

let transcriptRenderSequence = 0;

function matchesRequestSession(session: Session, token?: RequestToken): boolean {
  if (!token) return true;
  return session.id === token.sessionId && session.pending === token.pending && session.pending.requestId === token.requestId;
}

/**
 * Create the host command bridge passed into window-scoped Svelte chat views.
 * Every command executes in the host context using plain serializable arguments
 * so no Promises, Sessions, or cross-window DOM nodes enter message snapshots.
 */
export function createChatViewCommands(options: {
  sessionId?: string;
  getSession?: () => Session | undefined;
  getContainer?: () => HTMLElement | null | undefined;
  sourceTabId?: string;
}): ChatViewCommands {
  const resolveSession = () => options.getSession?.() ?? (options.sessionId ? addon.chatManager?.sessionsMap.get(options.sessionId) : undefined);

  return {
    renderMarkdown: (text, itemId, context) => renderMarkdown(text, itemId, context),
    patchMarkdown: (root, html) => updateMarkdownContent(root, html, attachMarkdownHandlers),
    releaseMarkdownTree: (root) => releaseChatTree(root),
    resolvePayload: (payloadRef) => sharedDisplayPayloadStore.get(payloadRef),
    submitAsk: (requestId, answers) => {
      sharedAskUserRegistry.submit(requestId, answers);
    },
    openImage: (anchor, images, index) => {
      const session = resolveSession();
      showChatImages(anchor, images, index, options.sourceTabId ?? session?.sourceTabId);
    },
    openUrl: (url) => {
      if (!/^https?:\/\//i.test(url.trim())) return;
      try {
        const parsed = new URL(url.trim());
        if (parsed.hostname && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
          Zotero.launchURL(parsed.href);
        }
      } catch {
        // Ignore malformed URLs.
      }
    },
    copyText: (text) => {
      if (!text) return false;
      new ztoolkit.Clipboard().addText(text, 'text/plain').copy();
      return true;
    },
    retryMessage: () => {
      const session = resolveSession();
      if (session) void addon.chatManager.regenerateLastResponse(session);
    },
    onContentChange: () => {
      const container = options.getContainer?.();
      if (!container) return;
      const scroller = getBoundScroller(container);
      if (!scroller) return;
      const segments = container.querySelectorAll<HTMLElement>('[data-chat-role="assistant"]:last-of-type .chat-message > .chat-message-content');
      scroller.follow(segments.length ? segments[segments.length - 1] : null);
    },
  };
}

/**
 * Rebuild a completed, text-only transcript loaded from local history.
 * For store-bound `ChatSessionPage` containers, hydrates `chatStreamStore`
 * directly; for bare DOM containers (legacy history unit tests), renders via
 * `Message.svelte` without leaking concurrent overlapping renders.
 */
export async function renderPersistedTranscript(session: Session, container: HTMLElement, force = false): Promise<void> {
  const conversationId = session.conversationId || '';
  if (getBoundScroller(container)) {
    chatStreamStore.hydratePersistedTurns(session.id, conversationId, session.persistedTurns, force);
    return;
  }

  if (!force && container.dataset.conversationId === conversationId) return;
  container.dataset.conversationId = conversationId;
  clearChatMessages(container);
  const renderToken = String(++transcriptRenderSequence);
  container.dataset.renderToken = renderToken;
  const isCurrentRender = () =>
    container.dataset.renderToken === renderToken &&
    container.dataset.conversationId === conversationId &&
    (session.conversationId || '') === conversationId &&
    container.isConnected;

  const turns = session.persistedTurns.map((turn) => ({ ...turn }));
  const itemId = session.itemId;
  const commands = createChatViewCommands({ sessionId: session.id, getSession: () => session, getContainer: () => container });

  for (let i = 0; i < turns.length; i++) {
    const turn = turns[i];
    if (!isCurrentRender()) return;
    const html = await renderMarkdown(turn.assistantMarkdown, itemId);
    if (!isCurrentRender()) return;
    if (turn.userText) {
      const userBox = ChatBox({
        doc: container.ownerDocument,
        isUser: true,
        message: {
          text: turn.userText,
          images: [],
          reference: turn.referenceText?.trim() ? turn.referenceText : undefined,
        },
      });
      container.appendChild(userBox);
    }
    const snapshot: ChatMessageSnapshot = {
      revision: 1,
      message: {
        id: `saved:${turn.id || i}`,
        role: 'assistant',
        parts: [{ type: 'text', text: turn.assistantMarkdown, state: 'done' }],
        metadata: {
          sessionId: session.id,
          requestId: 0,
          messageId: `saved:${turn.id || i}`,
          backend: 'saved',
          sourceLabel: turn.sourceLabel,
          translationPreview: !turn.userText ? turn.referenceText : undefined,
          completed: true,
        },
      },
      partMeta: [{ key: `saved-text:${turn.id || i}` }],
      answerMarkdown: turn.assistantMarkdown,
      previewText: turn.assistantMarkdown.replace(/\s+/g, ' ').trim(),
      started: true,
      complete: true,
      aborted: false,
      retryDisabled: true,
    };
    const pop = ChatBox({
      doc: container.ownerDocument,
      source: turn.sourceLabel,
      response: 'saved',
      snapshot,
      itemId,
      commands,
    });
    container.appendChild(pop);
    const content = pop.querySelector<HTMLElement>('.chat-message-content');
    if (content) {
      content.innerHTML = html;
      attachMarkdownHandlers(content);
    }
  }
  if (isCurrentRender()) container.scrollTop = container.scrollHeight;
}

/** Wire interactions for rendered Markdown. Safe to call repeatedly. */
export function attachMarkdownHandlers(root: HTMLElement): void {
  attachCodeBlockHandlers(root);
  attachMarkdownLinkHandlers(root);

  const spans = [
    ...(root.matches('.zaibar-cite:not([data-bound])') ? [root] : []),
    ...root.querySelectorAll<HTMLElement>('.zaibar-cite:not([data-bound])'),
  ];
  for (const span of spans) {
    span.setAttribute('data-bound', '1');
    const navigate = (chooseAttachment = false) => {
      const itemId = parseInt(span.getAttribute('data-item-id') || '', 10);
      if (!Number.isFinite(itemId)) return;
      const lineStr = span.getAttribute('data-line');
      const pageStr = span.getAttribute('data-page');
      if (lineStr) {
        const line = parseInt(lineStr, 10);
        void resolveLineToPage(itemId, line).then((page) => openCitation(itemId, page, chooseAttachment));
      } else {
        const page = pageStr ? parseInt(pageStr, 10) : undefined;
        void openCitation(itemId, page, chooseAttachment);
      }
    };
    span.addEventListener('click', () => navigate());
    span.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      navigate(true);
    });
    attachCitationTooltip(span);
  }
}

function attachMarkdownLinkHandlers(root: HTMLElement): void {
  const selector = 'a[href]:not([data-bound])';
  const links = [...(root.matches(selector) ? [root as HTMLAnchorElement] : []), ...root.querySelectorAll<HTMLAnchorElement>(selector)];
  for (const link of links) {
    if (!/^https?:\/\//i.test(link.getAttribute('href')!.trim()) || !link.hostname) {
      link.removeAttribute('href');
      continue;
    }
    const url = link.href;
    link.setAttribute('data-bound', '1');
    link.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      Zotero.launchURL(url);
    });
  }
}

function attachCodeBlockHandlers(root: HTMLElement): void {
  for (const slot of root.querySelectorAll<HTMLElement>('.chat-code-header:not([data-bound])')) {
    slot.dataset.bound = '1';
    ownChatView(
      slot,
      getChatUI(slot.ownerDocument).codeHeader(slot, {
        ...windowServices,
        language: slot.dataset.language || 'text',
        copy() {
          const code = slot.closest('.chat-code-block')?.querySelector('pre code')?.textContent?.replace(/\n$/, '') ?? '';
          new ztoolkit.Clipboard().addText(code, 'text/plain').copy();
          return true;
        },
      })
    );
  }
}

async function resolveLineToPage(itemId: number, line: number): Promise<number | undefined> {
  try {
    const pageResult = await getItemFullTextByPage(itemId);
    if (!pageResult) return undefined;
    return pageResult.lineToPage.get(line - 1);
  } catch {
    return undefined;
  }
}

function attachCitationTooltip(span: HTMLElement): void {
  const doc = span.ownerDocument;
  span.addEventListener('mouseenter', () => {
    releaseChatView(span);
    ensureSkinStyles(doc);
    ownChatView(
      span,
      getChatUI(doc).citation(doc.body ?? doc.documentElement, {
        source: span,
        metadata: () => buildCitationMetadata(Number(span.dataset.itemId)),
        skin: registerChatSkinRoot,
        close: () => releaseChatView(span),
      })
    );
  });
}

interface CitationMetadata {
  title: string;
  journal: string;
  authors: string;
}

function buildCitationMetadata(itemId: number): CitationMetadata {
  const empty = { title: '', journal: '', authors: '' };
  try {
    if (!Number.isFinite(itemId)) return empty;
    const item = Zotero.Items.get(itemId);
    if (!item) return empty;
    const meta = metadataItem(item);
    const title = (meta.getField?.('title') as string | undefined)?.trim() ?? '';
    const journal = (meta.getField?.('publicationTitle') as string | undefined)?.trim() ?? '';
    let authors = '';
    try {
      authors = creatorNames(meta).join(', ');
    } catch {
      // ignore
    }
    return { title, journal, authors };
  } catch {
    return empty;
  }
}

export interface TurnDisplayHandle {
  readonly messageId: string;
  readonly token: RequestToken;
  readonly runner: UnifiedStreamRunner;
  finish(options?: { usage?: TokenUsage; aborted?: boolean; error?: string }): Promise<ChatMessageSnapshot>;
}

/**
 * Start a unified streaming turn for ANY of the 4 backends (`api`, `codex`,
 * `claude-code`, `agy`). Creates the host `ChatStreamStore` entry and returns
 * the single `UnifiedStreamRunner` backed by AI SDK 7's `readUIMessageStream`.
 */
export function beginTurnDisplay(
  session: Session,
  backend: ChatBackendKind,
  token: RequestToken = session.ensureRequestToken(),
  options?: { coalesceMs?: number }
): TurnDisplayHandle {
  if (typeof ztoolkit !== 'undefined') ztoolkit.log('LLM stream started:', session.id, backend);
  broadcastStreaming(session.id, true);

  const userBubble =
    session.pending.shouldRenderUserBubble && session.pending.displayUserText?.trim()
      ? {
          text: session.pending.displayUserText.trim(),
          reference: session.pending.displayReferenceText,
        }
      : undefined;
  if (userBubble) session.pending.shouldRenderUserBubble = false;

  const sourceLabel = session.pending.isNewSource ? session.sourceLabel : undefined;
  const translationPreview = session.pending.translationRequest?.selectedText;

  const { messageId } = chatStreamStore.startAssistantTurn({
    sessionId: session.id,
    conversationId: session.conversationId,
    requestId: token.requestId,
    backend,
    sourceLabel,
    translationPreview,
    userBubble,
  });

  session.pending.messageId = messageId;
  session.lastAssistantMessageId = messageId;

  const runner = createUnifiedStreamRunner({
    sessionId: session.id,
    requestId: token.requestId,
    messageId,
    backend,
    sourceLabel,
    translationPreview,
    coalesceMs: options?.coalesceMs,
    onCaptureImage(dataUrl) {
      if (!session.capturedPageImages) session.capturedPageImages = [];
      session.capturedPageImages.push(dataUrl);
    },
    onSnapshot(snapshot) {
      if (!matchesRequestSession(session, token)) return;
      chatStreamStore.updateAssistantSnapshot(session.id, token.requestId, snapshot);
      const standalone = session.pending.messagePop ? getChatMessageView(session.pending.messagePop) : undefined;
      standalone?.setSnapshot(snapshot);
    },
  });

  session.pending.streamRunner = runner;

  let finalized = false;
  async function finish(finishOpts?: { usage?: TokenUsage; aborted?: boolean; error?: string }): Promise<ChatMessageSnapshot> {
    if (finalized) return runner.getLatestSnapshot();
    finalized = true;

    const normalized = finishOpts?.usage ? normalizeUsage(finishOpts.usage) : undefined;
    if (!runner.chunks.closed) {
      if (finishOpts?.error !== undefined) {
        runner.chunks.fail(finishOpts.error, { usage: normalized });
      } else if (finishOpts?.aborted) {
        runner.chunks.abort({ usage: normalized });
      } else {
        runner.chunks.finish({ usage: normalized });
      }
    }

    const finalSnapshot = await runner.done;
    if (!matchesRequestSession(session, token)) return finalSnapshot;

    // Ensure final snapshot is published even if chunk stream closed before finish() was called.
    chatStreamStore.updateAssistantSnapshot(session.id, token.requestId, finalSnapshot);
    const standalone = session.pending.messagePop ? getChatMessageView(session.pending.messagePop) : undefined;
    standalone?.setSnapshot(finalSnapshot);

    const finalMarkdown = finalSnapshot.answerMarkdown;
    if (!finishOpts?.error && !finishOpts?.aborted) {
      if (session.pending.shouldCopyResponse && finalMarkdown) {
        try {
          new ztoolkit.Clipboard().addText(finalMarkdown, 'text/plain').copy();
        } catch (e) {
          if (typeof ztoolkit !== 'undefined') ztoolkit.log('Auto-copy failed:', e);
        }
      }
      if (!session.pending.isAgentMode && !session.pending.historyCommitted) {
        commitTurnHistory(session, {
          token,
          userMessage: session.pending.userMessage,
          assistantText: finalSnapshot.historyMarkdown ?? finalMarkdown,
        });
      }
      if (typeof addon !== 'undefined') {
        addon.chatManager?.recordCompletedTurn?.(session, finalMarkdown, false);
      }
    } else if (finishOpts?.aborted && typeof addon !== 'undefined') {
      addon.chatManager?.recordCompletedTurn?.(session, finalMarkdown, true);
    }

    broadcastStreaming(session.id, false);
    sharedAskUserRegistry.cancelForSession(session.id, token.requestId);
    session.pending = {};
    if (typeof addon !== 'undefined') addon.chatManager?.notifyHistoryStateChanged?.();
    if (finishOpts?.usage) onTokenUsageUpdateV2(session, finishOpts.usage);
    return finalSnapshot;
  }

  return { messageId, token, runner, finish };
}

/**
 * Host-owned ask_user flow shared by all 4 backends (API `ask_user`, Codex
 * `request_user_input` / elicitation, Claude Code MCP, Antigravity MCP).
 * Publishes clone-safe `data-ask-user` chunks via `session.pending.streamRunner`
 * so any subscribed window can render and submit the form without holding
 * Promises or callbacks inside UI snapshots.
 */
export function requestAskUser(
  session: Session,
  payload: AskUserPayload,
  signal?: AbortSignal
): Promise<import('../../../modules/chatManager').AgentUserAnswer[]> {
  const runner = session.pending.streamRunner;
  const turnRequestId = session.pending.requestId ?? 0;
  const effectiveSignal = signal ?? session.pending.abortController?.signal;
  if (!runner || runner.chunks.closed) {
    return Promise.resolve([]);
  }
  const askPartId = `ask-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const { requestId, promise } = sharedAskUserRegistry.register({
    sessionId: session.id,
    turnRequestId,
    questions: payload.questions,
    signal: effectiveSignal,
    onSettled(status, maskedAnswers, summary) {
      if (runner.chunks.closed) return;
      runner.chunks.pushAskUser(askPartId, {
        requestId,
        questions: payload.questions,
        status,
        ...(maskedAnswers ? { answers: maskedAnswers } : {}),
        ...(summary ? { summary } : {}),
      });
    },
  });

  runner.chunks.pushAskUser(askPartId, {
    requestId,
    questions: payload.questions,
    status: 'pending',
  });
  return promise;
}

function cacheActiveModelContextWindow(contextWindow: number | undefined): void {
  if (!contextWindow || !(contextWindow > 0)) return;
  if (typeof addon === 'undefined') return;
  const v2 = addon.data.userProviderConfigV2;
  const active = v2?.active;
  if (!v2 || !active) return;
  const target = v2.addedModels.find((m) => m.providerId === active.providerId && m.id === active.modelId);
  if (!target || target.limit?.context === contextWindow) return;
  if (target.limit?.context && target.limit.context > 0 && active.providerId !== 'codex-subscription' && active.providerId !== 'claude-code-local') {
    return;
  }
  target.limit = { context: contextWindow, output: target.limit?.output ?? 0 };
  void saveV2Config(v2).catch(() => undefined);
}

export function onTokenUsageUpdateV2(session: Session, usage: TokenUsage): void {
  session.lastUsage = normalizeUsage(usage);
  cacheActiveModelContextWindow(session.lastUsage.contextWindow);
  const contextLimit = getActiveModelContextLimit();
  const info = contextTokenInfo(session.lastUsage, contextLimit);
  broadcastContextTokens(session.id, info, contextLimit);
}

/** Use the same Markdown and native handlers as real messages in the development preview. */
export function createSkinPreview(doc: Document) {
  const root = doc.createElement('div');
  const { mountSkinPreview } = getChatUI(doc);
  if (!mountSkinPreview) return root;
  const destroy = mountSkinPreview(root, {
    ...windowServices,
    markdown(target, text) {
      void renderMarkdown(text).then((html) => {
        if (!target.isConnected) return;
        target.innerHTML = html;
        attachMarkdownHandlers(target);
      });
    },
    copy(text) {
      if (!text) return false;
      new ztoolkit.Clipboard().addText(text, 'text/plain').copy();
      return true;
    },
  });
  ownChatView(root, destroy);
  return root;
}
