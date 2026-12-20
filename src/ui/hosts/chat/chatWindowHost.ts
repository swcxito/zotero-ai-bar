import { mountChatWorkspace } from './workspace';
import { registerChatSkinRoot } from '../../../utils/chatSkin';

const workspaces = new WeakMap<Document, ReturnType<typeof mountChatWorkspace>>();

export function ensureChatWindowUI(doc: Document) {
  const existing = workspaces.get(doc);
  if (existing) return existing.refresh();
  const root = doc.getElementById('ai-bar-window-root');
  if (!root) return;
  registerChatSkinRoot(doc.documentElement);
  root.replaceChildren();
  const workspace = mountChatWorkspace(root, 'window');
  workspaces.set(doc, workspace);
  workspace.refresh();
}

export function onChatWindowLoad(window: Window) {
  ensureChatWindowUI(window.document);
  const preventCloseWhileStreaming = (event: BeforeUnloadEvent) => {
    if (!window.arguments?.[0]?.shouldPreventClose?.(window)) return;
    event.preventDefault();
    event.returnValue = '';
  };
  window.addEventListener('beforeunload', preventCloseWhileStreaming);
  window.addEventListener('unload', () => {
    window.removeEventListener('beforeunload', preventCloseWhileStreaming);
    workspaces.get(window.document)?.dispose();
    workspaces.delete(window.document);
    if (window.arguments?.[0]?.onWindowClosed) {
      window.arguments[0].onWindowClosed(window);
    }
  });
}
