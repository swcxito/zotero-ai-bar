import type { HistoryState } from '../ui/chat/contract';
import { getChatUI, chatContentUrl } from './chatRuntime';
import type { Session } from '../modules/chatManager';
import type { PersistedConversation } from '../modules/chatHistoryStore';
import { getString } from '../utils/locale';

export interface ChatHistoryPanelOptions {
  onActivate: (conversationId: string) => void | Promise<void>;
  onCurrentDeleted: () => void | Promise<void>;
  onClose: () => void;
}

function previewText(conversation: PersistedConversation): string {
  const turn = conversation.turns.at(-1);
  return (turn?.userText || turn?.assistantMarkdown || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[`*_>#~-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function mountChatHistoryPanel(host: HTMLElement, session: Session, options: ChatHistoryPanelOptions): () => void {
  const { mountHistory } = getChatUI(host.ownerDocument);
  const manager = addon.chatManager;
  const read = (): HistoryState => ({
    busy: !!session.pending.abortController,
    currentId: session.conversationId,
    items: manager.listConversations(session).map((item) => ({
      id: item.id,
      title: item.title,
      favorite: item.favorite,
      lastMessageAt: item.lastMessageAt,
      preview: previewText(item),
    })),
  });
  const view = mountHistory(host, {
    contentUrl: chatContentUrl,
    t: getString,
    initial: read(),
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
  let disposed = false;
  const unsubscribe = manager.subscribeHistory(() => {
    if (disposed) return;
    if (!host.isConnected) dispose();
    else view.update(read());
  });
  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    view.destroy();
  }
  return dispose;
}
