/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatTurnNavigator.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { getString } from '../../utils/locale';

import { getChatUI } from '../../runtime/chatRuntime';

export interface ChatTurnNavigatorMount {
  shell: HTMLElement;
  refresh: () => void;
  dispose: () => void;
}

type ChatTurnNavigatorHost = HTMLElement & {
  _disposeTurnNavigator?: () => void;
};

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

  shell.append(messageContainer);
  const { refresh, destroy } = getChatUI(doc).mountNavigator(shell, {
    shell,
    messageContainer,
    t: getString,
    translationLabel: (text) => getString('chat-turn-navigator-translation', { args: { text } }),
    turnLabel: (index) => getString('chat-turn-navigator-turn-label', { args: { index: index + 1 } }),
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
