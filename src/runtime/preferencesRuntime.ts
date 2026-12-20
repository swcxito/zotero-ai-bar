import { config } from '../../package.json';
import type { PreferencesUI } from '../ui/preferences/contract';

const contentUrl = `chrome://${config.addonRef}/content/`;
const runtimes = new WeakMap<Document, PreferencesUI>();

export function getPreferencesUI(doc: Document): PreferencesUI {
  const cached = runtimes.get(doc);
  if (cached) return cached;
  const win = doc.defaultView as (Window & { __zaibarPrefsUI?: PreferencesUI }) | null;
  if (!win) throw new Error('Missing preferences window');
  try {
    Services.scriptloader.loadSubScript(contentUrl + 'scripts/preferences.js', win);
    const runtime = win.__zaibarPrefsUI;
    if (!runtime) throw new Error('Missing preferences entry point');
    runtimes.set(doc, runtime);
    return runtime;
  } finally {
    delete win.__zaibarPrefsUI;
  }
}
