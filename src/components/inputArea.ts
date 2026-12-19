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

import { bindMenu, disposeMenusWithin } from './menuController';
import { openDropdownMenu } from './dropdownMenu';
import { Icons } from './common';
import { IconView } from './iconView';
import { imageDraft, showChatImages } from './imagePreview';
import { MODEL_CHANGE_EVENT, modelSelector } from './modelInfo';
import { getString } from '../utils/locale';
import { codexEfforts } from '../modules/codex/settings';
import { claudeCodeEfforts } from '../modules/claudeCode/settings';
import { CLAUDE_CODE_PROVIDER_ID, claudeEffort } from '../modules/claudeCode/protocol';
import { agyEfforts } from '../modules/agy/settings';
import { AGY_PROVIDER_ID, agyEffort } from '../modules/agy/protocol';
import type { ChatSessionKind } from '../modules/chatWorkspace';

import { startCaptureMode } from '../modules/capture';
import { getReaderByTabId } from '../modules/tabObserver';
import { getChatUI } from './chatRuntime';
import { windowServices } from './windowServices';
import { checkModelSupportsImage, getActiveModelContextLimit, promptModelImageUnsupported } from '../utils/providers';
import { contextTokenInfo, type ContextTokenInfo } from '../utils/tokenUsage';
import { disposeChatMessage } from './chatBox';
import { createUserMessageBubble } from './userBubble';
import { readChatTextDraft, writeChatTextDraft } from '../utils/chatDraft';
import { applyChatInputFontSize } from '../utils/chatFontSize';
import { getCurrentSelectionSnapshot } from '../modules/selectionHint';
import { snapshotGlobalReaderContext } from '../utils/globalReaderContext';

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
  wrapper.classList.add('input-area-wrapper', 'max-w-3xl', 'w-full', 'mx-auto', 'mt-2', 'flex', 'flex-col', 'relative');
  wrapper.dataset.modelDropdownContainer = 'true';
  wrapper.dataset.sessionId = activeSectionId;

  // ── image preview strip ─────────────────────────────────────────────────
  const preview = imageDraft(
    wrapper,
    draftId,
    (images) => {
      composer.setImages(images);
      updateScreenshotBtnState();
    },
    () => captureSourceTabId
  );

  let session = addon.chatManager.getOrCreateSession({
    sessionId: activeSectionId,
    kind: sessionKind,
    sourceTabId,
    itemId: sourceTabId ? getReaderByTabId(sourceTabId)?.itemID : undefined,
  });

  const chatModeOrder: Array<'normal' | 'full-text' | 'agent'> = ['normal', 'full-text', 'agent'];
  const chatModeIconMap: Record<string, string> = {
    normal: Icons.MessageSquare,
    'full-text': Icons.FileText,
    agent: `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6V2H8"/><path d="M15 11v2"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="M20 16a2 2 0 0 1-2 2H8.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 4 20.286V8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z"/><path d="M9 11v2"/></svg>`,
  };
  const chatModeLabel = (mode: string) => getString(`chat-mode-${mode}` as any);

  const effortOrder: Array<'none' | 'low' | 'medium' | 'high' | 'xhigh'> = ['none', 'low', 'medium', 'high', 'xhigh'];
  const effortLabelMap: Record<string, string> = {
    none: getString('thinking-effort-none'),
    low: getString('thinking-effort-low'),
    medium: getString('thinking-effort-medium'),
    high: getString('thinking-effort-high'),
    xhigh: getString('thinking-effort-xhigh'),
    max: getString('thinking-effort-max'),
  };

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
    modeIcon(target, mode) {
      ztoolkit.UI.appendElement(IconView({ iconMarkup: chatModeIconMap[mode], sizeRem: 0.875 }), target);
    },
  });
  const { chatModeBtn, thinkingBtn } = composer.controls;
  const modelInfoBtn = wrapper.querySelector<HTMLElement>('.model-info-container')!;
  applyChatInputFontSize(wrapper);

  function updateChatModeBtnAppearance() {
    const mode = session.effectiveChatMode;
    composer.setMode(mode, chatModeLabel(mode), chatModeAdjustable);
  }

  function updateThinkingBtnAppearance() {
    const { efforts, current } = effortState();
    composer.setEffort(current ? effortLabelMap[current] || current : getString('thinking-effort-default'), efforts.length > 0);
  }

  function updateSelectionHint(text?: string, selectedTabId?: string) {
    if (disposed) return;
    const hint = allowSelectionHint && selectedTabId === sourceTabId ? text?.replace(/\s+/g, ' ').trim() || '' : '';
    wrapper.dataset.selectionHintVisible = String(!!hint);
    composer.setHint(hint);
  }

  function updateScreenshotBtnState() {
    composer.setCapture(allowScreenshot, !!captureSourceTabId, preview.isFull());
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Helper: scroll message container to bottom
  // ─────────────────────────────────────────────────────────────────────────
  function scrollToBottom() {
    const resolved = opts?.resolveMessageContainer?.(activeSectionId);
    if (resolved) {
      resolved.scrollTo({ top: resolved.scrollHeight, behavior: 'smooth' });
      return;
    }
    const rootNode = wrapper.getRootNode() as any;
    const container: HTMLElement | null = rootNode.host
      ? ((rootNode as ShadowRoot).querySelector('.message-container') as HTMLElement | null)
      : ((wrapper.parentElement?.querySelector('.message-container') as HTMLElement | null) ?? null);
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
    }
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
    const rootNode = wrapper.getRootNode() as any;
    const messageContainer: HTMLElement | null =
      opts?.resolveMessageContainer?.(requestContext.sessionId) ??
      (rootNode.host
        ? ((rootNode as ShadowRoot).querySelector('.message-container') as HTMLElement | null)
        : ((wrapper.parentElement?.querySelector('.message-container') as HTMLElement | null) ?? null));
    if (!messageContainer) return;

    // Read images — check model support before clearing preview
    const imageUrls = addon.data.inputImages.get(draftId) || [];
    if (imageUrls.length > 0 && !checkModelSupportsImage()) {
      if (!promptModelImageUnsupported()) return; // user cancelled — keep images in preview
      // user chose "send text only" — clear images and proceed
      addon.data.inputImages.delete(draftId);
      preview.render();
      updateScreenshotBtnState();
      imageUrls.length = 0;
    } else if (imageUrls.length > 0) {
      addon.data.inputImages.delete(draftId);
      preview.render();
      updateScreenshotBtnState();
    }

    const userBubble = createUserMessageBubble(doc, text, imageUrls, openBubbleImageViewer, selectionSnapshot.text);
    try {
      await opts?.onRenderUserBubble?.(userBubble, text, requestContext.sessionId);
      if (disposed || !messageContainer.isConnected) return;
      messageContainer.appendChild(userBubble);
    } finally {
      if (!userBubble.isConnected) disposeChatMessage(userBubble);
    }
    scrollToBottom();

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

  function buildChoiceMenu(
    button: HTMLElement,
    className: string,
    titleText: string,
    items: Array<{ label: string; selected: boolean; disabled?: boolean; icon?: string; select: () => void }>
  ) {
    return openDropdownMenu({
      menuId: className,
      anchor: button,
      container: wrapper,
      dropUp: true,
      align: button === thinkingBtn ? 'right' : 'left',
      presentation: {
        menu: `${className} rounded-lg pb-[3px] text-xs`,
        title: `${className}-title pt-2 px-2.5 pb-2 text-[10px] font-semibold uppercase select-none`,
        item: `${className}-item flex items-center gap-2 py-2 px-2.5 cursor-pointer whitespace-nowrap text-left w-full`,
        list: 'flex flex-col',
        minWidth: button === thinkingBtn ? '104px' : '96px',
      },
      groups: [
        {
          title: titleText,
          items: items.map((entry, index) => ({
            id: String(index),
            label: entry.label,
            selected: entry.selected,
            disabled: entry.disabled,
            iconMarkup: entry.icon,
            onClick: entry.select,
          })),
        },
      ],
    });
  }

  const thinkingMenu = bindMenu(
    thinkingBtn,
    () => {
      const state = effortState();
      return buildChoiceMenu(
        thinkingBtn,
        'thinking-effort-dropdown',
        getString('thinking-effort-title'),
        state.efforts.map((effort) => ({
          label: effortLabelMap[effort] || effort,
          selected: state.current === effort,
          select: () => {
            state.set(effort);
            updateThinkingBtnAppearance();
          },
        }))
      );
    },
    'click'
  );
  const modeMenu = bindMenu(
    chatModeBtn,
    () =>
      buildChoiceMenu(
        chatModeBtn,
        'chat-mode-dropdown',
        getString(chatModeAdjustable ? 'chat-mode-title' : 'chat-mode-fixed'),
        chatModeOrder.map((mode) => ({
          label: chatModeLabel(mode),
          icon: chatModeIconMap[mode],
          selected: session.effectiveChatMode === mode,
          disabled: !chatModeAdjustable,
          select: () => {
            session.chatMode = mode;
            updateChatModeBtnAppearance();
          },
        }))
      ),
    'click'
  );
  const removeThinkingDropdown = () => thinkingMenu.close();
  const removeChatModeDropdown = () => modeMenu.close();
  function syncContextRing() {
    const contextLimit = getActiveModelContextLimit();
    composer.setTokens(contextTokenInfo(session.lastUsage, contextLimit), contextLimit);
  }

  modelInfoBtn.addEventListener(MODEL_CHANGE_EVENT, () => {
    thinkingMenu.close();
    updateThinkingBtnAppearance();
    syncContextRing();
  });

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
        updateScreenshotBtnState();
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
      disposeMenusWithin(wrapper);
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
      removeThinkingDropdown();
      removeChatModeDropdown();
      updateChatModeBtnAppearance();
      updateThinkingBtnAppearance();
      updateScreenshotBtnState();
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
