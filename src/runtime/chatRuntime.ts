import type { ChatUI } from '../ui/chat/contract';
import { getBrowserUI, uiContentUrl } from './uiRuntime';

export const chatContentUrl = uiContentUrl;

export function getChatUI(doc: Document): ChatUI {
  return getBrowserUI(doc).chat;
}

// Stream cards move into the activity group. Release them with the owning bubble,
// or explicitly when replacing one card during a live turn.
const cleanups = new WeakMap<Element, () => void>();
export function ownChatView(root: HTMLElement, destroy: () => void) {
  root.dataset.zaibarView = '';
  cleanups.set(root, destroy);
}

// Dispose children before their parent removes the mount points.
export function releaseChatTree(node: Node) {
  if (node.nodeType !== 1) return;
  const root = node as Element;
  releaseChatDescendants(root);
  releaseChatView(root);
}

export function releaseChatDescendants(root: Element) {
  for (const view of Array.from(root.querySelectorAll('[data-zaibar-view]')).reverse()) releaseChatView(view);
}

export function releaseChatView(root: Element) {
  const destroy = cleanups.get(root);
  if (!destroy) return;
  cleanups.delete(root);
  root.removeAttribute('data-zaibar-view');
  destroy();
}
