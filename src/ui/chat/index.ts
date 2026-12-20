import TurnNavigator from './TurnNavigator.svelte';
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

export const chatUI: ChatUI = {
  mountNavigator(target, props) {
    const { app, destroy } = mountWindow(TurnNavigator, props, target);
    return { refresh: () => flushSync(() => app.refresh()), destroy };
  },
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
    return { finish: (usage) => flushSync(() => app.finish(usage)), destroy };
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
