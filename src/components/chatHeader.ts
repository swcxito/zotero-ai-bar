import { getChatUI, chatContentUrl } from './chatRuntime';
import { windowServices } from './windowServices';
import {
  getWorkspaceSnapshot,
  hideTranslationWorkspace,
  selectWorkspaceKind,
  type ChatWorkspaceHost,
  type ChatSessionKind,
} from '../modules/chatWorkspace';
import type { HeaderData } from '../ui/chat/contract';

const headers = new WeakMap<
  HTMLElement,
  { refresh: () => void; destroy: () => void; setActions: (supportsHistory: boolean, disabled: boolean) => void }
>();

export function mountChatHeader(
  header: HTMLElement,
  host: ChatWorkspaceHost,
  actions: {
    history: () => void;
    newChat: () => void;
    showPreview: (visible: boolean) => void;
    previewVisible: () => boolean;
    refresh: () => void;
  }
) {
  const sidebar = host === 'sidebar';
  let supportsHistory = true;
  let actionsDisabled = false;
  const read = (): HeaderData => {
    const snapshot = getWorkspaceSnapshot(host);
    const source = snapshot.sourceTabId;
    const kinds: ChatSessionKind[] = source || !sidebar ? ['article'] : [];
    if (source && snapshot.translationVisible) kinds.push('translation');
    kinds.push('global-agent');
    return {
      ...windowServices,
      sidebar,
      contentUrl: chatContentUrl,
      supportsHistory,
      actionsDisabled,
      tabs: kinds.map((kind) => ({
        kind,
        disabled: kind === 'article' && !source,
        label: windowServices.t(kind === 'article' && !source ? 'workspace-no-article' : `workspace-${kind}`),
      })),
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
        const { switchChatHost } = await import('../modules/chatHostController');
        await switchChatHost(sidebar ? 'window' : 'sidebar');
      },
    };
  };
  const view = getChatUI(header.ownerDocument).header(header, read());
  const tabs = header.firstElementChild as HTMLElement;
  headers.set(tabs, {
    refresh: () => {
      view.update(read());
    },
    setActions(supported, disabled) {
      if (supportsHistory === supported && actionsDisabled === disabled) return;
      supportsHistory = supported;
      actionsDisabled = disabled;
      view.update(read());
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
