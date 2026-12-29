/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatUI.ts
 *
 * This file is part of Zotero AI Bar.
 * Zotero AI Bar - A handy AI assistant integration for Zotero
 *
 * Copyright (c) 2026. swcxito <120201848+swcxito@users.noreply.github.com>
 *
 * Zotero AI Bar is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 * Zotero AI Bar is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with Foobar. If not, see <https://www.gnu.org/licenses/>.
 *
 * Repository: https://github.com/swcxito/zotero-ai-bar
 */

import { sessionElement, setChatTranslationPreview } from '../../../utils/chatSessionDOM';
import { metadataItem, creatorNames } from '../../../utils/attachments';
import { windowServices } from '../../../runtime/windowServices';
import { getChatUI, ownChatView, releaseChatView } from '../../../runtime/chatRuntime';
import type { ToolDetails, TranslationData } from '../../chat/contract';
import {
  appendChatMessage,
  insertChatMessages,
  type ChatMessageOptions,
  appendUserMessageBubble,
  clearChatMessages,
  finishChatMessage,
  disableChatRetry,
  captureAssistantPreviewSnapshot,
  getChatMessageView,
} from './messages';
import { renderMarkdown, type MarkdownRenderContext } from '../../../utils/markdown';
import { createStreamRenderer } from '../../../utils/streamRenderer';
import { updateMarkdownContent } from '../../../utils/markdownContent';
import type { Session, TokenUsage } from '../../../modules/chatManager';
import { isContextOverflowError } from '../../../modules/contextCompaction';
import { ensureSkinStyles, registerChatSkinRoot } from '../../../utils/chatSkin';
import { getString } from '../../../utils/locale';
import { showChatImages } from './imagePreview';
import { broadcastContextTokens, broadcastStreaming } from './inputArea';
import { buildErrorMessage } from '../../../modules/llm';
import { getActiveModelContextLimit, saveV2Config } from '../../../utils/providers';
import { contextTokenInfo, normalizeUsage, persistedTokenCounts } from '../../../utils/tokenUsage';
import { openCitation } from '../../../modules/citationAction';
import { getItemFullTextByPage } from '../../../utils/zoteroItemAccess';
import { normalizePartOfSpeech, type TranslationResult } from '../../../utils/translation';
import type { AskUserPayload } from '../../../utils/agentSchemas';

if (typeof Zotero !== 'undefined') Zotero.debug?.('[zaibar-chatUI] module loaded');

let transcriptRenderSequence = 0;

/** Rebuild a completed, text-only transcript loaded from local history. */
export async function renderPersistedTranscript(session: Session, container: HTMLElement, force = false): Promise<void> {
  const conversationId = session.conversationId || '';
  if (!force && container.dataset.conversationId === conversationId) return;
  container.dataset.conversationId = conversationId;
  clearChatMessages(container);
  // Workspace notifications and history activation can render the same conversation
  // concurrently, even within one millisecond. Each invocation needs a unique owner.
  const renderToken = String(++transcriptRenderSequence);
  container.dataset.renderToken = renderToken;
  const isCurrentRender = () =>
    container.dataset.renderToken === renderToken &&
    container.dataset.conversationId === conversationId &&
    (session.conversationId || '') === conversationId &&
    container.isConnected;
  // Saving a live response must not extend this in-progress history replay.
  const turns = session.persistedTurns.map((turn) => ({ ...turn }));
  const itemId = session.itemId;

  const batch: ChatMessageOptions[] = [];
  const replies: { index: number; html: string; markdown: string; translation?: string }[] = [];
  const context: MarkdownRenderContext = new Map();
  for (const turn of turns) {
    if (!isCurrentRender()) return;
    const html = await renderMarkdown(turn.assistantMarkdown, itemId, context);
    if (turn.userText || turn.references?.length) {
      batch.push({
        isUser: true,
        referenceLocation: turn.referenceLocation,
        references: turn.references,
        message: { text: turn.userText, images: [], reference: turn.referenceText?.trim() ? turn.referenceText : undefined },
      });
    }
    replies.push({
      index: batch.length,
      html,
      markdown: turn.assistantMarkdown,
      translation: !turn.userText && !turn.references?.length ? turn.referenceText : undefined,
    });
    batch.push({ source: turn.sourceLabel, response: 'saved', savedUsage: turn.usage });
  }
  if (!isCurrentRender()) return;
  // A live turn can start during Markdown resolution. Keep it after the restored transcript.
  const boxes = insertChatMessages(container, batch, 'start');
  for (const { index, html, markdown, translation } of replies) {
    const pop = boxes[index];
    setChatTranslationPreview(pop, translation);
    const content = pop.querySelector<HTMLElement>('.chat-message-content')!;
    content.innerHTML = html;
    attachMarkdownHandlers(content);
    pop.dataset.markdown = markdown;
    captureAssistantPreviewSnapshot(pop);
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
        // Line cite: resolve 1-based line -> page via the item's lineToPage
        // map, then open. Falls back to no page if resolution fails.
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
    // Model output is untrusted. Only absolute web URLs may leave the chat.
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

/**
 * Resolve a 1-based document line number to its 1-based PDF page number using
 * the item's precomputed `lineToPage` map. Returns `undefined` if the line is
 * out of range or the full text is unavailable.
 */
async function resolveLineToPage(itemId: number, line: number): Promise<number | undefined> {
  try {
    const pageResult = await getItemFullTextByPage(itemId);
    if (!pageResult) return undefined;
    // lineToPage maps 0-based line index -> 1-based page number.
    return pageResult.lineToPage.get(line - 1);
  } catch {
    return undefined;
  }
}

// Delay metadata access and view creation until a citation is hovered.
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

export function onLLMStreamStartV2(session: Session) {
  ztoolkit.log('LLM stream started:', session.id);

  updateSectionInputArea(session.id, true);
  // Reset all auto-scroll state for the new turn.
  session.pending.shouldAutoScroll = true;
  session.pending.scrollUserPaused = false;
  session.pending.scrollLengthPaused = false;
  session.pending.scrollUserOverride = false;
  session.pending.inToolPhase = false;
  session.pending.currentTextSegment = null;
  const container = getMessageContainer(session);
  if (!container) return;
  bindAutoScrollTracker(container, session);

  const doc = container.ownerDocument;
  if (!doc) return;

  if (session.pending.shouldRenderUserBubble && session.pending.displayUserText?.trim()) {
    appendUserMessageBubble(
      container,
      session.pending.displayUserText.trim(),
      [],
      () => undefined,
      session.pending.displayReferenceText,
      session.pending.displayReferenceLocation
    );
    session.pending.shouldRenderUserBubble = false;
  }

  // Disable the Retry button on the previous assistant bubble - once a new
  // turn starts, prior replies are no longer retryable. Only the latest is.
  if (session.lastAssistantPop?.isConnected) disableChatRetry(session.lastAssistantPop);

  const pop = appendChatMessage(container, {
    response: 'streaming',
    source: session.pending.isNewSource ? session.sourceLabel : undefined,
    onRegenerate: () => addon.chatManager.regenerateLastResponse(session),
  });
  setChatTranslationPreview(pop, session.pending.translationRequest?.selectedText);
  if (session.sourceLabel) pop.dataset.sourceLabel = session.sourceLabel;
  session.pending.currentTextSegment = pop.querySelector<HTMLElement>('.chat-message-content');

  session.pending.messagePop = pop;
  // Track the latest assistant bubble for Retry (disable on next turn, locate
  // for removal on retry).
  session.lastAssistantPop = pop;
  maybeAutoScroll(session);
}

export async function onLLMStreamUpdateV2(data: {
  session: Session;
  fullText: string;
  segmentText?: string;
  isToolCommentary?: boolean;
  isFinalAnswer?: boolean;
  force?: boolean;
  renderContext?: MarkdownRenderContext;
  isCurrent?: () => boolean;
}) {
  const pending = data.session.pending;
  if (data.isCurrent && !data.isCurrent()) return;
  const pop = data.session.pending.messagePop;
  const view = getChatMessageView(pop);
  if (!pop || !view) return;

  const renderedText = data.segmentText ?? data.fullText;

  let chatMessage = data.session.pending.currentTextSegment as HTMLElement | null;
  let createdTextSegment = false;
  if (!chatMessage || !chatMessage.isConnected) {
    chatMessage = view.ensureTextSegment();
    data.session.pending.currentTextSegment = chatMessage;
    data.session.pending.lastRenderedLength = 0;
    createdTextSegment = true;
  }

  const newLen = renderedText.length;
  const prevLen = data.session.pending.lastRenderedLength ?? 0;
  if (!createdTextSegment && !data.force && newLen - prevLen < 20 && prevLen > 0) return;

  const html = await renderMarkdown(renderedText, data.session.itemId, data.renderContext);
  if (
    data.session.pending !== pending ||
    !chatMessage.isConnected ||
    pending.currentTextSegment !== chatMessage ||
    (data.isCurrent && !data.isCurrent())
  )
    return;
  if (!prevLen) view.beginOutput();
  updateMarkdownContent(chatMessage, html, attachMarkdownHandlers);
  const isFinal = !data.isToolCommentary && !!data.isFinalAnswer;
  if (isFinal) preserveAnswerOnFold(data.session);
  view.updateTextSegment(chatMessage, {
    commentary: !!data.isToolCommentary,
    isFinal,
    text: renderedText,
  });
  (pop as HTMLElement).dataset.markdown = data.fullText;
  data.session.pending.lastRenderedLength = newLen;
  // Keep the active segment reference in sync; the updater preserves its root.
  data.session.pending.currentTextSegment = chatMessage as HTMLElement;

  maybeAutoScroll(data.session);
}

/**
 * Follow a streaming answer immediately. Mark programmatic scroll events so
 * they do not change the user's pause/override flags. Manual history jumps
 * keep their own smooth-scroll behavior.
 */
function scrollProgrammatically(container: HTMLElement, top: number) {
  const host = container as HTMLElement & { __markProgrammaticScroll?: () => void };
  host.__markProgrammaticScroll?.();
  container.scrollTo({ top, behavior: 'instant' });
}

// The activity panel shrinks over several frames, often after the turn has
// already been cleaned up. Correct only the displacement left by the browser's
// own scroll anchoring, and yield immediately to a new user gesture.
function preserveAnswerOnFold(session: Session) {
  const { messagePop, currentTextSegment: answer, scrollUserPaused, scrollLengthPaused, shouldAutoScroll } = session.pending;
  if (!answer || (shouldAutoScroll && !scrollUserPaused && !scrollLengthPaused)) return;
  const container = messagePop?.parentElement;
  const win = container?.ownerDocument.defaultView;
  if (!win || !container || container.scrollTop <= 0) return;
  const panel = messagePop?.querySelector<HTMLElement>('.chat-tool-activity[data-open] .chat-tool-activity-panel');
  if (!panel || panel.contains(answer) || !answer.isConnected) return;
  const offset = () => answer.getBoundingClientRect().top - container.getBoundingClientRect().top;
  const before = offset();
  if (before >= container.clientHeight || before + answer.offsetHeight <= 0) return;

  const events = new win.AbortController();
  const observer = new win.ResizeObserver(([entry]) => {
    if (!answer.isConnected || panel.parentElement?.hasAttribute('data-open') || !container.clientHeight) return stop();
    const delta = offset() - before;
    if (Math.abs(delta) > 0.5) scrollProgrammatically(container, container.scrollTop + delta);
    if (!entry.contentRect.height || container.scrollTop <= 0) stop();
  });
  function stop() {
    observer.disconnect();
    events.abort();
  }
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    container.addEventListener(type, stop, { passive: true, signal: events.signal });
  }
  observer.observe(panel);
}

/**
 * Unified auto-scroll decision. Rules (highest priority first):
 *  1. User scrolled up (scrollUserPaused) → never scroll.
 *  2. Tool phase (inToolPhase) → always follow to bottom.
 *  3. Final-answer text phase:
 *     - If the active text segment, when scrolled to bottom, would have its
 *       top at ≤6px from the viewport top (i.e. content from seg-top to
 *       scroll-bottom ≥ viewport height − 6), AND the user hasn't explicitly
 *       overridden by scrolling to bottom → set scrollLengthPaused, stop.
 *     - Otherwise → follow to bottom.
 * `shouldAutoScroll` is the user-intent master flag (set on stream start,
 * cleared on user-scroll-up, re-set on user-scroll-to-bottom).
 */
function maybeAutoScroll(session: Session) {
  const pop = session.pending.messagePop as HTMLElement | undefined;
  const container = pop?.parentElement as HTMLElement | undefined;
  if (!pop || !container) return;
  // Rule 1: user paused (highest priority).
  if (session.pending.scrollUserPaused) return;
  if (!session.pending.shouldAutoScroll) return;
  // Rule 2: tool phase always follows.
  if (session.pending.inToolPhase) {
    scrollProgrammatically(container, container.scrollHeight);
    return;
  }
  // Rule 3: final-answer text phase.
  const seg = session.pending.currentTextSegment;
  if (seg && !session.pending.scrollUserOverride) {
    // Projected seg-top distance from viewport top when scrolled to bottom:
    //   clientHeight - (scrollHeight - segTopAbsolute)
    // If ≤ 6 → the segment fills the viewport → stop.
    const containerTop = container.getBoundingClientRect().top;
    const segTopAbsolute = seg.getBoundingClientRect().top - containerTop + container.scrollTop;
    const contentFromSegTopToBottom = container.scrollHeight - segTopAbsolute;
    if (contentFromSegTopToBottom >= container.clientHeight - 6) {
      session.pending.scrollLengthPaused = true;
      return;
    }
  }
  // User overrode (scrollUserOverride) → always follow, bypass 6px.
  session.pending.scrollLengthPaused = false;
  scrollProgrammatically(container, container.scrollHeight);
}

/**
 * Track user scroll intent. Binds once per container; re-binds just refresh
 * the active session id (window mode reuses one container across items).
 *  - user scrolls up (wheel/touch/scrollbar) → scrollUserPaused=true (stop)
 *  - user scrolls back to bottom → clear pauses, set override (follow)
 * Programmatic scrolling is suppressed via __markProgrammaticScroll.
 */
function bindAutoScrollTracker(container: HTMLElement, session: Session) {
  const host = container as HTMLElement & {
    __autoScrollBound?: boolean;
    __autoScrollSessionId?: string;
    __programmaticScrollUntil?: number;
    __markProgrammaticScroll?: () => void;
  };
  host.__autoScrollSessionId = session.id;
  if (host.__autoScrollBound) return;
  host.__autoScrollBound = true;

  const BOTTOM_THRESHOLD = 16;
  const PROGRAMMATIC_GRACE_MS = 600;
  const getSession = (): Session | undefined => {
    const id = host.__autoScrollSessionId;
    return id ? addon.chatManager.sessionsMap.get(id) : undefined;
  };
  const isNearBottom = () => {
    const { scrollTop, scrollHeight, clientHeight } = container;
    return scrollHeight - scrollTop - clientHeight <= BOTTOM_THRESHOLD;
  };
  const isProgrammatic = () => (host.__programmaticScrollUntil ?? 0) > Date.now();
  host.__markProgrammaticScroll = () => {
    host.__programmaticScrollUntil = Date.now() + PROGRAMMATIC_GRACE_MS;
  };

  // User scrolled up — highest priority pause.
  const userScrollUp = (s: Session) => {
    s.pending.scrollUserPaused = true;
    s.pending.scrollUserOverride = false;
    s.pending.shouldAutoScroll = false;
  };
  // User scrolled to bottom. Two cases:
  //  - If currently length-paused (final answer exceeded viewport): set
  //    scrollUserOverride so this segment keeps following to the bottom,
  //    bypassing the 6px rule until the user scrolls up again or a new
  //    final-answer segment starts.
  //  - Otherwise (still within viewport / tool phase): just clear the
  //    user-pause and let the normal rules apply. Setting override here
  //    would wrongly disable the 6px stop for the rest of the reply.
  const userScrollToBottom = (s: Session) => {
    s.pending.scrollUserPaused = false;
    s.pending.shouldAutoScroll = true;
    if (s.pending.scrollLengthPaused) {
      s.pending.scrollLengthPaused = false;
      s.pending.scrollUserOverride = true;
    }
    maybeAutoScroll(s);
  };

  // Scroll listener catches scrollbar drag and keyboard paging. Suppress
  // events generated by programmatic following.
  const onScroll = () => {
    if (isProgrammatic()) return;
    const s = getSession();
    if (!s) return;
    if (isNearBottom()) userScrollToBottom(s);
    else userScrollUp(s);
  };

  const onWheel = (e: WheelEvent) => {
    const s = getSession();
    if (!s) return;
    if (e.deltaY < 0) {
      userScrollUp(s);
    } else if (e.deltaY > 0 && isNearBottom()) {
      userScrollToBottom(s);
    }
  };

  let lastTouchY: number | null = null;
  const onTouchMove = (e: TouchEvent) => {
    const s = getSession();
    if (!s) return;
    const t = e.touches[0];
    if (!t) return;
    const prev = lastTouchY;
    lastTouchY = t.clientY;
    if (prev == null) return;
    const delta = t.clientY - prev; // finger down (positive) → content scrolls up → away from bottom
    if (delta > 0) {
      userScrollUp(s);
    } else if (delta < 0 && isNearBottom()) {
      userScrollToBottom(s);
    }
  };
  const onTouchEnd = () => {
    lastTouchY = null;
  };

  container.addEventListener('scroll', onScroll, { passive: true });
  container.addEventListener('wheel', onWheel, { passive: true });
  container.addEventListener('touchmove', onTouchMove, { passive: true });
  container.addEventListener('touchend', onTouchEnd, { passive: true });
}

export function onLLMStreamEndV2(session: Session, usage?: TokenUsage, aborted?: boolean) {
  const pop = session.pending.messagePop;
  if (pop) {
    const assistantContent = (pop as HTMLElement).dataset.markdown || '';
    onReasoningEndV2(session, aborted);
    preserveAnswerOnFold(session);
    const folded = getChatMessageView(pop)?.foldActivity();
    if (folded !== undefined) (pop as HTMLElement).dataset.markdown = folded;
    finishChatMessage(pop, normalizeUsage(usage), { aborted });
    captureAssistantPreviewSnapshot(pop as HTMLElement);
    maybeAutoScroll(session);

    // Auto-copy to clipboard if flag is set
    if (session.pending.shouldCopyResponse) {
      const markdown = (pop as HTMLElement).dataset.markdown;
      if (markdown) {
        try {
          new ztoolkit.Clipboard().addText(markdown, 'text/plain').copy();
          ztoolkit.log('Auto-copied markdown to clipboard');
        } catch (e) {
          ztoolkit.log('Auto-copy failed:', e);
        }
      }
    }

    // Append turn to conversation history (sidebar mode).
    // In agent mode the history is managed by consumeAgentStream using the
    // SDK's response.messages, so skip the simple text-only append here.
    // Aborted (stopped/superseded) non-agent turns are also skipped so a
    // partial reply isn't recorded - consistent with the agent path's guard.
    if (!session.pending.isAgentMode && !aborted) {
      const userMessage = session.pending.userMessage;
      if (userMessage) {
        session.conversationHistory.push(userMessage);
      }
      if (assistantContent) {
        session.conversationHistory.push({
          role: 'assistant',
          content: assistantContent,
        });
      }
    }
    addon.chatManager.recordCompletedTurn(session, (pop as HTMLElement).dataset.markdown || '', aborted, persistedTokenCounts(usage));
  }
  updateSectionInputArea(session.id, false);
  cleanupRequestData(session);
  if (usage) {
    onTokenUsageUpdateV2(session, usage);
  }
}

function cacheActiveModelContextWindow(contextWindow: number | undefined): void {
  if (!contextWindow || !(contextWindow > 0)) return;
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
  updateContextTokenIndicator(session.id, session.lastUsage);
}

function updateContextTokenIndicator(sessionId: string, usage: TokenUsage): void {
  // Total context = previous turn's input + output (what the next request would carry).
  const contextLimit = getActiveModelContextLimit();
  const info = contextTokenInfo(usage, contextLimit);
  broadcastContextTokens(sessionId, info, contextLimit);
}

export function onLLMStreamErrorV2(data: { session: Session; error: string }) {
  finishReasoningRender(data.session);
  ztoolkit.log('LLM stream error:', data.session.id, data.error);
  let pop = data.session.pending.messagePop;

  // If no message pop exists yet (error during init), create one
  if (!pop) {
    const container = getMessageContainer(data.session);
    if (container) {
      pop = appendChatMessage(container, { isUser: false });
      data.session.pending.messagePop = pop;
    }
  }

  if (pop) {
    preserveAnswerOnFold(data.session);
    endTextSegment(data.session);
    const folded = getChatMessageView(pop)?.foldActivity();
    if (folded !== undefined) (pop as HTMLElement).dataset.markdown = folded;
    finishChatMessage(pop, undefined, { error: data.error });
    captureAssistantPreviewSnapshot(pop as HTMLElement);
    maybeAutoScroll(data.session);
  }
  // Clear streaming state
  updateSectionInputArea(data.session.id, false);
  cleanupRequestData(data.session);
}

function cleanupRequestData(session: Session) {
  reasoningRenders.get(session.pending.reasoningBox as HTMLElement)?.dispose();
  session.pending = {};
  addon.chatManager.notifyHistoryStateChanged();
}

function getMessageContainer(session: Session): HTMLElement | null {
  return querySessionElement(session.id, '.message-container') as HTMLElement | null;
}

function querySessionElement(sessionId: string, selector: string): Element | null {
  const result = sessionElement(sessionId, selector);
  if (result) return result;
  for (const wrapper of addon.data.sharedInputAreas) {
    if (wrapper.dataset.sessionId !== sessionId) continue;
    if (wrapper.matches(selector)) return wrapper;
    const result = wrapper.querySelector(selector);
    if (result) return result;
  }
  return null;
}

/**
 * Update the send/stop button in the inputArea inside a section's shadow DOM.
 * Called after isStreaming changes so the UI reflects current state.
 */
function updateSectionInputArea(sessionId: string, isStreaming: boolean) {
  broadcastStreaming(sessionId, isStreaming);
}

export function onToolCallStartV2(session: Session, toolCall: any) {
  Zotero.debug('[zaibar-chatui] onToolCallStartV2 ' + toolCall.toolName);
  const view = getChatMessageView(session.pending.messagePop);
  if (!view) return;
  view.beginOutput();
  endTextSegment(session);

  const running = getString('tool-call-status-running');
  const block = view.addTool({
    name: toolCall.toolName,
    summary: running,
    details: JSON.stringify(toolCall.input ?? toolCall.args, null, 2) ?? '',
    expanded: toolCall.toolName === 'capture_page',
    collect: true,
  });
  session.pending.toolCallBlocks = session.pending.toolCallBlocks || new Map();
  session.pending.toolCallBlocks.set(toolCall.toolCallId, block);
  view.setActivityStatus(running, toolCall, true);

  maybeAutoScroll(session);
}

function endTextSegment(session: Session): void {
  getChatMessageView(session.pending.messagePop)?.dropEmptyTextSegments();
  session.pending.currentTextSegment = null;
  session.pending.lastRenderedLength = 0;
}

export function onToolCallEndV2(session: Session, toolResult: any) {
  Zotero.debug('[zaibar-chatui] onToolCallEndV2 ' + toolResult.toolName);
  const view = getChatMessageView(session.pending.messagePop);
  const block = session.pending.toolCallBlocks?.get(toolResult.toolCallId);
  const output = toolResult.output ?? toolResult.result;
  const hasError = output && typeof output === 'object' && 'error' in output;
  const status = getString(hasError ? 'tool-call-status-error' : 'tool-call-status-done');
  if (toolResult.toolName === 'translate' && output && typeof output === 'object' && !hasError) {
    if (!view) return;
    if (block) {
      view.updateTool(block.id, getString('tool-call-status-done'), output.translatedText);
    }
    view.addToolTranslation(translationData(output), output.translatedText);
    view.setActivityStatus(status, toolResult);
    maybeAutoScroll(session);
    return;
  }
  if (!view || !block) return;
  view.setActivityStatus(status, toolResult);

  if (toolResult.toolName === 'ask_user' && Array.isArray(output)) {
    const parts: string[] = [];
    const detailLines: string[] = [];
    for (let i = 0; i < output.length; i++) {
      const a = output[i];
      const selected = a.selectedOptions?.join(', ') || '(none)';
      const custom = a.customInput ? ` [+ "${a.customInput}"]` : '';
      parts.push(`${selected}${custom}`);
      detailLines.push(`Q: ${a.question}\n  → ${selected}${custom}`);
    }
    const summary = parts.join('; ');
    view.updateTool(block.id, summary, detailLines.join('\n\n'));
    return;
  }

  if (toolResult.toolName === 'grep' && output && typeof output === 'object') {
    const input = toolResult.input ?? toolResult.args ?? {};
    const detailsEl = buildGrepDetails(input, output);
    const excerpts = Array.isArray(output.excerpts) ? output.excerpts : [];
    const matchCount = typeof output.matches === 'number' ? output.matches : excerpts.length;
    const patternStr = typeof input.pattern === 'string' && input.pattern ? `“${input.pattern}”` : '';
    const summary = patternStr
      ? `${getString('tool-call-status-done')} · ${matchCount} ${matchCount === 1 ? 'match' : 'matches'} · ${patternStr}`
      : `${getString('tool-call-status-done')} · ${matchCount} ${matchCount === 1 ? 'match' : 'matches'}`;
    view.updateTool(block.id, summary, detailsEl);
    return;
  }

  if (toolResult.toolName === 'tree' && output && typeof output === 'object' && typeof output.tree === 'string') {
    view.updateTool(block.id, getString('tool-call-status-done'), output.tree);
    return;
  }

  if (toolResult.toolName === 'search_papers' && output && typeof output === 'object' && Array.isArray(output.candidates)) {
    const candidateCount = output.candidates.length;
    const confidence = output.highConfidence ? 'high confidence' : output.requiresConfirmation ? 'confirmation required' : 'no DOI found';
    view.updateTool(
      block.id,
      `${getString('tool-call-status-done')} · ${candidateCount} candidates · ${confidence}`,
      JSON.stringify(output, null, 2)
    );
    return;
  }

  if (toolResult.toolName === 'add_paper' && output && typeof output === 'object' && output.status === 'added') {
    const attachmentStatus = output.fullTextDownloaded ? 'full text downloaded' : 'no full-text attachment';
    view.updateTool(block.id, `${getString('tool-call-status-done')} · ${attachmentStatus}`, JSON.stringify(output, null, 2));
    return;
  }

  if (toolResult.toolName === 'read' && output && typeof output === 'object' && output.text) {
    view.updateTool(block.id, getString('tool-call-status-done'), output.text);
    return;
  }

  if (toolResult.toolName === 'capture_page' && output && typeof output === 'object' && output.dataUrl) {
    const open = () => showChatImages(block.element, [output.dataUrl], 0, session.sourceTabId);
    view.updateTool(block.id, `Page ${output.pageNumber}`, { kind: 'image', src: output.dataUrl, open });
    if (!session.capturedPageImages) session.capturedPageImages = [];
    session.capturedPageImages.push(output.dataUrl);
    return;
  }

  if (hasError) {
    view.updateTool(block.id, getString('tool-call-status-error'), { kind: 'error', message: JSON.stringify(output, null, 2) });
  } else {
    view.updateTool(block.id, getString('tool-call-status-done'), JSON.stringify(output, null, 2));
  }
}

function buildGrepDetails(input: any, output: any): ToolDetails {
  const paramItems: string[] = [];
  if (typeof input.pattern === 'string' && input.pattern) paramItems.push(`pattern: ${input.pattern}`);
  if (input.useRegex) paramItems.push('regex: true');
  if (input.maxResults != null) paramItems.push(`max: ${input.maxResults}`);
  if (input.itemId != null) paramItems.push(`itemId: ${input.itemId}`);
  const excerpts = Array.isArray(output.excerpts) ? output.excerpts : [];
  const lines: string[] = [];
  for (const m of excerpts) {
    const lineNo = m?.line != null ? `${m.line}` : '?';
    const pageStr = m?.page != null ? `(P${m.page})` : '';
    const source = m?.attachmentId ? `${m.attachmentTitle} (#${m.attachmentId}) · ` : '';
    lines.push(`${source}${lineNo}${pageStr}| ${m?.excerpt ?? ''}`);
  }
  const unavailable = (output.unreadableAttachments ?? []).map((entry: any) => `${entry.attachmentTitle} (#${entry.attachmentId}): ${entry.error}`);
  return { kind: 'grep', params: paramItems, results: [...(lines.length ? lines : ['(no matches)']), ...unavailable].join('\n') };
}

function translationData(output: any): TranslationData {
  const validOtherMeanings: Array<{ pos: string; translatedText: string[] }> = Array.isArray(output.otherMeanings)
    ? output.otherMeanings
        .map((meaning: any) => ({
          pos: normalizePartOfSpeech(meaning?.pos),
          translatedText: Array.isArray(meaning?.translatedText)
            ? meaning.translatedText.filter((text: any) => typeof text === 'string' && Boolean(text.trim()))
            : [],
        }))
        .filter((meaning: any): meaning is { pos: string; translatedText: string[] } => Boolean(meaning.pos && meaning.translatedText.length > 0))
    : [];
  return {
    textType: output.textType,
    originalText: output.originalText,
    translatedText: output.translatedText,
    pronunciation: output.pronunciation,
    fullForm: output.fullForm,
    explanation: output.explanation,
    pos: normalizePartOfSpeech(output.pos),
    otherMeanings: validOtherMeanings,
    examples: Array.isArray(output.examples) ? output.examples.filter((x: unknown) => typeof x === 'string') : [],
  };
}

/** Replace the empty streaming placeholder with a validated translation card. */
export function onTranslationResultV2(session: Session, output: TranslationResult): void {
  onTranslationPartialV2(session, output);
  const pop = session.pending.messagePop as HTMLElement | undefined;
  if (!pop) return;
  pop.dataset.markdown = output.translatedText;
  if (output.textType === 'text') {
    const markdownEl = pop.querySelector('.translate-result .translation-markdown') as HTMLElement | null;
    if (markdownEl) {
      void renderMarkdown(output.translatedText, session.itemId).then((html) => {
        if (!markdownEl.isConnected) return;
        markdownEl.classList.remove('whitespace-pre-wrap');
        updateMarkdownContent(markdownEl, html, attachMarkdownHandlers);
        maybeAutoScroll(session);
      });
    }
  }
}

/** Render a partial structured object without ever exposing its JSON text. */
export function onTranslationPartialV2(session: Session, output: Partial<TranslationResult> & Record<string, any>): void {
  const view = getChatMessageView(session.pending.messagePop);
  if (!view) return;
  if (!output.textType && !output.translatedText) return;

  view.beginOutput();
  view.upsertTranslation(translationData(output));
  session.pending.currentTextSegment = null;
  maybeAutoScroll(session);
}

export function clearTranslationPreviewV2(session: Session): void {
  getChatMessageView(session.pending.messagePop)?.clearTranslation();
}

export function onReasoningStartV2(session: Session) {
  finishReasoningRender(session);
  const pop = session.pending.messagePop as HTMLElement | undefined;
  const view = getChatMessageView(pop);
  if (!pop || !view) return;
  view.beginOutput();

  const summary = getString('thinking-card-title');
  const { id, element: box, textElement: reasoningText } = view.addReasoning(summary);
  session.pending.currentTextSegment = null;
  session.pending.lastRenderedLength = 0;
  session.pending.reasoningBlockId = id;
  session.pending.reasoningBox = box;
  session.pending.reasoningTextEl = reasoningText;
  const pending = session.pending;
  let buffer = '';
  let committed = 0;
  const commit = (text: string) => {
    if (session.pending !== pending || pending.reasoningBlockId !== id || !pop.isConnected) return;
    if (text.length === committed) return;
    committed = text.length;
    view.updateTool(id, summary, { kind: 'reasoning', text });
    maybeAutoScroll(session);
  };
  const renderer = createStreamRenderer(async (text, isCurrent) => {
    if (isCurrent()) commit(text);
  });
  reasoningRenders.set(box, {
    update(text) {
      buffer += text;
      renderer.update(buffer);
    },
    finish() {
      // End/Stop are synchronous UI boundaries: append the last tail now.
      commit(buffer);
      renderer.dispose();
    },
    dispose: () => renderer.dispose(),
  });
}

const reasoningRenders = new WeakMap<HTMLElement, { update: (text: string) => void; finish: () => void; dispose: () => void }>();

function finishReasoningRender(session: Session): void {
  const box = session.pending.reasoningBox as HTMLElement | undefined;
  if (!box) return;
  reasoningRenders.get(box)?.finish();
  reasoningRenders.delete(box);
}

export function onReasoningDeltaV2(session: Session, text: string) {
  const box = session.pending.reasoningBox as HTMLElement | undefined;
  if (box) reasoningRenders.get(box)?.update(text);
}

export function onReasoningEndV2(session: Session, aborted?: boolean) {
  finishReasoningRender(session);
  const view = getChatMessageView(session.pending.messagePop);
  const blockId = session.pending.reasoningBlockId;
  if (!view || !blockId) return;

  const status = getString(aborted ? 'thinking-card-stopped' : 'thinking-card-done');
  view.updateTool(blockId, status, undefined, false);
  view.setActivityStatus(status);
  session.pending.reasoningBlockId = undefined;
  session.pending.reasoningBox = undefined;
  session.pending.reasoningTextEl = undefined;
}

/**
 * Consume the fullStream from a ToolLoopAgent result, rendering text deltas
 * and tool-call / tool-result UI in the current chat message bubble.
 *
 * Text segments and tool cards are interleaved in stream order:
 *   text-segment-1 → tool-card-1 → text-segment-2 → tool-card-2 → ...
 */
export async function consumeAgentStream(
  session: Session,
  result: any,
  options?: { deferContextOverflow?: boolean }
): Promise<{ failed: boolean; error?: unknown; hadText: boolean; contextOverflowBeforeOutput: boolean }> {
  const pop = session.pending.messagePop as HTMLElement | undefined;
  const view = getChatMessageView(pop);
  if (!pop || !view) return { failed: true, hadText: false, contextOverflowBeforeOutput: false };

  // Reuse the .chat-message-content created by onLLMStreamStartV2 for the
  // first text segment.  Clear the placeholder "Thinking..." on first content.
  let currentTextSegment: HTMLElement | null = session.pending.currentTextSegment?.isConnected ? session.pending.currentTextSegment : null;
  let firstText = true;

  let textBuffer = '';
  let stepCalledTool = false;
  let aborted = false;
  let streamFailure: unknown;
  let contextOverflowBeforeOutput = false;
  let fullMarkdownBuffer = ''; // accumulate raw markdown for copy
  const renderContext: MarkdownRenderContext = new Map();
  const streamPending = session.pending;
  function createTextRenderer() {
    return createStreamRenderer(async (text, isCurrent) => {
      if (!isCurrent() || session.pending !== streamPending || !pop!.isConnected) return;
      if (!text) return;
      const seg = ensureTextSegment();
      const pending = session.pending;
      const html = await renderMarkdown(text, session.itemId, renderContext);
      if (!isCurrent() || session.pending !== pending || !seg.isConnected || pending.currentTextSegment !== seg) return;
      updateMarkdownContent(seg, html, attachMarkdownHandlers);
      view!.updateTextSegment(seg, { text });
      maybeAutoScroll(session);
    });
  }
  let textRenderer = createTextRenderer();

  function ensureTextSegment(): HTMLElement {
    if (!currentTextSegment || !currentTextSegment.isConnected) {
      currentTextSegment = view!.ensureTextSegment();
      // New final-answer segment: reset override and length-pause so the
      // 6px rule applies fresh (a previous override was scoped to the
      // prior segment that had exceeded the viewport).
      session.pending.scrollUserOverride = false;
      session.pending.scrollLengthPaused = false;
    }
    // Entering text mode: clear tool-phase flag so the 6px rule evaluates.
    session.pending.inToolPhase = false;
    session.pending.currentTextSegment = currentTextSegment;
    return currentTextSegment;
  }

  // Render the accumulated text buffer into the current segment.
  // Does NOT clear the buffer — callers are responsible for resetting
  // between segments via startNewTextSegment().
  async function flushTextBuffer(): Promise<void> {
    if (!textBuffer) return;
    await textRenderer.flush(textBuffer);
  }

  function startNewTextSegment(): void {
    textRenderer.dispose();
    textRenderer = createTextRenderer();
    currentTextSegment = null;
    textBuffer = '';
    session.pending.currentTextSegment = null;
  }

  /** Mark tool phase active: always-follow scroll, bypass 6px rule. */
  function enterToolPhase(): void {
    session.pending.inToolPhase = true;
    session.pending.scrollLengthPaused = false;
  }

  try {
    for await (const part of result.fullStream) {
      if (session.pending.abortController?.signal.aborted || part.type === 'abort') {
        aborted = true;
        break;
      }

      switch (part.type) {
        case 'reasoning-start': {
          await flushTextBuffer();
          view.dropEmptyTextSegments();
          startNewTextSegment();
          // Reasoning is interim content, not the final answer — treat like
          // tool phase (always follow) so the reasoning card stays in view.
          enterToolPhase();
          onReasoningStartV2(session);
          break;
        }
        case 'reasoning-delta': {
          onReasoningDeltaV2(session, part.text);
          break;
        }
        case 'reasoning-end': {
          onReasoningEndV2(session);
          break;
        }
        case 'text-delta': {
          // Text deltas mean we've left the tool phase. Keep the active
          // segment in sync before the scheduled render and auto-scroll.
          if (session.pending.inToolPhase) {
            session.pending.inToolPhase = false;
            session.pending.scrollLengthPaused = false;
          }
          if (firstText) {
            firstText = false;
            view.beginOutput();
          }
          if (!currentTextSegment) ensureTextSegment();
          if (!textBuffer && fullMarkdownBuffer && part.text) fullMarkdownBuffer += '\n\n';
          textBuffer += part.text; // AI SDK v6: field is `text`, not `textDelta`
          fullMarkdownBuffer += part.text;
          (pop as HTMLElement).dataset.markdown = fullMarkdownBuffer;
          textRenderer.update(textBuffer);
          break;
        }
        case 'tool-call':
          await flushTextBuffer();
          startNewTextSegment();
          // A provider-hosted search can return its answer in the same step.
          if (!part.providerExecuted) stepCalledTool = true;
          enterToolPhase();
          // ask_user and translate render their own cards.
          if (part.toolName === 'translate') {
            view.setActivityStatus(getString('tool-call-status-running'), part, true);
          } else if (part.toolName !== 'ask_user') {
            onToolCallStartV2(session, part);
          }
          break;
        case 'finish-step':
          // Some models emit more text after requesting a tool. Keep that
          // text with the call and start the next model reply separately.
          if (stepCalledTool && textBuffer) {
            await flushTextBuffer();
            if (currentTextSegment) view.updateTextSegment(currentTextSegment, { commentary: true, text: textBuffer });
            startNewTextSegment();
          }
          stepCalledTool = false;
          break;
        case 'tool-result':
          enterToolPhase();
          if (part.toolName === 'translate') {
            await flushTextBuffer();
            startNewTextSegment();
          }
          // ask_user results are already shown by the Q&A cards
          if (part.toolName !== 'ask_user') {
            onToolCallEndV2(session, part);
          }
          break;
        case 'tool-error': {
          ztoolkit.log('[chatUI] agent stream tool error part:', part);
          enterToolPhase();
          const errMsg = part.error || 'Tool execution failed';
          const error: ToolDetails = { kind: 'error', message: String(errMsg) };
          const block = session.pending.toolCallBlocks?.get(part.toolCallId);
          if (block) {
            view.updateTool(block.id, getString('tool-call-status-error'), error);
          } else {
            view.addTool({
              name: part.toolName || 'unknown',
              summary: getString('tool-call-status-error'),
              details: error,
              collect: true,
            });
          }
          view.setActivityStatus(getString('tool-call-status-error'), part);
          break;
        }
        case 'error': {
          await flushTextBuffer();
          ztoolkit.log('[chatUI] agent stream error part:', part);
          const errObj = (part as any)?.error ?? part;
          streamFailure = errObj;
          if (options?.deferContextOverflow && !fullMarkdownBuffer.trim() && isContextOverflowError(errObj)) {
            contextOverflowBeforeOutput = true;
            aborted = true;
            break;
          }
          const errMsg = buildErrorMessage(errObj);
          textRenderer.dispose();
          onLLMStreamErrorV2({ session, error: errMsg });
          aborted = true;
          break;
        }
      }

      // Text scrolls after the scheduled DOM render, not on every received token.
      if (part.type !== 'text-delta' && part.type !== 'reasoning-delta' && session.pending.shouldAutoScroll) {
        maybeAutoScroll(session);
      }
    }
  } catch (e: any) {
    await textRenderer.flush(textBuffer || undefined).catch(() => undefined);
    if (session.pending.abortController?.signal.aborted || e?.name === 'AbortError' || e?.name === 'AI_AbortError') {
      aborted = true;
    } else {
      ztoolkit.log('[chatUI] agent stream iteration failed:', e);
      streamFailure = e;
      if (options?.deferContextOverflow && !fullMarkdownBuffer.trim() && isContextOverflowError(e)) {
        contextOverflowBeforeOutput = true;
        aborted = true;
      } else {
        const errMsg = buildErrorMessage(e);
        textRenderer.dispose();
        onLLMStreamErrorV2({ session, error: errMsg });
        aborted = true;
      }
    }
  }

  if (contextOverflowBeforeOutput) {
    textRenderer.dispose();
    return { failed: true, error: streamFailure, hadText: false, contextOverflowBeforeOutput: true };
  }

  // Flush remaining text (skip if buffer is empty to avoid creating an empty segment)
  try {
    if (textBuffer) await flushTextBuffer();
  } finally {
    textRenderer.dispose();
  }

  // Collect raw markdown for copy/regenerate
  (pop as HTMLElement).dataset.markdown = fullMarkdownBuffer.trim();

  let agentUsage: any;
  aborted ||= !!session.pending.abortController?.signal.aborted;
  if (!aborted) {
    try {
      const response = await result.response;
      if (response?.messages && Array.isArray(response.messages)) {
        if (session.pending.userMessage) {
          session.conversationHistory.push(session.pending.userMessage);
        }
        if (session.pending.agentResumeMessages?.length) {
          session.conversationHistory.push(...session.pending.agentResumeMessages);
        }
        session.conversationHistory.push(...response.messages);
      }
      agentUsage = (response as any)?.usage;
      if (!agentUsage) {
        try {
          agentUsage = await (result as any).usage;
        } catch (e) {
          ztoolkit.log('[chatUI] agent usage fetch failed:', e);
        }
      }
      if (typeof agentUsage?.cachedInputTokens === 'number') {
        Zotero.debug(`[zaibar-cache] agent cachedInputTokens=${agentUsage.cachedInputTokens}`);
      }
    } catch (e) {
      ztoolkit.log('[chatUI] failed to get agent response messages:', e);
    }
  }

  onLLMStreamEndV2(session, agentUsage, aborted);
  return {
    failed: aborted,
    error: streamFailure,
    hadText: Boolean(fullMarkdownBuffer.trim()),
    contextOverflowBeforeOutput: false,
  };
}

export function onAgentAskUser(session: Session, payload: AskUserPayload) {
  Zotero.debug('[zaibar-chatui] onAgentAskUser questions=' + (payload.questions?.length || 0));
  const view = getChatMessageView(session.pending.messagePop);
  if (!view) {
    // Fallback if no message pop exists
    if (session.pending.userAnswerResolve) {
      session.pending.userAnswerResolve([]);
    }
    return;
  }

  view.beginOutput();
  endTextSegment(session);
  const pending = session.pending;
  const signal = pending.abortController?.signal;
  const questions = payload.questions;
  let askId = '';
  let settled = false;
  function cancel() {
    if (settled) return;
    settled = true;
    signal?.removeEventListener('abort', cancel);
    pending.userAnswerReject?.(new DOMException('Aborted', 'AbortError'));
    pending.userAnswerResolve = pending.userAnswerReject = undefined;
    if (askId) view!.removeBlock(askId);
    if (session.pending === pending) updateSectionInputArea(session.id, false);
  }
  askId = view.addAsk(
    questions,
    (answers) => {
      if (settled || session.pending !== pending || signal?.aborted) return;
      settled = true;
      signal?.removeEventListener('abort', cancel);
      const done = getString('tool-call-status-done');
      try {
        const shown = answers.map((answer, index) => (questions[index].isSecret && answer.customInput ? { ...answer, customInput: '••••' } : answer));
        view.resolveAsk(askId, done, shown);
        view.setActivityStatus(done);
      } finally {
        pending.userAnswerResolve?.(answers);
        pending.userAnswerResolve = pending.userAnswerReject = undefined;
      }
    },
    () => {
      signal?.removeEventListener('abort', cancel);
      if (!settled) cancel();
    }
  );
  view.setActivityStatus(getString('tool-call-status-pending'));
  if (signal?.aborted) return cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  maybeAutoScroll(session);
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
