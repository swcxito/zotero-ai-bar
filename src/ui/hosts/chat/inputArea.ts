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

import { imageDraft, showChatImages, MAX_IMAGES } from './imagePreview';
import { modelSelector } from './modelSelection';
import { getString } from '../../../utils/locale';
import { codexEfforts } from '../../../modules/codex/settings';
import { claudeCodeEfforts } from '../../../modules/claudeCode/settings';
import { CLAUDE_CODE_PROVIDER_ID, claudeEffort } from '../../../modules/claudeCode/protocol';
import { agyEfforts } from '../../../modules/agy/settings';
import { AGY_PROVIDER_ID, agyEffort } from '../../../modules/agy/protocol';
import type { ChatSessionKind } from '../../../modules/chatWorkspace';

import { startCaptureMode } from '../../../modules/capture';
import { getReaderByTabId } from '../../../modules/tabObserver';
import { getChatUI } from '../../../runtime/chatRuntime';
import { windowServices } from '../../../runtime/windowServices';
import { checkModelSupportsImage, getActiveModelContextLimit, promptModelImageUnsupported } from '../../../utils/providers';
import { contextTokenInfo, type ContextTokenInfo } from '../../../utils/tokenUsage';
import { appendUserMessageBubble } from './messages';
import { readChatTextDraft, writeChatTextDraft } from '../../../utils/chatDraft';
import { applyChatInputFontSize } from '../../../utils/chatFontSize';
import { getCurrentSelectionSnapshot } from './selectionHint';
import { snapshotGlobalReaderContext } from '../../../utils/globalReaderContext';

export interface InputAreaContext {
  sessionId: string;
  sessionKind: ChatSessionKind;
  sourceTabId?: string;
  /** Reader used only by the manual screenshot action. */
  captureSourceTabId?: string;
  sourceLabel?: string;
  chatModeAdjustable?: boolean;
  allowScreenshot?: boolean;
  allowSelectionHint?: boolean;
}

export interface InputAreaAPI {
  dispose: () => void;
  setContext: (context: InputAreaContext) => void;
  setStreaming: (sessionId: string, isStreaming: boolean) => void;
  setContextTokens: (sessionId: string, info: ContextTokenInfo, contextLimit?: number) => void;
}

/**
 * Build the InputArea widget and wire up all interactive logic.
 * @param doc   The owner Document (main window document for the side pane, or the chat window document).
 * @param sectionId  The Zotero tab ID that identifies this chat session (also used as the side pane page key).
 * @param opts
 */
export function InputArea(
  doc: Document,
  sectionId: string,
  opts?: {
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
    resolveMessageContainer?: (sessionId: string) => HTMLElement | null;
  }
): HTMLElement {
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
  // ── outer wrapper (contains hint bar + input-row + disclaimer) ───────────
  const wrapper = doc.createElement('div');
  wrapper.dataset.sessionId = activeSectionId;

  // ── image preview strip ─────────────────────────────────────────────────
  const preview = imageDraft(
    wrapper,
    draftId,
    (images) => {
      composer.setImages(images);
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

  const composer = getChatUI(doc).mountComposer(wrapper, {
    ...windowServices,
    preview: { open: preview.open, remove: preview.remove },
    initialDraft: readChatTextDraft(addon.data.inputDraftTexts, draftId),
    saveDraft: (text) => writeChatTextDraft(addon.data.inputDraftTexts, draftId, text),
    send: handleSend,
    stop: () => addon.chatManager.sessionsMap.get(activeSectionId)?.pending.abortController?.abort(),
    capture,
    addImage: preview.addImage,
    model: modelSelector,
    usageLine: (usage) => getString('token-usage-used', { args: { usage } }),
    root: wrapper,
    maxImages: MAX_IMAGES,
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
  });
  applyChatInputFontSize(wrapper);

  function syncContext() {
    const { efforts, current } = effortState();
    composer.setContext({
      mode: session.effectiveChatMode,
      adjustable: chatModeAdjustable,
      effort: current,
      efforts,
      captureVisible: allowScreenshot,
      captureAvailable: !!captureSourceTabId,
      allowSelection: allowSelectionHint,
      selectionTab: sourceTabId,
    });
  }
  function updateSelectionHint(text?: string, tab?: string) {
    if (!disposed) composer.setHint(text, tab);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Helper: open image viewer for bubble thumbnails
  // ─────────────────────────────────────────────────────────────────────────
  function openBubbleImageViewer(images: string[], index: number) {
    showChatImages(wrapper, images, index, sourceTabId);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Helper: send a user message
  // ─────────────────────────────────────────────────────────────────────────
  async function handleSend(text: string) {
    const imageCount = preview.getCount();
    if (!text && imageCount === 0) return;

    const selectionSnapshot = sessionKind === 'global-agent' ? {} : getCurrentSelectionSnapshot(sourceTabId);

    // Snapshot the route before any async rendering. A tab switch while the
    // Markdown bubble is being prepared must not redirect this turn.
    const requestContext = {
      sessionId: activeSectionId,
      sessionKind,
      sourceTabId,
      sourceLabel,
      globalReaderContext: sessionKind === 'global-agent' ? snapshotGlobalReaderContext() : undefined,
    };

    // Get message container — sidebar (shadow DOM) or window (regular DOM)
    const rootNode = wrapper.getRootNode();
    const messageContainer: HTMLElement | null =
      opts?.resolveMessageContainer?.(requestContext.sessionId) ??
      ('host' in rootNode
        ? ((rootNode as ShadowRoot).querySelector('.message-container') as HTMLElement | null)
        : ((wrapper.parentElement?.querySelector('.message-container') as HTMLElement | null) ?? null));
    if (!messageContainer) return;

    // Read images — check model support before clearing preview
    const imageUrls = addon.data.inputImages.get(draftId) || [];
    if (imageUrls.length > 0 && !checkModelSupportsImage()) {
      if (!(await promptModelImageUnsupported(doc))) return; // user cancelled — keep images in preview
      if (disposed || !messageContainer.isConnected) return;
      // user chose "send text only" — clear images and proceed
      addon.data.inputImages.delete(draftId);
      preview.render();
      imageUrls.length = 0;
    } else if (imageUrls.length > 0) {
      addon.data.inputImages.delete(draftId);
      preview.render();
    }

    const userBubble = appendUserMessageBubble(messageContainer, text, imageUrls, openBubbleImageViewer, selectionSnapshot.text);
    if (opts?.onRenderUserBubble) {
      await opts.onRenderUserBubble(userBubble, text, requestContext.sessionId);
      if (disposed || !messageContainer.isConnected || !userBubble.isConnected) return;
    }
    messageContainer.scrollTo({ top: messageContainer.scrollHeight, behavior: 'smooth' });

    composer.clearDraft();

    // Kick off the request
    try {
      await addon.chatManager.sendChatRequest({
        userPrompt: text,
        sourceLabel: requestContext.sourceLabel,
        sessionId: requestContext.sessionId,
        sessionKind: requestContext.sessionKind,
        sourceTabId: requestContext.sourceTabId,
        itemId: requestContext.sourceTabId ? getReaderByTabId(requestContext.sourceTabId)?.itemID : undefined,
        globalReaderContext: requestContext.globalReaderContext,
        images: imageUrls.length > 0 ? imageUrls : undefined,
        selectionSnapshot,
      });
    } catch (e) {
      ztoolkit.log('sendChatRequest error:', e);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Event wiring
  // ─────────────────────────────────────────────────────────────────────────

  function syncContextRing() {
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

  function renderSendState(isStreaming: boolean) {
    composer.setStreaming(isStreaming);
  }

  const inputAreaAPI: InputAreaAPI = {
    dispose() {
      if (disposed) return;
      disposed = true;
      streamingBySession.clear();
      preview.destroy();
      composer.destroy();
      addon.data.sharedInputAreas.delete(wrapper);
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
      wrapper.dataset.sessionId = activeSectionId;
      session = addon.chatManager.getOrCreateSession({
        sessionId: activeSectionId,
        kind: sessionKind,
        sourceTabId,
        itemId: sourceTabId ? getReaderByTabId(sourceTabId)?.itemID : undefined,
      });
      syncContext();
      updateSelectionHint(addon.data.selection.text, (addon.data.selection.currentReader as any)?.tabID);
      syncContextRing();
      renderSendState(streamingBySession.get(activeSectionId) ?? !!session.pending.userMessage);
    },
    setStreaming(sessionId, isStreaming) {
      if (disposed) return;
      streamingBySession.set(sessionId, isStreaming);
      if (sessionId === activeSectionId) renderSendState(isStreaming);
    },
    setContextTokens(sessionId, info, contextLimit) {
      if (disposed) return;
      if (sessionId === activeSectionId) {
        composer.setTokens(info, contextLimit);
      }
    },
  };

  preview.render();

  (wrapper as any)._imagePreviewAPI = preview;
  (wrapper as any)._selectionHintAPI = { update: updateSelectionHint };
  (wrapper as any)._inputAreaAPI = inputAreaAPI;

  // Sync with a selection that already exists for this tab (e.g. the user
  // selected text before this sidebar section was rendered).
  inputAreaAPI.setContext({
    sessionId: activeSectionId,
    sessionKind,
    sourceTabId,
    captureSourceTabId,
    sourceLabel,
    chatModeAdjustable,
    allowScreenshot,
    allowSelectionHint,
  });

  return wrapper;
}
