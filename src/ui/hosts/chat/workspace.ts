import { chatContentUrl, getChatUI, ownChatView, releaseChatView } from '../../../runtime/chatRuntime';
import { applyChatFontSize } from '../../../utils/chatFontSize';
import { SHARED_CHAT_DRAFT_ID } from '../../../utils/chatDraft';
import {
  installChatSelectionCopyHandler,
  registerChatSelectionCopyContainer,
  uninstallChatSelectionCopyHandler,
} from '../../../utils/chatSelectionCopy';
import { sessionMessageContainer } from '../../../utils/chatSessionDOM';
import { registerChatSkinRoot } from '../../../utils/chatSkin';
import { getString } from '../../../utils/locale';
import { renderMarkdown } from '../../../utils/markdown';
import { attachMarkdownHandlers, createSkinPreview, renderPersistedTranscript } from './chatUI';
import { createChatHistoryController, workspaceSession, workspaceInputContext } from './chatViewController';
import { GLOBAL_AGENT_SESSION_ID, subscribeChatWorkspace, type ChatWorkspaceHost } from '../../../modules/chatWorkspace';
import { createChatEmptyBinding, syncChatEmptyState } from './chatEmptyState';
import { mountChatHeader, updateChatHeaderActions, refreshChatHeader, disposeChatHeader } from './chatHeader';
import { InputArea, type InputAreaAPI } from './inputArea';
import { registerChatMessageList } from './messages';

function sidebarRoot(host: HTMLElement) {
  registerChatSkinRoot(host);
  const root = host.attachShadow({ mode: 'open' });
  for (const path of ['styles/katex.min.css', 'styles/atom-one.css', 'app.css', 'zoteroAIBar.css', 'scripts/chat.css', 'styles/skins.css']) {
    const link = host.ownerDocument.createElement('link');
    link.rel = 'stylesheet';
    link.href = chatContentUrl + path;
    root.append(link);
  }
  return root;
}

export function mountChatWorkspace(root: HTMLElement, host: ChatWorkspaceHost, layout = () => {}) {
  const doc = root.ownerDocument;
  const sidebar = host === 'sidebar';
  const pages = new Map<string, HTMLElement>();
  addon.data.sidePaneBodyMap = pages;
  installChatSelectionCopyHandler(doc);
  const ui = getChatUI(doc);
  const workspace = ui.workspace(root, sidebar);
  const history = createChatHistoryController();
  let preview = false;
  let disposed = false;

  const tabs = mountChatHeader(workspace.header, host, {
    history: () => {
      if (history.toggle(workspaceSession(host))) refresh();
    },
    newChat: () => {
      if (history.startNew(workspaceSession(host))) refresh();
    },
    showPreview: (visible) => {
      preview = visible;
    },
    previewVisible: () => preview,
    refresh,
  });
  const inputTarget = sidebar ? sidebarRoot(workspace.inputHost) : workspace.inputHost;
  const input = InputArea(doc, GLOBAL_AGENT_SESSION_ID, {
    sessionKind: 'global-agent',
    chatModeAdjustable: false,
    allowScreenshot: true,
    allowSelectionHint: false,
    draftId: SHARED_CHAT_DRAFT_ID,
    resolveMessageContainer: sessionMessageContainer,
    onRenderUserBubble: sidebar
      ? undefined
      : async (bubble, text, sessionId) => {
          const body = bubble.querySelector<HTMLElement>('.chat-message');
          if (!body || !text) return;
          const html = await renderMarkdown(text, addon.chatManager.sessionsMap.get(sessionId)?.itemId);
          if (!body.isConnected) return;
          body.innerHTML = html;
          attachMarkdownHandlers(body);
          body.dataset.markdown = text;
        },
  });
  if (sidebar) registerChatSkinRoot(input);
  else input.style.userSelect = 'none';
  inputTarget.append(input);
  addon.data.sharedInputAreas.add(input);
  const inputAPI = (input as HTMLElement & { _inputAreaAPI: InputAreaAPI })._inputAreaAPI;

  function select(id: string) {
    const page = workspace.select(id);
    if (!pages.has(id)) {
      const target = sidebar ? sidebarRoot(page.querySelector<HTMLElement>('#ai-bar-chat-root')!) : page;
      const empty = createChatEmptyBinding();
      const view = ui.sessionPage(target, {
        sidebar,
        t: getString,
        translationLabel: (text) => getString('chat-turn-navigator-translation', { args: { text } }),
        turnLabel: (index) => getString('chat-turn-navigator-turn-label', { args: { index: index + 1 } }),
        empty: empty.props,
      });
      const { shell, messageContainer } = view;
      registerChatSkinRoot(shell);
      if (sidebar) registerChatSkinRoot(messageContainer);
      applyChatFontSize(messageContainer);
      const releaseSelection = registerChatSelectionCopyContainer(messageContainer);
      const releaseMessages = registerChatMessageList(messageContainer, view);
      const releaseEmpty = empty.bind(messageContainer, view.refreshEmpty);
      pages.set(id, page);
      ownChatView(page, () => {
        releaseSelection();
        releaseMessages();
        releaseEmpty();
        view.destroy();
        pages.delete(id);
        if (!disposed) workspace.remove(id);
      });
    }
    return sessionMessageContainer(id)!;
  }

  function refresh() {
    if (disposed) return;
    refreshChatHeader(tabs);
    if (__env__ !== 'production' && preview) {
      const container = select('__skin-preview__');
      if (!container.firstElementChild) container.appendChild(createSkinPreview(doc));
      history.dispose();
      workspace.show('preview', layout, () => {});
      return;
    }
    const session = workspaceSession(host);
    if (!session) return;
    const container = select(session.id);
    syncChatEmptyState(session, container);
    void renderPersistedTranscript(session, container);
    history.update(session, {
      workspace,
      updateActions: (supported, disabled) => updateChatHeaderActions(tabs, supported, disabled),
      refresh,
      layout,
    });
    inputAPI.setContext(workspaceInputContext(host, session));
  }

  const unsubscribe = subscribeChatWorkspace(refresh);
  const unsubscribeHistory = addon.chatManager.subscribeHistory(refresh);
  return {
    refresh,
    dispose() {
      disposed = true;
      unsubscribe();
      unsubscribeHistory();
      history.dispose();
      disposeChatHeader(tabs);
      inputAPI.dispose();
      for (const page of pages.values()) releaseChatView(page);
      uninstallChatSelectionCopyHandler(doc);
      workspace.destroy();
    },
  };
}
