import { flushSync } from 'svelte';
import { mountWindow } from '../shared/mountWindow';
import type { ChatUI } from './contract';
import EmptyState from './EmptyState.svelte';
import HistoryPanel from './HistoryPanel.svelte';
import Composer from './Composer.svelte';
import Message from './Message.svelte';

const chatUI: ChatUI = {
  mountEmpty(target, props) {
    const { app, destroy } = mountWindow(EmptyState, props, target);
    return { update: (poem) => flushSync(() => app.update(poem)), destroy };
  },
  mountHistory(target, props) {
    const { app, destroy } = mountWindow(HistoryPanel, props, target);
    return { update: app.update, destroy };
  },
  mountMessage(target, props) {
    return mountWindow(Message, props, target).destroy;
  },
  mountComposer(target, props) {
    const { app, destroy } = mountWindow(Composer, props, target);
    return {
      controls: app.controls(),
      setHint: (text) => flushSync(() => app.setHint(text)),
      setCapture: (...args) => flushSync(() => app.setCapture(...args)),
      setMode: (...args) => flushSync(() => app.setMode(...args)),
      setEffort: (...args) => flushSync(() => app.setEffort(...args)),
      setSend: (...args) => flushSync(() => app.setSend(...args)),
      destroy,
    };
  },
};

Object.assign(window, { __zaibarChatUI: chatUI });
