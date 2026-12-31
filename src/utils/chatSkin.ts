import { styleUrl, trackStyleDocument } from '../runtime/styleReload';
import { uiContentUrl } from './contentUrl';
import { config } from '../../package.json';
import { isUsableNode, unwaiveXrays } from './domLife';
import { getPref } from './prefs';

export const CHAT_SKINS = ['rose', 'aurora', 'neumorphism', 'moss', 'paper', 'ink', 'amber', 'tactical', 'bw', 'contrast'] as const;
export type ChatSkin = (typeof CHAT_SKINS)[number];

const roots = new Set<WeakRef<Element>>();
const transitionTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>();
const SKIN_TRANSITION_MS = 320;
let knownRoots = new WeakSet<Element>();
let observer: symbol | undefined;

export function normalizeChatSkin(value: unknown): ChatSkin {
  // Preserve the selected slot when upgrading from the former Abyss palette.
  if (value === 'abyss') return 'neumorphism';
  return typeof value === 'string' && CHAT_SKINS.includes(value as ChatSkin) ? (value as ChatSkin) : 'rose';
}

export function getChatSkin(): ChatSkin {
  return normalizeChatSkin(getPref('chat.skin'));
}

const MANAGED_LINK_ATTR = 'data-zaibar-managed';

// Reader frames and overlay documents may outlive the plugin, and are not
// included in Zotero.getMainWindows(). Never retain a closed document.
const managedDocuments = new Set<WeakRef<Document>>();
const knownDocuments = new WeakSet<Document>();

export function removeAllHostStyleSheets(): void {
  for (const ref of managedDocuments) {
    const doc = ref.deref();
    if (doc && isUsableNode(doc)) {
      removeHostStyleSheets(doc);
      knownDocuments.delete(doc);
    }
  }
  managedDocuments.clear();
}

/**
 * Ensure plugin stylesheets are attached to `doc` in the exact order given,
 * deduplicating by `href` and tagging newly injected `<link>` nodes so they
 * can be removed cleanly on window unload or plugin shutdown.
 */
export function ensureHostStyleSheets(rawDoc: Document, paths: readonly string[]): void {
  const doc = unwaiveXrays(rawDoc);
  const development = typeof __env__ !== 'undefined' && __env__ === 'development';
  if (development) trackStyleDocument(doc);
  const parent = doc.head ?? doc.documentElement;
  if (!parent) return;

  const existingByHref = new Map<string, HTMLLinkElement>();
  for (const link of Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'))) {
    const href = link.getAttribute('href')?.split('?zaibar-css=')[0];
    if (href && !existingByHref.has(href)) existingByHref.set(href, link);
  }

  const hrefs = paths.map((path) => uiContentUrl + path);
  for (let i = 0; i < hrefs.length; i++) {
    const href = hrefs[i];
    if (existingByHref.has(href)) continue;

    const link = doc.createElementNS('http://www.w3.org/1999/xhtml', 'link') as HTMLLinkElement;
    link.rel = 'stylesheet';
    link.type = 'text/css';
    link.href = development ? styleUrl(href) : href;
    link.setAttribute(MANAGED_LINK_ATTR, 'true');
    if (!knownDocuments.has(doc)) {
      knownDocuments.add(doc);
      managedDocuments.add(new WeakRef(doc));
    }

    // Preserve relative cascade order: if a later sheet (e.g. `styles/skins.css`)
    // is already present in the document, insert earlier sheets right before it.
    let anchor: HTMLLinkElement | undefined;
    for (let j = i + 1; j < hrefs.length; j++) {
      const candidate = existingByHref.get(hrefs[j]);
      if (candidate?.parentNode) {
        anchor = candidate;
        break;
      }
    }
    if (anchor?.parentNode) anchor.parentNode.insertBefore(link, anchor);
    else parent.appendChild(link);
    existingByHref.set(href, link);
  }
}

export function removeHostStyleSheets(rawDoc: Document): void {
  const doc = unwaiveXrays(rawDoc);
  for (const link of Array.from(doc.querySelectorAll(`link[${MANAGED_LINK_ATTR}="true"]`))) {
    link.remove();
  }
}

// Document-level overlays live outside the chat shadow root and need both
// Svelte component styles (`scripts/ui.css`) and skin overrides (`styles/skins.css`).
export function ensureSkinStyles(doc: Document): void {
  ensureHostStyleSheets(doc, ['scripts/ui.css', 'styles/skins.css']);
}

/** Mark only plugin-owned DOM. The stylesheet never changes Zotero chrome. */
export function registerChatSkinRoot(root: Element): void {
  root.setAttribute('data-zaibar-skin', getChatSkin());
  if (knownRoots.has(root)) return;
  knownRoots.add(root);
  roots.add(new WeakRef(root));
}

export function refreshChatSkin(): void {
  const skin = getChatSkin();
  const transitioning: Element[] = [];
  for (const ref of roots) {
    const root = ref.deref();
    if (!root) {
      roots.delete(ref);
      continue;
    }
    if (root.getAttribute('data-zaibar-skin') === skin) continue;
    if (!root.isConnected || root.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)')?.matches) {
      root.setAttribute('data-zaibar-skin', skin);
      continue;
    }
    root.setAttribute('data-zaibar-skin-transition', '');
    transitioning.push(root);
  }
  // Install the transition before changing tokens so Gecko has a painted
  // starting value, including for roots inside a Shadow DOM.
  for (const root of transitioning) root.getBoundingClientRect();
  for (const root of transitioning) {
    const previousTimer = transitionTimers.get(root);
    if (previousTimer) clearTimeout(previousTimer);
    root.setAttribute('data-zaibar-skin', skin);
    transitionTimers.set(
      root,
      setTimeout(() => {
        root.removeAttribute('data-zaibar-skin-transition');
        transitionTimers.delete(root);
      }, SKIN_TRANSITION_MS)
    );
  }
}

export function startChatSkinSync(): void {
  if (observer) return;
  observer = Zotero.Prefs.registerObserver(`${config.prefsPrefix}.chat.skin`, refreshChatSkin, true);
}

export function stopChatSkinSync(): void {
  if (observer) Zotero.Prefs.unregisterObserver(observer);
  observer = undefined;
  for (const ref of roots) {
    const root = ref.deref();
    if (!root || !isUsableNode(root)) continue;
    const timer = transitionTimers.get(root);
    if (timer) clearTimeout(timer);
    transitionTimers.delete(root);
    root.removeAttribute('data-zaibar-skin-transition');
  }
  roots.clear();
  knownRoots = new WeakSet<Element>();
}
