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

import type { ChatImage } from '../../../utils/chatImages';
import { getChatUI, releaseChatTree, releaseChatDescendants, ownChatView } from '../../../runtime/chatRuntime';
import { windowServices } from '../../../runtime/windowServices';
import { applyChatAuxiliaryFontSize } from '../../../utils/chatFontSize';
import { getString } from '../../../utils/locale';
import type { MessageProps, MessageView, ReplyUsage, SessionPageView } from '../../chat/contract';
import { renderedElementToPlainText } from '../../../utils/chatSelectionCopy';
import type { ChatReference } from '../../../modules/chatReferences';
import { highlightReference, openReference, type ReferenceLocation } from '../../../modules/referenceLocation';

export interface ChatBoxProps {
  referenceLocation?: ReferenceLocation;
  references?: ChatReference[];
  savedUsage?: ReplyUsage;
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
  const excluded = '.chat-tool-activity, .tool-call-box, .chat-source-label, .chat-actions';
  if (!messageEl.querySelector(excluded)) return renderedElementToPlainText(messageEl);
  const clone = messageEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(excluded).forEach((el) => el.remove());
  return renderedElementToPlainText(clone);
}

export function captureAssistantPreviewSnapshot(assistant: HTMLElement) {
  assistant.dataset.chatPreviewText = getAnswerText(assistant.querySelector('.chat-message')).replace(/\s+/g, ' ').trim();
}

const messages = new WeakMap<Node, MessageView>();
const removers = new WeakMap<Node, () => void>();
type MessageList = Pick<SessionPageView, 'insertMessages' | 'removeMessage' | 'clearMessages'>;
const messageLists = new WeakMap<HTMLElement, MessageList>();

export function registerChatMessageList(container: HTMLElement, page: MessageList): () => void {
  messageLists.set(container, page);
  return () => {
    clearChatMessages(container);
    if (messageLists.get(container) === page) messageLists.delete(container);
  };
}

export function getChatMessageView(node: Node | null | undefined): MessageView | undefined {
  return node ? messages.get(node) : undefined;
}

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
  const remover = removers.get(node);
  if (remover) {
    removers.delete(node);
    messages.delete(node);
    remover();
    return;
  }
  messages.get(node)?.destroy();
  messages.delete(node);
}

export function removeChatMessage(node: Element) {
  const hadRemover = removers.has(node);
  disposeChatMessage(node);
  if (!hadRemover) node.remove();
}

export function clearChatMessages(container: HTMLElement) {
  const page = messageLists.get(container);
  if (!page) {
    for (const child of Array.from(container.children)) disposeChatMessage(child);
    container.replaceChildren();
    return;
  }
  // The page owns all rows. Release nested views in one pass before Svelte unmounts them.
  releaseChatDescendants(container);
  for (const child of container.children) {
    messages.delete(child);
    removers.delete(child);
  }
  page.clearMessages();
  for (const extra of Array.from(container.children)) extra.remove();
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

export type ChatMessageOptions = Omit<ChatBoxProps, 'doc'>;

function prepareMessage(options: ChatMessageOptions, t: MessageProps['t']) {
  const ref: { element?: HTMLElement } = {};
  const locate = (location?: ReferenceLocation) =>
    location
      ? {
          title: getString('chat-reference-locate', { args: { page: location.pageLabel || String(location.position.pageIndex + 1) } }),
          highlight: () => highlightReference(location),
          open: () => void openReference(location),
        }
      : undefined;
  const props: MessageProps = {
    savedUsage: options.savedUsage,
    locate: locate(options.referenceLocation),
    references: options.references?.map(({ text, comment, location }) => ({ text, comment, locate: locate(location) })),
    t,
    ...options.message,
    user: options.isUser ?? false,
    source: options.source,
    response: options.response,
    retry: options.onRegenerate,
    copy: buildCopyHandler(() => ref.element),
  };
  return { props, ref };
}

export function insertChatMessages(container: HTMLElement, batch: ChatMessageOptions[], position: 'start' | 'end'): HTMLElement[] {
  if (!batch.length) return [];
  const page = messageLists.get(container);
  if (!page) {
    const fragment = container.ownerDocument.createDocumentFragment();
    const boxes = batch.map((options) => ChatBox({ doc: container.ownerDocument, ...options }));
    for (const box of boxes) fragment.appendChild(box);
    container.insertBefore(fragment, position === 'start' ? container.firstChild : null);
    return boxes;
  }
  // Resolve repeated button labels once per transcript, without sharing them across windows.
  const labels = new Map<string, string>();
  const translate: MessageProps['t'] = (id, options?: { args: Record<string, unknown> }) => {
    if (options) return windowServices.t(id, options);
    const cached = labels.get(id);
    if (cached !== undefined) return cached;
    const label = windowServices.t(id);
    labels.set(id, label);
    return label;
  };
  const prepared = batch.map((options) => prepareMessage(options, batch.length > 1 ? translate : windowServices.t));
  const created = page.insertMessages(
    prepared.map(({ props }) => props),
    position
  );
  return created.map(({ element, id, view }, index) => {
    const { ref, props } = prepared[index];
    ref.element = element;
    if (props.reference || props.references?.length) applyChatAuxiliaryFontSize(element);
    messages.set(element, view);
    removers.set(element, () => page.removeMessage(id));
    return element;
  });
}

export function appendChatMessage(container: HTMLElement, options: ChatMessageOptions): HTMLElement {
  return insertChatMessages(container, [options], 'end')[0];
}

export function appendUserMessageBubble(
  container: HTMLElement,
  text: string,
  images: ChatImage[],
  openImageViewer: (images: ChatImage[], index: number) => void,
  referenceText?: string,
  referenceLocation?: ReferenceLocation,
  references?: ChatReference[]
): HTMLElement {
  return appendChatMessage(container, {
    isUser: true,
    referenceLocation,
    references,
    message: {
      text,
      images,
      reference: referenceText?.trim() ? referenceText : undefined,
      openImage: (index) => openImageViewer(images, index),
    },
  });
}

export function ChatBox({ doc, ...options }: ChatBoxProps): HTMLElement {
  const box = doc.createElement('div');
  const { props, ref } = prepareMessage(options, windowServices.t);
  ref.element = box;
  const view = getChatUI(doc).mountMessage(box, props);
  if (props.reference || props.references?.length) applyChatAuxiliaryFontSize(box);
  messages.set(box, view);
  return box;
}

export function createToolActivity(doc: Document) {
  const root = doc.createElement('div');
  const { destroy, ...controls } = getChatUI(doc).activity(root, getString('chat-tool-activity'));
  ownChatView(root, destroy);
  return { root, ...controls };
}
