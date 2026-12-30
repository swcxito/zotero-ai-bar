/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * messages.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { getChatUI, releaseChatTree } from '../../../runtime/chatRuntime';
import { windowServices } from '../../../runtime/windowServices';

import type { ChatMessageSnapshot, ChatViewCommands, SessionTranscriptEntry, SessionTranscriptState } from '../../../types/chatUIMessage';
import type { MessageProps, MessageView, SessionPageView } from '../../chat/contract';
import { renderedElementToPlainText } from '../../../utils/chatSelectionCopy';
import { deriveMessagePresentation } from '../../../utils/chatMessagePresentation';
import { chatStreamStore } from '../../../modules/chatStreamStore';

export interface ChatBoxProps {
  doc: Document;
  isUser?: boolean;
  onRegenerate?: () => void;
  source?: string;
  response?: MessageProps['response'];
  snapshot?: ChatMessageSnapshot;
  itemId?: number;
  commands?: ChatViewCommands;
  message?: Pick<MessageProps, 'text' | 'reference' | 'references' | 'locate' | 'images' | 'openImage'>;
}

/**
 * Return a chat message's answer text for copying, excluding reasoning
 * ("thinking") cards, tool-call boxes, sources, and the "Source:" label.
 */
export function getAnswerText(messageEl: Element | null | undefined): string {
  if (!messageEl) return '';
  const excluded = '.chat-tool-activity, .tool-call-box, .chat-source-label, .chat-sources, .chat-actions';
  if (!messageEl.querySelector(excluded)) return renderedElementToPlainText(messageEl);
  const clone = messageEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(excluded).forEach((el) => el.remove());
  return renderedElementToPlainText(clone);
}

export function copyTranscriptEntry(
  entry: SessionTranscriptEntry,
  element: HTMLElement | undefined,
  markdown: boolean,
  copyText: (text: string) => boolean
): boolean {
  if (entry.kind === 'user') {
    const text = entry.text ?? '';
    return text ? copyText(text) : false;
  }
  if (markdown) {
    const raw = entry.snapshot.answerMarkdown;
    if (raw) return copyText(raw);
  }
  const content = element?.querySelector<HTMLElement>('.chat-message');
  const plain = getAnswerText(content) || entry.snapshot.answerMarkdown;
  return plain ? copyText(plain) : false;
}

/**
 * Window-scoped auto-scroll controller attached to one `.message-container`.
 * Uses the container's own `ownerDocument.defaultView` and tears down every
 * event listener on `dispose()` so closing or switching windows leaks nothing.
 */
export interface AutoScrollController {
  preserveAnswerOnFold(messagePop: HTMLElement): void;
  resetForNewTurn(): void;
  setInToolPhase(value: boolean): void;
  follow(activeSegment?: HTMLElement | null): void;
  getState(): { userPaused: boolean; lengthPaused: boolean; userOverride: boolean; shouldAutoScroll: boolean; inToolPhase: boolean };
  setUserPaused(paused: boolean): void;
  setUserOverride(override: boolean): void;
  dispose(): void;
}

export function createAutoScrollController(container: HTMLElement): AutoScrollController {
  const BOTTOM_THRESHOLD = 16;
  const PROGRAMMATIC_GRACE_MS = 600;
  let shouldAutoScroll = true;
  let userPaused = false;
  let lengthPaused = false;
  let userOverride = false;
  let inToolPhase = false;
  let programmaticScrollUntil = 0;
  let lastTouchY: number | null = null;
  let disposed = false;

  const isNearBottom = () => container.scrollHeight - container.scrollTop - container.clientHeight <= BOTTOM_THRESHOLD;
  const isProgrammatic = () => programmaticScrollUntil > Date.now();
  const markProgrammatic = () => {
    programmaticScrollUntil = Date.now() + PROGRAMMATIC_GRACE_MS;
  };

  function followToBottom() {
    markProgrammatic();
    container.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
  }

  function follow(activeSegment?: HTMLElement | null) {
    if (disposed || !container.isConnected) return;
    if (userPaused || !shouldAutoScroll) return;
    if (inToolPhase) {
      followToBottom();
      return;
    }
    if (activeSegment && activeSegment.isConnected && !userOverride) {
      const containerTop = container.getBoundingClientRect().top;
      const segTopAbsolute = activeSegment.getBoundingClientRect().top - containerTop + container.scrollTop;
      const contentFromSegTopToBottom = container.scrollHeight - segTopAbsolute;
      if (contentFromSegTopToBottom >= container.clientHeight - 6) {
        lengthPaused = true;
        return;
      }
    }
    lengthPaused = false;
    followToBottom();
  }

  let stopFold: (() => void) | undefined;
  // A fold can outlive the request. Let native scroll anchoring run first,
  // then correct its residual movement until the next gesture or turn.
  function preserveAnswerOnFold(messagePop: HTMLElement) {
    stopFold?.();
    if (shouldAutoScroll && !userPaused && !lengthPaused) return;
    const answer = Array.from(messagePop.querySelectorAll<HTMLElement>('.chat-message > .chat-message-content')).at(-1);
    if (!answer) return;
    const win = container.ownerDocument.defaultView;
    if (!win || container.scrollTop <= 0) return;
    const panel = messagePop.querySelector<HTMLElement>('.chat-tool-activity[data-open] .chat-tool-activity-panel');
    if (!panel || panel.contains(answer) || !answer.isConnected) return;
    const offset = () => answer.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const before = offset();
    if (before >= container.clientHeight || before + answer.offsetHeight <= 0) return;

    const events = new win.AbortController();
    const observer = new win.ResizeObserver(([entry]) => {
      if (disposed || !answer.isConnected || panel.parentElement?.hasAttribute('data-open') || !container.clientHeight) return stop();
      const delta = offset() - before;
      if (Math.abs(delta) > 0.5) {
        markProgrammatic();
        container.scrollTo({ top: container.scrollTop + delta, behavior: 'instant' });
      }
      if (!entry.contentRect.height || container.scrollTop <= 0) stop();
    });
    function stop() {
      stopFold = undefined;
      observer.disconnect();
      events.abort();
    }
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
      container.addEventListener(type, stop, { passive: true, signal: events.signal });
    }
    stopFold = stop;
    observer.observe(panel);
  }

  const onUserScrollUp = () => {
    userPaused = true;
    userOverride = false;
    shouldAutoScroll = false;
  };

  const onUserScrollToBottom = () => {
    userPaused = false;
    shouldAutoScroll = true;
    if (lengthPaused) {
      lengthPaused = false;
      userOverride = true;
    }
    follow();
  };

  const onScroll = () => {
    if (isProgrammatic()) return;
    if (isNearBottom()) onUserScrollToBottom();
    else onUserScrollUp();
  };

  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) onUserScrollUp();
    else if (event.deltaY > 0 && isNearBottom()) onUserScrollToBottom();
  };

  const onTouchMove = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!touch) return;
    const prev = lastTouchY;
    lastTouchY = touch.clientY;
    if (prev == null) return;
    const delta = touch.clientY - prev;
    if (delta > 0) onUserScrollUp();
    else if (delta < 0 && isNearBottom()) onUserScrollToBottom();
  };

  const onTouchEnd = () => {
    lastTouchY = null;
  };

  container.addEventListener('scroll', onScroll, { passive: true });
  container.addEventListener('wheel', onWheel, { passive: true });
  container.addEventListener('touchmove', onTouchMove, { passive: true });
  container.addEventListener('touchend', onTouchEnd, { passive: true });

  return {
    preserveAnswerOnFold,
    resetForNewTurn() {
      stopFold?.();
      shouldAutoScroll = true;
      userPaused = false;
      lengthPaused = false;
      userOverride = false;
      inToolPhase = false;
    },
    setInToolPhase(value: boolean) {
      if (inToolPhase !== value) {
        inToolPhase = value;
        if (!value) lengthPaused = false;
      }
    },
    follow,
    getState: () => ({ userPaused, lengthPaused, userOverride, shouldAutoScroll, inToolPhase }),
    setUserPaused(paused: boolean) {
      userPaused = paused;
      if (paused) shouldAutoScroll = false;
      else shouldAutoScroll = true;
    },
    setUserOverride(override: boolean) {
      userOverride = override;
      if (override) lengthPaused = false;
    },
    dispose() {
      if (disposed) return;
      stopFold?.();
      disposed = true;
      container.removeEventListener('scroll', onScroll);
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
    },
  };
}

const boundContainers = new WeakMap<HTMLElement, { sessionId: string; page: SessionPageView; scroller: AutoScrollController }>();
const standaloneMessages = new WeakMap<Node, MessageView>();

/**
 * Subscribe a window's `ChatSessionPage` to the host `ChatStreamStore`.
 * Multiple windows can subscribe to the same session simultaneously; unsubscribing
 * releases only this window's listeners and never stops a background turn.
 */
export function bindSessionPageToStore(
  sessionId: string,
  page: SessionPageView,
  options?: {
    getItemId?: () => number | undefined;
    onAfterSync?: (state: SessionTranscriptState) => void;
  }
): { scroller: AutoScrollController; dispose: () => void } {
  const { messageContainer } = page;
  const scroller = createAutoScrollController(messageContainer);
  boundContainers.set(messageContainer, { sessionId, page, scroller });

  let lastActiveAssistantId: string | undefined;
  let lastConversationId = '';
  let lastEntryCount = 0;

  const unsubscribe = chatStreamStore.subscribe(sessionId, (state) => {
    const latestAssistant = [...state.entries].reverse().find((entry) => entry.kind === 'assistant');
    const latestId = latestAssistant?.id;
    const isNewTurn = latestId !== undefined && latestId !== lastActiveAssistantId && state.streaming;
    const conversationChanged = state.conversationId !== lastConversationId;
    const entryCountIncreased = state.entries.length > lastEntryCount;

    if (isNewTurn) {
      scroller.resetForNewTurn();
    }
    lastActiveAssistantId = latestId;
    lastConversationId = state.conversationId;
    lastEntryCount = state.entries.length;

    page.setEntries(state.entries, options?.getItemId?.());
    messageContainer.dataset.conversationId = state.conversationId;

    if (latestAssistant?.kind === 'assistant' && !latestAssistant.snapshot.complete) {
      scroller.setInToolPhase(latestAssistant.snapshot.presentation?.inToolPhase ?? false);
      const el = page.getEntryElement(latestAssistant.id);
      const segments = el?.querySelectorAll<HTMLElement>('.chat-message > .chat-message-content');
      const activeSeg = segments?.length ? segments[segments.length - 1] : null;
      scroller.follow(activeSeg);
    } else if (conversationChanged || entryCountIncreased) {
      scroller.setInToolPhase(false);
      scroller.follow(null);
    }
    options?.onAfterSync?.(state);
  });

  return {
    scroller,
    dispose() {
      unsubscribe();
      scroller.dispose();
      boundContainers.delete(messageContainer);
      clearChatMessages(messageContainer);
    },
  };
}

export function getBoundScroller(container: HTMLElement | null | undefined): AutoScrollController | undefined {
  return container ? boundContainers.get(container)?.scroller : undefined;
}

export function getChatMessageView(node: Node | null | undefined): MessageView | undefined {
  return node ? standaloneMessages.get(node) : undefined;
}

export function disposeChatMessage(node: Node) {
  releaseChatTree(node);
  standaloneMessages.get(node)?.destroy();
  standaloneMessages.delete(node);
}

export function removeChatMessage(node: Element) {
  disposeChatMessage(node);
  node.remove();
}

export function clearChatMessages(container: HTMLElement) {
  const bound = boundContainers.get(container);
  for (const child of Array.from(container.children)) {
    releaseChatTree(child);
    if (!bound) disposeChatMessage(child);
  }
  if (bound) {
    bound.page.clearMessages();
    for (const extra of Array.from(container.children)) extra.remove();
  } else {
    container.replaceChildren();
  }
}

function buildCopyHandler(getBox: () => HTMLElement | undefined): MessageProps['copy'] {
  return (markdown) => {
    const box = getBox();
    if (!box) return false;
    const content = box.querySelector<HTMLElement>('.chat-message');
    const raw = markdown && (box.dataset.markdown || content?.dataset.markdown);
    const text = raw || getAnswerText(content);
    if (!text) return false;
    new ztoolkit.Clipboard().addText(text, 'text/plain').copy();
    return true;
  };
}

/**
 * Mount a standalone `Message.svelte` directly into a detached/test container
 * (used by isolated component tests and non-workspace host test fixtures).
 */
export function ChatBox({ doc, isUser = false, onRegenerate, message, source, response, snapshot, itemId, commands }: ChatBoxProps): HTMLElement {
  const box = doc.createElement('div');
  const view = getChatUI(doc).mountMessage(box, {
    ...windowServices,
    ...message,
    user: isUser,
    source,
    response,
    snapshot: snapshot && !snapshot.presentation ? { ...snapshot, presentation: deriveMessagePresentation(snapshot, windowServices.t) } : snapshot,
    itemId,
    commands,
    retry: onRegenerate,
    copy: buildCopyHandler(() => box),
  });

  standaloneMessages.set(box, view);
  return box;
}
