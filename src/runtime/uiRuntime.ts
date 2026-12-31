import { trackStyleDocument } from './styleReload';
import type { BrowserUI } from '../ui/contract';
import { uiContentUrl } from '../utils/contentUrl';
import { unwaiveXrays } from '../utils/domLife';

export { uiContentUrl };

// Load the single browser UI bundle lazily per owning document, keeping the
// runtime private to this plugin instance and isolated from reader pages.
const runtimes = new WeakMap<Document, BrowserUI>();

export function getBrowserUI(doc: Document): BrowserUI {
  const safeDoc = unwaiveXrays(doc);
  const cached = runtimes.get(safeDoc);
  if (cached) return cached;
  const win = unwaiveXrays(safeDoc.defaultView) as (Window & { __zaibarUI?: BrowserUI }) | null;
  if (!win) throw new Error('Missing UI window');
  // A resource:// reader is a separate Gecko document group. Use an isolated
  // realm with the reader's document, without exposing callbacks on the page.
  // Zotero's reader customEvent bridge unwraps `event.detail.wrappedJSObject`,
  // which transitively waives Xrays on `doc` and hides `[ChromeOnly]` getters
  // like `nodePrincipal` unless Xray vision is restored first.
  const principal =
    safeDoc.nodePrincipal ??
    (typeof Components !== 'undefined' && typeof Components.utils?.getObjectPrincipal === 'function'
      ? Components.utils.getObjectPrincipal(safeDoc)
      : undefined);
  let scope = win;
  if (!principal?.isSystemPrincipal) {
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
    Services.scriptloader.loadSubScriptWithOptions(uiContentUrl + 'scripts/ui.js', {
      target: scope,
      ignoreCache: typeof __env__ === 'undefined' || __env__ !== 'production',
    });
    const runtime = scope.__zaibarUI;
    if (!runtime) throw new Error('Missing UI entry point');
    if (typeof __env__ !== 'undefined' && __env__ === 'development') trackStyleDocument(safeDoc);
    runtimes.set(safeDoc, runtime);
    return runtime;
  } finally {
    delete scope.__zaibarUI;
  }
}
