import { styleUrl } from '../../../runtime/styleReload';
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
import { attachMarkdownHandlers, createChatViewCommands, createSkinPreview, renderPersistedTranscript } from './chatUI';
import { createChatHistoryController, workspaceSession, workspaceInputContext } from './chatViewController';
import { GLOBAL_AGENT_SESSION_ID, subscribeChatWorkspace, type ChatWorkspaceHost } from '../../../modules/chatWorkspace';
import { createChatEmptyBinding, syncChatEmptyState } from './chatEmptyState';
import { createHeaderState } from './chatHeader';
import { installChatFindShortcut, closeChatFind } from './chatFind';
import { createInputAreaSession } from './inputArea';
import { bindSessionPageToStore, copyTranscriptEntry } from './messages';

const SIDEBAR_COMPOSER_STYLESHEETS = ['app.css', 'scripts/ui.css', 'styles/skins.css'].map((path) => chatContentUrl + path);
const SIDEBAR_STYLESHEETS = ['styles/katex.min.css', 'styles/atom-one.css', ...SIDEBAR_COMPOSER_STYLESHEETS].map((path) =>
  path.startsWith(chatContentUrl) ? path : chatContentUrl + path
);

export function mountChatWorkspace(root: HTMLElement, host: ChatWorkspaceHost, layout = () => {}) {
  const doc = root.ownerDocument;
  const sidebar = host === 'sidebar';
  const pages = new Map<string, HTMLElement>();
  const emptyBindings = new Map<string, ReturnType<typeof createChatEmptyBinding>>();
  addon.data.sidePaneBodyMap = pages;
  installChatSelectionCopyHandler(doc);
  const ui = getChatUI(doc);
  const history = createChatHistoryController();
  let preview = false;
  let disposed = false;

  const headerState = createHeaderState(host, {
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

  const inputSession = createInputAreaSession(doc, GLOBAL_AGENT_SESSION_ID, {
    sessionKind: 'global-agent',
    chatModeAdjustable: false,
    allowScreenshot: true,
    allowSelectionHint: false,
    draftId: SHARED_CHAT_DRAFT_ID,
    skin: sidebar ? registerChatSkinRoot : undefined,
    userSelectNone: !sidebar,
    resolveMessageContainer: sessionMessageContainer,
  });

  const workspace = ui.workspace(root, {
    sidebar,
    styleUrl: typeof __env__ !== 'undefined' && __env__ === 'development' ? styleUrl : undefined,
    stylesheets: SIDEBAR_STYLESHEETS,
    composerStylesheets: SIDEBAR_COMPOSER_STYLESHEETS,
    skin: registerChatSkinRoot,
    header: headerState.read(),
    composer: inputSession.composerProps,
    createPage(id) {
      const empty = createChatEmptyBinding();
      emptyBindings.set(id, empty);
      const commands = createChatViewCommands({
        sessionId: id,
        getContainer: () => sessionMessageContainer(id),
      });
      return {
        sidebar,
        t: getString,
        translationLabel: (text) => getString('chat-turn-navigator-translation', { args: { text } }),
        turnLabel: (index) => getString('chat-turn-navigator-turn-label', { args: { index: index + 1 } }),
        empty: empty.props,
        commands,
        itemId: addon.chatManager.sessionsMap.get(id)?.itemId,
        renderUserMarkdown: sidebar
          ? undefined
          : async (body, text) => {
              if (!text) return;
              const html = await renderMarkdown(text, addon.chatManager.sessionsMap.get(id)?.itemId);
              if (!body.isConnected) return;
              body.innerHTML = html;
              attachMarkdownHandlers(body);
              body.dataset.markdown = text;
            },
        copyEntry: (entry, element, markdown) => copyTranscriptEntry(entry, element, markdown, commands.copyText),
      };
    },
  });

  const inputHandle = inputSession.attach(workspace.composer()!);

  let searchContainer: HTMLElement | null = null;
  const disposeFind = installChatFindShortcut(sidebar ? root : doc.documentElement, () => searchContainer);
  function setSearchContainer(container: HTMLElement | null) {
    if (searchContainer !== container) closeChatFind(doc);
    searchContainer = container;
  }

  function select(id: string) {
    const page = workspace.select(id);
    if (!pages.has(id)) {
      const view = workspace.pageView(id)!;
      const empty = emptyBindings.get(id)!;
      emptyBindings.delete(id);
      const { shell, messageContainer } = view;
      registerChatSkinRoot(shell);
      applyChatFontSize(messageContainer);
      const releaseSelection = registerChatSelectionCopyContainer(messageContainer);
      const storeBinding = bindSessionPageToStore(id, view, {
        getItemId: () => addon.chatManager.sessionsMap.get(id)?.itemId,
      });
      const releaseEmpty = empty.bind(messageContainer, view.refreshEmpty);
      pages.set(id, page);
      ownChatView(page, () => {
        if (searchContainer === messageContainer) setSearchContainer(null);
        releaseSelection();
        storeBinding.dispose();
        releaseEmpty();
        pages.delete(id);
        if (!disposed) workspace.remove(id);
      });
    }
    return sessionMessageContainer(id)!;
  }

  function refresh() {
    if (disposed) return;
    workspace.setHeader(headerState.read());
    if (__env__ !== 'production' && preview) {
      setSearchContainer(null);
      const container = select('__skin-preview__');
      if (!container.firstElementChild) container.appendChild(createSkinPreview(doc));
      history.dispose();
      workspace.show('preview', layout, () => {});
      return;
    }
    const session = workspaceSession(host);
    if (!session) return setSearchContainer(null);
    const container = select(session.id);
    syncChatEmptyState(session, container);
    void renderPersistedTranscript(session, container);
    history.update(session, {
      workspace,
      updateActions: (supported, disabled) => {
        if (headerState.setActions(supported, disabled)) workspace.setHeader(headerState.read());
      },
      refresh,
      layout,
    });
    setSearchContainer(history.visible ? null : container);
    inputHandle.setContext(workspaceInputContext(host, session));
  }

  const unsubscribe = subscribeChatWorkspace(refresh);
  const unsubscribeHistory = addon.chatManager.subscribeHistory(refresh);
  return {
    refresh,
    dispose() {
      disposed = true;
      disposeFind();
      unsubscribe();
      unsubscribeHistory();
      history.dispose();
      inputHandle.dispose();
      for (const page of pages.values()) releaseChatView(page);
      uninstallChatSelectionCopyHandler(doc);
      workspace.destroy();
    },
  };
}
