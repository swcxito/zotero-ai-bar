import ReaderToolbar from './ReaderToolbar.svelte';
import ImageViewer from './ImageViewer.svelte';
import Header from './Header.svelte';
import ToolCard from './ToolCard.svelte';
import ToolActivity from './ToolActivity.svelte';
import AskUser from './AskUser.svelte';
import Translation from './Translation.svelte';
import { flushSync } from 'svelte';
import { renderer, mountWindow } from '../shared/mountWindow';
import type { ChatUI } from './contract';
import EmptyState from './EmptyState.svelte';
import HistoryPanel from './HistoryPanel.svelte';
import Composer from './Composer.svelte';
import Message from './Message.svelte';

import SelectionPopover from './SelectionPopover.svelte';
import CitationPopover from './CitationPopover.svelte';
import CaptureOverlay from './CaptureOverlay.svelte';
import ChatWorkspace from './ChatWorkspace.svelte';
import ChatSessionPage from './ChatSessionPage.svelte';
import CodeHeader from './CodeHeader.svelte';

export const chatUI: ChatUI = {
  workspace(target, sidebar) {
    const { app, destroy } = mountWindow(ChatWorkspace, { sidebar }, target);
    return { ...app.hosts(), select: app.select, remove: app.remove, show: app.show, destroy };
  },
  sessionPage(target, props) {
    const { app, destroy } = mountWindow(ChatSessionPage, props, target);
    return { ...app.elements(), destroy };
  },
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
  viewer: renderer(ImageViewer),

  header: renderer(Header),

  tool(target, initial) {
    const { app, destroy } = mountWindow(ToolCard, { root: target, initial }, target);
    return { update: (...args) => flushSync(() => app.update(...args)), destroy };
  },
  activity(target, title) {
    const { app, destroy } = mountWindow(ToolActivity, { target, title }, target);
    return { content: app.content(), setExpanded: app.setExpanded, openForProgress: app.openForProgress, setStatus: app.setStatus, destroy };
  },
  ask: renderer(AskUser),
  translation: renderer(Translation),

  mountEmpty(target, props) {
    const { app, destroy } = mountWindow(EmptyState, { ...props, root: target }, target);
    return { refresh: app.refresh, destroy };
  },
  mountHistory(target, props) {
    const { destroy } = mountWindow(HistoryPanel, props, target);
    return { destroy };
  },
  mountMessage(target, props) {
    const { app, destroy } = mountWindow(Message, { ...props, root: target }, target);
    return {
      beginOutput: () => flushSync(app.beginOutput),
      disableRetry: () => flushSync(app.disableRetry),
      finish: (...args) => flushSync(() => app.finish(...args)),
      destroy,
    };
  },
  mountComposer(target, props) {
    const { app, destroy } = mountWindow(Composer, props, target);
    return {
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

Object.assign(globalThis, { __zaibarChatUI: chatUI });
