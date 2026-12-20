import type { WorkspaceView } from '../../chat/contract';
import { sessionMessageContainer } from '../../../utils/chatSessionDOM';
import { mountChatHistoryPanel } from './chatHistoryPanel';
import { resetChatEmptyState } from './chatEmptyState';
import { clearChatMessages } from './messages';
import type { InputAreaContext } from './inputArea';
import type { Session } from '../../../modules/chatManager';
import { getSessionId, getWorkspaceSnapshot, type ChatWorkspaceHost } from '../../../modules/chatWorkspace';
import { getReaderSourceLabel } from './readerBarPopup';
import { renderPersistedTranscript } from './chatUI';

export function workspaceSession(host: ChatWorkspaceHost): Session | undefined {
  const snapshot = getWorkspaceSnapshot(host);
  const sessionId = getSessionId(snapshot.activeKind, snapshot.sourceTabId);
  if (!sessionId) return undefined;
  const sourceTabId = snapshot.activeKind === 'global-agent' ? undefined : snapshot.sourceTabId;
  return addon.chatManager.getOrCreateSession({
    sessionId,
    kind: snapshot.activeKind,
    sourceTabId,
    itemId: sourceTabId ? Zotero.Reader.getByTabID(sourceTabId)?.itemID : undefined,
  });
}

export function workspaceInputContext(host: ChatWorkspaceHost, session: Session): InputAreaContext {
  const snapshot = getWorkspaceSnapshot(host);
  const reader = session.sourceTabId ? Zotero.Reader.getByTabID(session.sourceTabId) : undefined;
  return {
    sessionId: session.id,
    sessionKind: session.kind,
    sourceTabId: session.sourceTabId,
    captureSourceTabId: snapshot.sourceTabId,
    sourceLabel: reader ? getReaderSourceLabel(reader) : undefined,
    chatModeAdjustable: session.kind === 'article',
    allowScreenshot: true,
    allowSelectionHint: session.kind !== 'global-agent',
  };
}

interface HistoryView {
  workspace: WorkspaceView;
  updateActions: (supportsHistory: boolean, disabled: boolean) => void;
  refresh(): void;
  layout(): void;
}

/** Host-local state, shared conversation actions and interruptible history transitions. */
export function createChatHistoryController() {
  let visible = false;
  let animating = false;
  let sequence = 0;
  let currentView: HistoryView | undefined;
  let unmountPanel: (() => void) | undefined;
  function clear(session: Session) {
    const container = sessionMessageContainer(session.id);
    if (container) clearChatMessages(container);
    addon.chatManager.clearSectionHistory(session.id);
    resetChatEmptyState(session);
  }
  function startNew(session: Session | undefined): boolean {
    if (!session || animating || session.pending.abortController) return false;
    if (session.kind === 'translation') clear(session);
    else if (!addon.chatManager.startNewConversation(session)) return false;
    visible = false;
    return true;
  }
  function disposePanel(view: HistoryView) {
    unmountPanel?.();
    unmountPanel = undefined;
    view.workspace.historyHost.replaceChildren();
    delete view.workspace.historyHost.dataset.sessionId;
  }
  function update(session: Session, view: HistoryView) {
    if (currentView && currentView.workspace.historyHost !== view.workspace.historyHost) disposePanel(currentView);
    currentView = view;
    const supportsHistory = session.kind !== 'translation';
    if (!supportsHistory) visible = false;
    view.updateActions(supportsHistory, !!session.pending.abortController || animating);
    if (visible && (view.workspace.historyHost.dataset.sessionId !== session.id || !view.workspace.historyHost.firstElementChild)) {
      disposePanel(view);
      view.workspace.historyHost.dataset.sessionId = session.id;
      const isCurrentPanel = () =>
        currentView?.workspace.historyHost === view.workspace.historyHost && view.workspace.historyHost.dataset.sessionId === session.id;
      const render = async () => {
        const container = sessionMessageContainer(session.id);
        if (container) await renderPersistedTranscript(session, container, true);
      };
      unmountPanel = mountChatHistoryPanel(view.workspace.historyHost, session, {
        onActivate: async () => {
          if (!isCurrentPanel()) return;
          await render();
          if (!isCurrentPanel()) return;
          visible = false;
          view.refresh();
        },
        onCurrentDeleted: async () => {
          if (isCurrentPanel()) await render();
        },
        onClose: () => {
          if (isCurrentPanel() && !animating) {
            visible = false;
            view.refresh();
          }
        },
      });
    }
    const id = ++sequence;
    animating = true;
    view.workspace.show(visible ? 'history' : 'chat', view.layout, () => {
      if (id !== sequence) return;
      animating = false;
      if (!visible) disposePanel(view);
      view.updateActions(supportsHistory, !!session.pending.abortController);
    });
    if (animating) view.updateActions(supportsHistory, true);
  }
  return {
    get visible() {
      return visible;
    },
    set visible(value: boolean) {
      visible = value;
    },
    get animating() {
      return animating;
    },
    clear,
    startNew,
    update,
    toggle(session: Session | undefined) {
      if (!session || session.kind === 'translation' || session.pending.abortController || animating) return false;
      visible = !visible;
      return true;
    },
    dispose() {
      sequence++;
      if (currentView) disposePanel(currentView);
      currentView = undefined;
      visible = false;
      animating = false;
    },
  };
}
