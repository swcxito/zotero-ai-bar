/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * messages.ts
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

import { getChatUI, releaseChatTree, ownChatView } from '../../runtime/chatRuntime';
import { windowServices } from '../../runtime/windowServices';
import { applyChatAuxiliaryFontSize } from '../../utils/chatFontSize';
import { getString } from '../../utils/locale';
import type { ChatUI, MessageProps, MessageView, ReplyUsage, ToolDetails } from '../../ui/chat/contract';
import { renderedElementToPlainText } from '../../utils/chatSelectionCopy';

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
  clone.querySelectorAll('.chat-tool-activity, .tool-call-box, .chat-source-label, .chat-actions').forEach((el) => el.remove());
  return renderedElementToPlainText(clone);
}

export function captureAssistantPreviewSnapshot(assistant: HTMLElement) {
  assistant.dataset.chatPreviewText = getAnswerText(assistant.querySelector('.chat-message')).replace(/\s+/g, ' ').trim();
}

const messages = new WeakMap<Node, MessageView>();
export function beginChatOutput(node: Node) {
  messages.get(node)?.beginOutput();
}

export function disableChatRetry(node: Node) {
  messages.get(node)?.disableRetry();
}

export function finishChatMessage(node: Node, usage?: ReplyUsage, result?: Parameters<MessageView['finish']>[1]) {
  messages.get(node)?.finish(usage, result);
}

export function disposeChatMessage(node: Node) {
  releaseChatTree(node);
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
  if (message?.reference) applyChatAuxiliaryFontSize(box);
  messages.set(box, view);
  return box;
}

export function createUserMessageBubble(
  doc: Document,
  text: string,
  imageUrls: string[],
  openImageViewer: (images: string[], index: number) => void,
  referenceText?: string
): HTMLElement {
  return ChatBox({
    doc,
    isUser: true,
    message: {
      text,
      images: imageUrls,
      reference: referenceText?.trim() ? referenceText : undefined,
      openImage: (index) => openImageViewer(imageUrls, index),
    },
  });
}

export interface ToolCallBoxProps {
  doc: Document;
  toolName: string;
  summary: string;
  details: ToolDetails;
  isExpanded?: boolean;
}

const cards = new WeakMap<HTMLElement, ReturnType<ChatUI['tool']>>();
export function ToolCallBox({ doc, toolName, summary, details, isExpanded = false }: ToolCallBoxProps): HTMLElement {
  const box = doc.createElement('div');
  const view = getChatUI(doc).tool(box, { ...windowServices, name: toolName, summary, details: details ?? '', expanded: isExpanded });
  cards.set(box, view);
  ownChatView(box, () => {
    cards.delete(box);
    view.destroy();
  });
  return box;
}
export function updateToolCallBox(box: HTMLElement, summary: string, details?: ToolDetails, expanded?: boolean) {
  cards.get(box)?.update(summary, details, expanded);
}

export function createToolActivity(doc: Document) {
  const root = doc.createElement('div');
  const { destroy, ...controls } = getChatUI(doc).activity(root, getString('chat-tool-activity'));
  ownChatView(root, destroy);
  return { root, ...controls };
}
