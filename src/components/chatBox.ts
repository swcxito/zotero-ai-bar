/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatBox.ts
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

import { getChatUI, releaseChatView } from './chatRuntime';
import { windowServices } from './windowServices';
import type { MessageProps, MessageView, ReplyUsage } from '../ui/chat/contract';
import { renderedElementToPlainText } from '../utils/chatSelectionCopy';

export interface ChatBoxProps {
  doc: Document;
  isUser?: boolean;
  onRegenerate?: () => void;
  source?: string;
  response?: MessageProps['response'];
  message?: Pick<MessageProps, 'text' | 'reference' | 'images' | 'openImage'>;
}

/**
 * Return a chat message's answer text for copying, excluding reasoning
 * ("thinking") cards, tool-call boxes, and the "Source:" label. These live
 * inside `.chat-message` but are not part of the final answer - copying
 * `textContent` directly would leak the model's reasoning and the source
 * label into the clipboard.
 */
function getAnswerText(messageEl: Element | null | undefined): string {
  if (!messageEl) return '';
  const clone = messageEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.chat-tool-activity, .tool-call-box, .chat-source-label').forEach((el) => el.remove());
  return renderedElementToPlainText(clone);
}

const messages = new WeakMap<Node, MessageView>();
export function finishChatMessage(node: Node, usage?: ReplyUsage) {
  messages.get(node)?.finish(usage);
}

export function disposeChatMessage(node: Node) {
  if (node.nodeType === 1) {
    const nested = (node as Element).querySelectorAll('[data-zaibar-view]');
    for (const view of Array.from(nested).reverse()) releaseChatView(view);
    releaseChatView(node as Element);
  }
  messages.get(node)?.destroy();
  messages.delete(node);
}

// Retry and history replay can remove bubbles independently of their session page.
// Observe direct children only, so streaming into a message causes no extra work.
export function watchChatMessages(container: HTMLElement) {
  const removed = (records: MutationRecord[]) => {
    for (const record of records) {
      for (const node of Array.from(record.removedNodes)) if (node && !node.isConnected) disposeChatMessage(node);
    }
  };
  const observer = new container.ownerDocument.defaultView!.MutationObserver(removed);
  observer.observe(container, { childList: true });
  return () => {
    removed(observer.takeRecords());
    observer.disconnect();
    for (const child of Array.from(container.childNodes)) disposeChatMessage(child);
  };
}

export function ChatBox({ doc, isUser = false, onRegenerate, message, source, response }: ChatBoxProps): HTMLElement {
  const box = doc.createElement('div');
  box.className = 'flex min-w-0 flex-col duration-300 animate-in fade-in slide-in-from-bottom-3';
  if (isUser) {
    box.classList.add('items-end', 'min-w-[160px]', 'justify-end', 'self-end');
    if (message) box.classList.add('max-w-[95%]', 'sm:max-w-[85%]');
    else box.classList.add('w-full');
  } else box.classList.add('items-start', 'w-full');
  box.dataset.chatRole = isUser ? 'user' : 'assistant';
  const view = getChatUI(doc).mountMessage(box, {
    ...windowServices,
    ...message,
    user: isUser,
    source,
    response,
    retry: onRegenerate,
    copy(markdown) {
      const content = box.querySelector<HTMLElement>('.chat-message');
      const raw = markdown && (box.dataset.markdown || content?.dataset.markdown);
      const text = raw || getAnswerText(content);
      if (!text) return false;
      new ztoolkit.Clipboard().addText(text, 'text/plain').copy();
      return true;
    },
  });
  messages.set(box, view);
  return box;
}
