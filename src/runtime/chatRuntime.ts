import type { ChatUI } from '../ui/chat/contract';
import { config } from '../../package.json';

export const chatContentUrl = 'chrome://' + config.addonRef + '/content/';

// A sidebar lives in Zotero's main document. Load the browser bundle only on first use,
// then keep its entry point private to this plugin instance and the owning document.
const runtimes = new WeakMap<Document, ChatUI>();

export function getChatUI(doc: Document): ChatUI {
  const cached = runtimes.get(doc);
  if (cached) return cached;
  const win = doc.defaultView as (Window & { __zaibarChatUI?: ChatUI }) | null;
  if (!win) throw new Error('Missing chat window');
  // A resource:// reader is a separate Gecko document group. Use an isolated
  // realm with the reader's document, without exposing callbacks on the page.
  let scope = win;
  if (!doc.nodePrincipal.isSystemPrincipal) {
    scope = Components.utils.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), {
      sandboxName: 'Zotero AI Bar reader UI',
      sandboxPrototype: Zotero.getMainWindow(),
      wantXrays: true,
    }) as unknown as typeof win;
    for (const key of [
      'document',
      'Comment',
      'EventTarget',
      'HTMLMediaElement',
      'Node',
      'Element',
      'HTMLElement',
      'Text',
      'ShadowRoot',
      'Event',
      'CustomEvent',
      'ResizeObserver',
      'IntersectionObserver',
    ] as const) {
      Object.defineProperty(scope, key, { value: win[key] });
    }
  }
  try {
    Services.scriptloader.loadSubScript(chatContentUrl + 'scripts/chat.js', scope);
    const runtime = scope.__zaibarChatUI;
    if (!runtime) throw new Error('Missing chat entry point');
    runtimes.set(doc, runtime);
    return runtime;
  } finally {
    delete scope.__zaibarChatUI;
  }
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
  for (const view of Array.from(root.querySelectorAll('[data-zaibar-view]')).reverse()) releaseChatView(view);
  releaseChatView(root);
}

export function releaseChatView(root: Element) {
  const destroy = cleanups.get(root);
  if (!destroy) return;
  cleanups.delete(root);
  root.removeAttribute('data-zaibar-view');
  destroy();
}
