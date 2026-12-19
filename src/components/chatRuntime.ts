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
  try {
    Services.scriptloader.loadSubScript(chatContentUrl + 'scripts/chat.js', win);
    const runtime = win.__zaibarChatUI;
    if (!runtime) throw new Error('Missing chat entry point');
    runtimes.set(doc, runtime);
    return runtime;
  } finally {
    delete win.__zaibarChatUI;
  }
}
