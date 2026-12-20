import { getChatUI, chatContentUrl } from '../../../runtime/chatRuntime';
import { windowServices } from '../../../runtime/windowServices';
import { getWorkspaceSnapshot, hideTranslationWorkspace, selectWorkspaceKind, type ChatWorkspaceHost } from '../../../modules/chatWorkspace';
import type { HeaderData } from '../../chat/contract';

export interface ChatHeaderActions {
  history: () => void;
  newChat: () => void;
  showPreview: (visible: boolean) => void;
  previewVisible: () => boolean;
  refresh: () => void;
}

export function createHeaderState(host: ChatWorkspaceHost, actions: ChatHeaderActions) {
  const sidebar = host === 'sidebar';
  let supportsHistory = true;
  let actionsDisabled = false;
  return {
    read(): HeaderData {
      const snapshot = getWorkspaceSnapshot(host);
      const source = snapshot.sourceTabId;
      return {
        ...windowServices,
        sidebar,
        contentUrl: chatContentUrl,
        supportsHistory,
        actionsDisabled,
        hasArticle: !!source,
        translationVisible: snapshot.translationVisible,
        preview: typeof __env__ !== 'undefined' && __env__ !== 'production',
        active: actions.previewVisible() ? 'preview' : snapshot.activeKind,
        blocked: Array.from(addon.chatManager.sessionsMap.values()).some(
          (session) => !!session.activeRequestPromise || !!session.pending.abortController
        ),
        select(kind) {
          actions.showPreview(kind === 'preview');
          if (kind !== 'preview') selectWorkspaceKind(kind, source);
          actions.refresh();
        },
        closeTranslation() {
          if (source) hideTranslationWorkspace(source);
        },
        newChat: actions.newChat,
        history: actions.history,
        async switchHost() {
          const { switchChatHost } = await import('./chatHostController');
          await switchChatHost(sidebar ? 'window' : 'sidebar');
        },
      };
    },
    setActions(supported: boolean, disabled: boolean): boolean {
      if (supportsHistory === supported && actionsDisabled === disabled) return false;
      supportsHistory = supported;
      actionsDisabled = disabled;
      return true;
    },
  };
}

const headers = new WeakMap<
  HTMLElement,
  { refresh: () => void; destroy: () => void; setActions: (supportsHistory: boolean, disabled: boolean) => void }
>();

export function mountChatHeader(header: HTMLElement, host: ChatWorkspaceHost, actions: ChatHeaderActions) {
  const state = createHeaderState(host, actions);
  const view = getChatUI(header.ownerDocument).header(header, state.read());
  const tabs = header.firstElementChild as HTMLElement;
  headers.set(tabs, {
    refresh: () => view.update(state.read()),
    setActions(supported, disabled) {
      if (state.setActions(supported, disabled)) view.update(state.read());
    },
    destroy: view.destroy,
  });
  return tabs;
}

export function refreshChatHeader(tabs: HTMLElement) {
  headers.get(tabs)?.refresh();
}
export function updateChatHeaderActions(tabs: HTMLElement, supported: boolean, disabled: boolean) {
  headers.get(tabs)?.setActions(supported, disabled);
}
export function disposeChatHeader(tabs: HTMLElement) {
  headers.get(tabs)?.destroy();
  headers.delete(tabs);
}
