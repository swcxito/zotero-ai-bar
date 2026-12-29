/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * inputArea.ts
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

import type { ChatImage } from '../../../utils/chatImages';
import { imageDraft, showChatImages, MAX_IMAGES } from './imagePreview';
import { findReplyStyle } from '../../../utils/replyStyle';
import { isReplyStylePrompt } from '../../../utils/userPrompts';
import { openPromptEditor } from '../promptEditor';
import { modelSelector } from './modelSelection';
import { getString } from '../../../utils/locale';
import { codexEfforts } from '../../../modules/codex/settings';
import { claudeCodeEfforts } from '../../../modules/claudeCode/settings';
import { CLAUDE_CODE_PROVIDER_ID, claudeEffort } from '../../../modules/claudeCode/protocol';
import { agyEfforts } from '../../../modules/agy/settings';
import { AGY_PROVIDER_ID, agyEffort } from '../../../modules/agy/protocol';
import type { ChatSessionKind } from '../../../modules/chatWorkspace';

import { scanPdfFigures } from '../../../modules/pdfFigures';
import { startCaptureMode } from '../../../modules/capture';
import { getReaderByTabId } from '../../../modules/tabObserver';
import { getChatUI } from '../../../runtime/chatRuntime';
import { windowServices } from '../../../runtime/windowServices';
import type { ComposerProps, ComposerView } from '../../chat/contract';
import { checkModelSupportsImage, getActiveModelContextLimit, promptModelImageUnsupported } from '../../../utils/providers';
import { contextTokenInfo, type ContextTokenInfo } from '../../../utils/tokenUsage';
import { appendUserMessageBubble } from './messages';
import { readChatTextDraft, writeChatTextDraft } from '../../../utils/chatDraft';
import { applyChatInputFontSize } from '../../../utils/chatFontSize';
import { isUsableNode } from '../../../utils/domLife';
import { displayReferences, type DraftReference } from '../../../modules/chatReferences';
import { changeReference, liveReference, passageKey, refreshSelectionHints } from './selectionHint';
import { snapshotGlobalReaderContext } from '../../../utils/globalReaderContext';

export interface InputAreaContext {
  sessionId: string;
  sessionKind: ChatSessionKind;
  sourceTabId?: string;
  /** Reader used for screenshots and PDF figures. */
  captureSourceTabId?: string;
  sourceLabel?: string;
  chatModeAdjustable?: boolean;
  allowScreenshot?: boolean;
  allowSelectionHint?: boolean;
}

export interface InputAreaOptions {
  onRenderUserBubble?: (bubble: HTMLElement, text: string, sessionId: string) => Promise<void> | void;
  sourceLabel?: string;
  sourceTabId?: string;
  sessionKind?: ChatSessionKind;
  chatModeAdjustable?: boolean;
  allowScreenshot?: boolean;
  allowSelectionHint?: boolean;
  captureSourceTabId?: string;
  /** Stable image-draft key used by a shared host-level input. */
  draftId?: string;
  skin?: (node: HTMLElement) => void;
  userSelectNone?: boolean;
  /** Whether to track this instance in `addon.data.sharedInputAreas` and global broadcasts. */
  register?: boolean;
  resolveMessageContainer?: (sessionId: string) => HTMLElement | null;
}

export interface InputAreaAPI {
  dispose: () => void;
  setContext: (context: InputAreaContext) => void;
  setStreaming: (sessionId: string, isStreaming: boolean) => void;
  setContextTokens: (sessionId: string, info: ContextTokenInfo, contextLimit?: number) => void;
}

export interface InputAreaHandle extends InputAreaAPI {
  element: HTMLElement;
  updateSelectionHint: (text?: string, tabId?: string) => void;
  images: ReturnType<typeof imageDraft>;
}

export interface RegisteredInputArea {
  setStreaming?: (sessionId: string, isStreaming: boolean) => void;
  setContextTokens?: (sessionId: string, info: ContextTokenInfo, contextLimit?: number) => void;
  updateSelectionHint?: (text?: string, tabId?: string) => void;
}

function getInputAreaRegistry(): Map<HTMLElement, RegisteredInputArea> {
  addon.data.inputAreaControllers ??= new Map<HTMLElement, RegisteredInputArea>();
  return addon.data.inputAreaControllers;
}

/** Register a composer root for streaming, context-token, and selection-hint broadcasts. */
export function registerInputAreaController(element: HTMLElement, controller: RegisteredInputArea): () => void {
  const registry = getInputAreaRegistry();
  registry.set(element, controller);
  addon.data.sharedInputAreas.add(element);
  return () => {
    if (registry.get(element) === controller) registry.delete(element);
    addon.data.sharedInputAreas.delete(element);
  };
}

function forEachRegisteredInput(visitor: (controller: RegisteredInputArea) => void): void {
  const registry = getInputAreaRegistry();
  for (const [el, controller] of [...registry]) {
    if (!isUsableNode(el)) {
      registry.delete(el);
      addon.data.sharedInputAreas.delete(el);
      continue;
    }
    visitor(controller);
  }
}

export function broadcastStreaming(sessionId: string, isStreaming: boolean): void {
  forEachRegisteredInput((controller) => controller.setStreaming?.(sessionId, isStreaming));
}

export function broadcastContextTokens(sessionId: string, info: ContextTokenInfo, contextLimit?: number): void {
  forEachRegisteredInput((controller) => controller.setContextTokens?.(sessionId, info, contextLimit));
}

export function broadcastSelectionHint(text?: string, tabId?: string): void {
  forEachRegisteredInput((controller) => controller.updateSelectionHint?.(text, tabId));
}

/**
 * Create the host session state and `ComposerProps` before mounting `Composer`
 * (either inside `ChatWorkspace` or standalone via `mountInputArea`).
 */
export function createInputAreaSession(
  doc: Document,
  sectionId: string,
  opts?: InputAreaOptions
): { composerProps: ComposerProps; attach: (composer: ComposerView) => InputAreaHandle } {
  let activeSectionId = sectionId;
  let sessionKind = opts?.sessionKind ?? 'article';
  let sourceTabId = opts?.sourceTabId;
  let captureSourceTabId = opts?.captureSourceTabId ?? sourceTabId;
  let sourceLabel = opts?.sourceLabel;
  let chatModeAdjustable = opts?.chatModeAdjustable ?? sessionKind === 'article';
  let allowScreenshot = opts?.allowScreenshot ?? true;
  let allowSelectionHint = opts?.allowSelectionHint ?? sessionKind !== 'global-agent';
  const draftId = opts?.draftId ?? sectionId;
  let disposed = false;
  let composer: ComposerView | undefined;
  let element: HTMLElement | undefined;

  const preview = imageDraft(
    () => element,
    draftId,
    (images) => {
      composer?.setImages(images);
    },
    () => captureSourceTabId
  );

  let session = addon.chatManager.getOrCreateSession({
    sessionId: activeSectionId,
    kind: sessionKind,
    sourceTabId,
    itemId: sourceTabId ? getReaderByTabId(sourceTabId)?.itemID : undefined,
  });

  const effortOrder: Array<'none' | 'low' | 'medium' | 'high' | 'xhigh'> = ['none', 'low', 'medium', 'high', 'xhigh'];
  // Subscription runtimes report their own levels per model (Codex, Claude Code);
  // API models use the generic list. Claude Code mirrors its backend exactly: a
  // level the model does not report is not sent, so the CLI default applies.
  type EffortState = { efforts: string[]; current: string | undefined; set: (effort: string) => void };
  function effortState(): EffortState {
    const codex = codexEfforts();
    if (codex.length) {
      return { efforts: codex, current: session.codexThinkingEffort || session.thinkingEffort, set: (e) => (session.codexThinkingEffort = e) };
    }
    if (addon.data.userProviderConfigV2?.active?.providerId === CLAUDE_CODE_PROVIDER_ID) {
      const efforts = claudeCodeEfforts();
      return {
        efforts,
        current: claudeEffort(efforts, session.claudeThinkingEffort ?? session.thinkingEffort),
        set: (e) => (session.claudeThinkingEffort = e),
      };
    }
    if (addon.data.userProviderConfigV2?.active?.providerId === AGY_PROVIDER_ID) {
      const efforts = agyEfforts();
      return {
        efforts,
        current: agyEffort(efforts, session.agyThinkingEffort ?? session.thinkingEffort),
        set: (e) => (session.agyThinkingEffort = e),
      };
    }
    return { efforts: effortOrder, current: session.thinkingEffort, set: (e) => (session.thinkingEffort = e as typeof session.thinkingEffort) };
  }

  function syncContext() {
    if (!composer) return;
    const { efforts, current } = effortState();
    composer.setContext({
      sessionId: activeSectionId,
      mode: session.effectiveChatMode,
      adjustable: chatModeAdjustable,
      allowStyle: sessionKind !== 'translation',
      effort: current,
      efforts,
      captureVisible: allowScreenshot,
      captureAvailable: !!captureSourceTabId,
      figureSource: captureSourceTabId && getReaderByTabId(captureSourceTabId)?._type === 'pdf' ? captureSourceTabId : undefined,
    });
  }

  function updateSelectionHint(text?: string, tab?: string) {
    if (disposed || !composer) return;
    const hints = allowSelectionHint ? session.draftReferences.map(({ key, text, comment }) => ({ key, text, comment, pinned: true })) : [];
    if (allowSelectionHint && tab && tab === sourceTabId && text?.trim()) {
      const key = passageKey(tab, text, addon.data.selection.currentAnnotation?.position);
      if (!hints.some((entry) => entry.key === key)) hints.push({ key, text, comment: undefined, pinned: false });
    }
    composer.setHint(hints);
  }

  function openBubbleImageViewer(images: ChatImage[], index: number) {
    if (element) showChatImages(element, images, index, sourceTabId);
  }

  async function handleSend(text: string) {
    const imageCount = preview.getCount();
    const sendingSession = session;
    const pinned = allowSelectionHint ? [...session.draftReferences] : [];
    if (!text && imageCount === 0 && !pinned.length) return;
    const live = allowSelectionHint ? liveReference(sourceTabId) : undefined;
    const references = pinned.length ? [...pinned] : undefined;
    if (references && live && !references.some((entry) => entry.key === live.key)) references.push(live);
    const selectionSnapshot: Partial<DraftReference> = references || !live ? {} : live;

    // Snapshot the route before any async rendering. A tab switch while the
    // Markdown bubble is being prepared must not redirect this turn.
    const requestContext = {
      sessionId: activeSectionId,
      sessionKind,
      sourceTabId,
      sourceLabel,
      globalReaderContext: sessionKind === 'global-agent' ? snapshotGlobalReaderContext() : undefined,
    };

    const rootNode = element?.getRootNode();
    const messageContainer: HTMLElement | null =
      opts?.resolveMessageContainer?.(requestContext.sessionId) ??
      (rootNode && 'host' in rootNode
        ? ((rootNode as ShadowRoot).querySelector('.message-container') as HTMLElement | null)
        : ((element?.parentElement?.querySelector('.message-container') as HTMLElement | null) ?? null));
    if (!messageContainer) return;

    const attachments = addon.data.inputImages.get(draftId) || [];
    if (attachments.length > 0 && !checkModelSupportsImage()) {
      if (!(await promptModelImageUnsupported(doc))) return;
      if (disposed || !messageContainer.isConnected) return;
      addon.data.inputImages.delete(draftId);
      preview.render();
      attachments.length = 0;
    } else if (attachments.length > 0) {
      addon.data.inputImages.delete(draftId);
      preview.render();
    }

    const userBubble = appendUserMessageBubble(
      messageContainer,
      text,
      attachments,
      openBubbleImageViewer,
      selectionSnapshot.text,
      selectionSnapshot.location,
      references && displayReferences(references)
    );
    if (opts?.onRenderUserBubble) {
      await opts.onRenderUserBubble(userBubble, text, requestContext.sessionId);
      if (disposed || !messageContainer.isConnected || !userBubble.isConnected) return;
    }
    messageContainer.scrollTo({ top: messageContainer.scrollHeight, behavior: 'smooth' });

    if (references) {
      sendingSession.draftReferences = sendingSession.draftReferences.filter((entry) => !pinned.includes(entry));
      if (live && liveReference(requestContext.sourceTabId)?.key === live.key) addon.data.selection.dismissed = true;
      refreshSelectionHints();
    }
    composer?.clearDraft();

    try {
      await addon.chatManager.sendChatRequest({
        userPrompt: text,
        sourceLabel: requestContext.sourceLabel,
        sessionId: requestContext.sessionId,
        sessionKind: requestContext.sessionKind,
        sourceTabId: requestContext.sourceTabId,
        itemId: requestContext.sourceTabId ? getReaderByTabId(requestContext.sourceTabId)?.itemID : undefined,
        globalReaderContext: requestContext.globalReaderContext,
        images: attachments.length > 0 ? attachments : undefined,
        selectionSnapshot,
        references,
      });
    } catch (e) {
      ztoolkit.log('sendChatRequest error:', e);
    }
  }

  function syncContextRing() {
    if (!composer) return;
    const contextLimit = getActiveModelContextLimit();
    composer.setTokens(contextTokenInfo(session.lastUsage, contextLimit), contextLimit);
  }

  function capture() {
    if (preview.isFull()) return;
    const reader = captureSourceTabId ? getReaderByTabId(captureSourceTabId) : null;
    if (!reader) {
      ztoolkit.log('[InputArea] No reader available for capture');
      return;
    }
    if (reader?._type === 'pdf') {
      startCaptureMode(reader as _ZoteroTypes.ReaderInstance<'pdf'>, (imageData: string) => {
        if (disposed) return;
        preview.addImage(imageData);
      });
    }
  }

  const streamingBySession = new Map<string, boolean>();

  const composerProps: ComposerProps = {
    ...windowServices,
    initialSessionId: activeSectionId,
    skin: opts?.skin,
    userSelectNone: opts?.userSelectNone,
    preview: { open: preview.open, remove: preview.remove },
    initialDraft: readChatTextDraft(addon.data.inputDraftTexts, draftId),
    saveDraft: (text) => writeChatTextDraft(addon.data.inputDraftTexts, draftId, text),
    send: handleSend,
    changeReference(key, comment) {
      if (!allowSelectionHint) return;
      const reference = session.draftReferences.find((entry) => entry.key === key) ?? liveReference(sourceTabId);
      if (reference?.key === key) changeReference(session, reference, comment);
    },
    stop: () => addon.chatManager.sessionsMap.get(activeSectionId)?.pending.abortController?.abort(),
    capture,
    async scanFigures(publish, cancelled, cache) {
      const tabId = captureSourceTabId;
      const reader = tabId && getReaderByTabId(tabId);
      if (!reader || reader._type !== 'pdf') throw new Error('PDF reader unavailable');
      await scanPdfFigures(
        reader as _ZoteroTypes.ReaderInstance<'pdf'>,
        publish,
        () => disposed || tabId !== captureSourceTabId || cancelled(),
        cache
      );
    },
    addImage: preview.addImage,
    model: modelSelector,
    usageLine: (usage) => getString('token-usage-used', { args: { usage } }),
    maxImages: MAX_IMAGES,
    replyStyle: {
      read() {
        const current = findReplyStyle(session.replyStyleId);
        return current && { id: current.id, name: current.name };
      },
      list: () => (addon.data.userPrompts ?? []).filter(isReplyStylePrompt).map(({ id, name, description }) => ({ id, name, description })),
      select: (id) => addon.chatManager.setReplyStyle(session, id),
      manage: () => void openPromptEditor(),
      subscribe: (refresh) => addon.chatManager.subscribeHistory(refresh),
    },
    selectMode(mode) {
      session.chatMode = mode;
      return session.effectiveChatMode;
    },
    selectEffort(effort) {
      const state = effortState();
      if (state.efforts.includes(effort)) state.set(effort);
    },
    modelChanged() {
      syncContext();
      syncContextRing();
    },
  };

  function attach(view: ComposerView): InputAreaHandle {
    composer = view;
    const rootEl = view.element();
    element = rootEl;
    applyChatInputFontSize(rootEl);

    let unregister: (() => void) | undefined;
    const handle: InputAreaHandle = {
      element: rootEl,
      images: preview,
      updateSelectionHint,
      dispose() {
        if (disposed) return;
        disposed = true;
        streamingBySession.clear();
        preview.destroy();
        unregister?.();
        view.destroy();
      },
      setContext(context) {
        if (disposed) return;
        activeSectionId = context.sessionId;
        sessionKind = context.sessionKind;
        sourceTabId = context.sourceTabId;
        captureSourceTabId = context.captureSourceTabId ?? context.sourceTabId;
        sourceLabel = context.sourceLabel;
        chatModeAdjustable = context.chatModeAdjustable ?? sessionKind === 'article';
        allowScreenshot = context.allowScreenshot ?? true;
        allowSelectionHint = context.allowSelectionHint ?? sessionKind !== 'global-agent';
        session = addon.chatManager.getOrCreateSession({
          sessionId: activeSectionId,
          kind: sessionKind,
          sourceTabId,
          itemId: sourceTabId ? getReaderByTabId(sourceTabId)?.itemID : undefined,
        });
        syncContext();
        updateSelectionHint(
          addon.data.selection.dismissed ? undefined : addon.data.selection.text,
          (addon.data.selection.currentReader as any)?.tabID
        );
        syncContextRing();
        view.setStreaming(streamingBySession.get(activeSectionId) ?? !!session.pending.userMessage);
      },
      setStreaming(sessionId, isStreaming) {
        if (disposed) return;
        streamingBySession.set(sessionId, isStreaming);
        if (sessionId === activeSectionId) view.setStreaming(isStreaming);
      },
      setContextTokens(sessionId, info, contextLimit) {
        if (disposed) return;
        if (sessionId === activeSectionId) view.setTokens(info, contextLimit);
      },
    };

    if (opts?.register !== false) {
      unregister = registerInputAreaController(rootEl, handle);
    }

    preview.render();
    handle.setContext({
      sessionId: activeSectionId,
      sessionKind,
      sourceTabId,
      captureSourceTabId,
      sourceLabel,
      chatModeAdjustable,
      allowScreenshot,
      allowSelectionHint,
    });
    return handle;
  }

  return { composerProps, attach };
}

/** Mount a standalone Composer directly into `target` and return its typed handle. */
export function mountInputArea(target: HTMLElement | ShadowRoot, sectionId: string, opts?: InputAreaOptions): InputAreaHandle {
  const doc = 'host' in target ? target.host.ownerDocument : target.ownerDocument;
  const session = createInputAreaSession(doc, sectionId, opts);
  const composer = getChatUI(doc).mountComposer(target, session.composerProps);
  return session.attach(composer);
}
