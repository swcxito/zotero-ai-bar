import type { HistoryState } from '../../chat/contract';
import { getChatUI, chatContentUrl } from '../../../runtime/chatRuntime';
import type { Session } from '../../../modules/chatManager';
import { getString } from '../../../utils/locale';

export interface ChatHistoryPanelOptions {
  onActivate: (conversationId: string) => void | Promise<void>;
  onCurrentDeleted: () => void | Promise<void>;
  onClose: () => void;
}

export function mountChatHistoryPanel(host: HTMLElement, session: Session, options: ChatHistoryPanelOptions): () => void {
  const { mountHistory } = getChatUI(host.ownerDocument);
  const manager = addon.chatManager;
  const read = (): HistoryState => ({
    busy: !!session.pending.abortController,
    currentId: session.conversationId,
    items: manager.listConversations(session).map((item) => {
      const last = item.turns.at(-1);
      return {
        id: item.id,
        title: item.title,
        favorite: item.favorite,
        lastMessageAt: item.lastMessageAt,
        preview: last?.userText || last?.assistantMarkdown || '',
      };
    }),
  });
  let disposed = false;
  const view = mountHistory(host, {
    contentUrl: chatContentUrl,
    t: getString,
    initial: read(),
    subscribe(update) {
      return manager.subscribeHistory(() => {
        if (disposed) return;
        if (!host.isConnected) dispose();
        else update(read());
      });
    },
    close: options.onClose,
    activate(id) {
      if (manager.activateConversation(session, id)) void options.onActivate(id);
    },
    rename(id, title) {
      if (!session.pending.abortController) manager.renameConversation(id, title);
    },
    toggleFavorite(id) {
      if (!session.pending.abortController) manager.toggleFavorite(id);
    },
    remove(id) {
      const current = session.conversationId === id;
      if (manager.deleteConversation(session, id) && current) void options.onCurrentDeleted();
    },
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    view.destroy();
  }
  return dispose;
}
