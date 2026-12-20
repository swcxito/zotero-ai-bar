import type { HistoryProps, HistoryState } from '../../chat/contract';
import { getChatUI, chatContentUrl } from '../../../runtime/chatRuntime';
import type { Session } from '../../../modules/chatManager';
import { getString } from '../../../utils/locale';

export interface ChatHistoryPanelOptions {
  onActivate: (conversationId: string) => void | Promise<void>;
  onCurrentDeleted: () => void | Promise<void>;
  onClose: () => void;
}

export function createHistoryPanelProps(host: HTMLElement, session: Session, options: ChatHistoryPanelOptions): HistoryProps {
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
  return {
    contentUrl: chatContentUrl,
    t: getString,
    initial: read(),
    subscribe(update) {
      let active = true;
      const unsubscribe = manager.subscribeHistory(() => {
        if (!active) return;
        if (!host.isConnected) {
          active = false;
          unsubscribe();
          return;
        }
        update(read());
      });
      return () => {
        active = false;
        unsubscribe();
      };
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
  };
}

export function mountChatHistoryPanel(host: HTMLElement, session: Session, options: ChatHistoryPanelOptions): () => void {
  const { mountHistory } = getChatUI(host.ownerDocument);
  let disposed = false;
  const view = mountHistory(host, createHistoryPanelProps(host, session, options));
  return () => {
    if (disposed) return;
    disposed = true;
    view.destroy();
  };
}
