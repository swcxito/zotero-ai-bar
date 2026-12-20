import { flushSync } from 'svelte';
import { mountWindow, renderer } from '../shared/mountWindow';
import type { PreferencesUI } from './contract';
import PromptPreview from './PromptPreview.svelte';
import SkinPicker from './SkinPicker.svelte';
import WebDavSync from './WebDavSync.svelte';

export const preferencesUI: PreferencesUI = {
  skinPicker: renderer(SkinPicker),
  promptPreview: renderer(PromptPreview),
  webDavSync(target, props) {
    const { app, destroy } = mountWindow(WebDavSync, props, target);
    return {
      syncForm: (form) => flushSync(() => app.syncForm(form)),
      destroy,
    };
  },
};

Object.assign(globalThis, { __zaibarPrefsUI: preferencesUI });
