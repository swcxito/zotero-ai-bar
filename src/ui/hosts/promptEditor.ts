import { uiContentUrl } from '../../utils/contentUrl';
import { config } from '../../../package.json';
import { windowServices } from '../../runtime/windowServices';
import { getBrowserUI } from '../../runtime/uiRuntime';
import { setPref } from '../../utils/prefs';
import { registerChatSkinRoot } from '../../utils/chatSkin';
import { isWindowAlive } from '../../utils/window';

let editor: { win: Window; dispose?: () => void } | undefined;

export async function openPromptEditor(onClosed: () => void = () => {}) {
  if (editor && isWindowAlive(editor.win)) {
    editor.win.focus();
    return;
  }
  const windowArgs = {
    onBodyLoaded: onPromptEditorLoad,
    onWindowClosed: onClosed,
  };
  const win = Zotero.getMainWindow().openDialog(
    `${uiContentUrl}promptEditor.html`,
    `${config.addonRef}-prompt-editor`,
    'chrome,centerscreen,resizable,status,dialog=no,width=800,height=640',
    windowArgs
  );
  editor = win ? { win } : undefined;
}

export function onPromptEditorLoad(win: Window) {
  const current = editor;
  if (!current || current.win !== win || current.dispose) return;
  try {
    registerChatSkinRoot(win.document.documentElement);
    const initial = addon.data.userPrompts ?? [];
    const original = JSON.stringify(initial);
    const view = getBrowserUI(win.document).mountPromptEditor({ ...windowServices, initial });
    const onUnload = () => {
      current.dispose?.();
      win.arguments[0].onWindowClosed();
    };
    current.dispose = () => {
      current.dispose = undefined;
      if (editor === current) editor = undefined;
      win.removeEventListener('unload', onUnload);
      try {
        // Copy the committed list into the sandbox before the window is destroyed.
        const saved = JSON.stringify(view.read());
        if (saved !== original) {
          setPref('prompt.userPrompts', saved);
          addon.data.userPrompts = JSON.parse(saved);
          addon.chatManager.notifyHistoryStateChanged();
        }
      } catch (error) {
        Zotero.logError(error as Error);
      } finally {
        view.destroy();
      }
    };
    win.addEventListener('unload', onUnload, { once: true });
  } catch (error) {
    editor = undefined;
    Zotero.logError(error as Error);
    if (isWindowAlive(win)) win.close();
  }
}

export function closePromptEditorForShutdown() {
  const current = editor;
  editor = undefined;
  if (!current || !isWindowAlive(current.win)) return;
  try {
    current.dispose?.();
  } finally {
    current.win.close();
  }
}
