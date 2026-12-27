import ReaderToolbar from './ReaderToolbar.svelte';
import ImageViewer from './ImageViewer.svelte';
import Header from './Header.svelte';
import ToolActivity from './ToolActivity.svelte';
import { flushSync } from 'svelte';
import { mountWindow } from '../shared/mountWindow';
import type { ChatUI } from './contract';
import HistoryPanel from './HistoryPanel.svelte';
import FindBar from './FindBar.svelte';
import Composer from './Composer.svelte';
import Message from './Message.svelte';

import SelectionPopover from './SelectionPopover.svelte';
import CitationPopover from './CitationPopover.svelte';
import CaptureOverlay from './CaptureOverlay.svelte';
import ChatWorkspace from './ChatWorkspace.svelte';
import ChatSessionPage from './ChatSessionPage.svelte';
import CodeHeader from './CodeHeader.svelte';
import ModalDialog from '../shared/ModalDialog.svelte';

export const chatUI: ChatUI = {
  workspace(target, options) {
    const props = typeof options === 'boolean' ? { sidebar: options } : options;
    const { app, destroy } = mountWindow(ChatWorkspace, props, target);
    return {
      ...app.hosts(),
      composer: app.composer,
      pageView: app.pageView,
      setHeader: app.setHeader,
      setHistory: app.setHistory,
      select: app.select,
      remove: app.remove,
      show: app.show,
      destroy,
    };
  },
  sessionPage(target, props) {
    const { app, destroy } = mountWindow(ChatSessionPage, props, target);
    return {
      ...app.elements(),
      refreshEmpty: app.refreshEmpty,
      insertMessages: app.insertMessages,
      removeMessage: app.removeMessage,
      clearMessages: app.clearMessages,
      destroy,
    };
  },
  dialog: (target, props) => mountWindow(ModalDialog, props, target).destroy,
  capture: (target, props) => mountWindow(CaptureOverlay, props, target).destroy,
  selection(target, props) {
    const { app, destroy } = mountWindow(SelectionPopover, props, target);
    return { contains: app.contains, dismiss: app.dismiss, destroy };
  },
  citation: (target, props) => mountWindow(CitationPopover, props, target).destroy,
  codeHeader: (target, props) => mountWindow(CodeHeader, props, target).destroy,
  mountToolbar(target, props) {
    const { app, destroy } = mountWindow(ReaderToolbar, props, target);
    return { disable: () => flushSync(() => app.disable()), destroy };
  },
  viewer(target, props) {
    const { app, destroy } = mountWindow(ImageViewer, props, target);
    return { element: app.element, destroy };
  },

  header(target, initial) {
    const { app, destroy } = mountWindow(Header, { data: initial }, target);
    return { update: app.update, destroy };
  },

  activity(target, title) {
    const { app, destroy } = mountWindow(ToolActivity, { target, title }, target);
    return { content: app.content(), setExpanded: app.setExpanded, openForProgress: app.openForProgress, setStatus: app.setStatus, destroy };
  },

  mountHistory(target, props) {
    const { destroy } = mountWindow(HistoryPanel, props, target);
    return { destroy };
  },
  mountMessage(target, props) {
    const { app, destroy } = mountWindow(Message, { ...props, root: target }, target);
    return {
      beginOutput: app.beginOutput,
      disableRetry: app.disableRetry,
      finish: app.finish,
      ensureTextSegment: app.ensureTextSegment,
      dropEmptyTextSegments: app.dropEmptyTextSegments,
      updateTextSegment: app.updateTextSegment,
      addTool: app.addTool,
      updateTool: app.updateTool,
      addReasoning: app.addReasoning,
      addAsk: app.addAsk,
      resolveAsk: app.resolveAsk,
      removeBlock: app.removeBlock,
      upsertTranslation: app.upsertTranslation,
      clearTranslation: app.clearTranslation,
      addToolTranslation: app.addToolTranslation,
      setActivityStatus: app.setActivityStatus,
      foldActivity: app.foldActivity,
      destroy,
    };
  },
  mountFind(target, props) {
    const { app, destroy } = mountWindow(FindBar, props, target);
    return { input: app.field(), update: (...args) => flushSync(() => app.update(...args)), destroy };
  },
  mountComposer(target, props) {
    const { app, destroy } = mountWindow(Composer, props, target);
    return {
      element: app.element,
      setHint: (...args) => flushSync(() => app.setHint(...args)),
      setContext: (context) => flushSync(() => app.setContext(context)),
      setImages: (images) => flushSync(() => app.setImages(images)),
      setTokens: (...args) => flushSync(() => app.setTokens(...args)),
      setStreaming: (active) => flushSync(() => app.setStreaming(active)),
      clearDraft: () => flushSync(() => app.clearDraft()),
      destroy,
    };
  },
};
