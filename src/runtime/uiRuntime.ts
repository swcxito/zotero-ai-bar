import type { BrowserUI } from '../ui/contract';
import { config } from '../../package.json';

export const uiContentUrl = `chrome://${config.addonRef}/content/`;

// Load the single browser UI bundle lazily per owning document, keeping the
// runtime private to this plugin instance and isolated from reader pages.
const runtimes = new WeakMap<Document, BrowserUI>();

export function getBrowserUI(doc: Document): BrowserUI {
  const cached = runtimes.get(doc);
  if (cached) return cached;
  const win = doc.defaultView as (Window & { __zaibarUI?: BrowserUI }) | null;
  if (!win) throw new Error('Missing UI window');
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
    Services.scriptloader.loadSubScript(uiContentUrl + 'scripts/ui.js', scope);
    const runtime = scope.__zaibarUI;
    if (!runtime) throw new Error('Missing UI entry point');
    runtimes.set(doc, runtime);
    return runtime;
  } finally {
    delete scope.__zaibarUI;
  }
}
