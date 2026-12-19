/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatTurnNavigator.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { renderedElementToPlainText } from '../utils/chatSelectionCopy';
import { getString } from '../utils/locale';

import { getChatUI } from './chatRuntime';
import type { ChatTurnNodes } from '../utils/turnNavigation';
export * from '../utils/turnNavigation';

export interface ChatTurnNavigatorMount {
  shell: HTMLElement;
  refresh: () => void;
  dispose: () => void;
}

type ChatTurnNavigatorHost = HTMLElement & {
  _disposeTurnNavigator?: () => void;
};

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function getUserPreview(turn: ChatTurnNodes): string {
  const translation = turn.assistant?.dataset.chatTranslationPreview;
  if (translation?.trim()) {
    return getString('chat-turn-navigator-translation', { args: { text: collapseWhitespace(translation) } });
  }
  const preview = turn.user?.dataset.chatPreviewText;
  if (preview?.trim()) return collapseWhitespace(preview);
  return getString('chat-turn-navigator-empty-user' as any);
}

function getAssistantPreview(turn: ChatTurnNodes): string {
  const preview = turn.assistant?.dataset.chatPreviewText;
  if (preview === undefined) return getString('chat-turn-navigator-generating' as any);
  return collapseWhitespace(preview) || getString('chat-turn-navigator-empty-assistant' as any);
}

export function captureAssistantPreviewSnapshot(assistant: HTMLElement): void {
  const message = assistant.querySelector('.chat-message');
  if (!message) {
    assistant.dataset.chatPreviewText = '';
    return;
  }
  const clone = message.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.chat-tool-activity, .tool-call-box, .chat-source-label, .chat-actions').forEach((element) => element.remove());
  assistant.dataset.chatPreviewText = collapseWhitespace(renderedElementToPlainText(clone));
}

export function setChatTranslationPreview(assistant: HTMLElement, originalText?: string): void {
  const normalized = originalText?.trim();
  if (normalized) {
    assistant.dataset.chatTranslationPreview = normalized;
  } else {
    delete assistant.dataset.chatTranslationPreview;
  }
}

export function createChatTurnNavigator(doc: Document, messageContainer: HTMLElement): ChatTurnNavigatorMount {
  const shell = doc.createElement('div');
  shell.classList.add('chat-turn-navigator-shell');

  shell.append(messageContainer);
  const { refresh, destroy } = getChatUI(doc).mountNavigator(shell, {
    shell,
    messageContainer,
    label: getString('chat-turn-navigator-label'),
    turnLabel: (index) => getString('chat-turn-navigator-turn-label', { args: { index: index + 1 } }),
    userPreview: getUserPreview,
    assistantPreview: getAssistantPreview,
  });
  return { shell, refresh, dispose: destroy };
}

export function setChatTurnNavigatorHost(host: HTMLElement, dispose: () => void): void {
  (host as ChatTurnNavigatorHost)._disposeTurnNavigator = dispose;
}

export function disposeChatTurnNavigatorHost(host: Element | null | undefined): void {
  const typedHost = host as ChatTurnNavigatorHost | undefined;
  typedHost?._disposeTurnNavigator?.();
  if (typedHost) delete typedHost._disposeTurnNavigator;
}
