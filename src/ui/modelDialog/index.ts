import { flushSync } from 'svelte';
import { mountWindow } from '../shared/mountWindow';
import ModelDialog from './ModelDialog.svelte';
import type { MountDialog } from './contract';

// This entry runs in the dialog's own Window. Never load Svelte into the plugin sandbox.
const mountDialog: MountDialog = (props) => {
  const { app, destroy } = mountWindow(ModelDialog, props);
  return {
    read: app.read,
    updateSubscription: (key, patch) => flushSync(() => app.updateSubscription(key, patch)),
    destroy,
  };
};
Object.assign(window, { mountModelDialog: mountDialog });
