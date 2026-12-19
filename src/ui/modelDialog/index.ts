import { flushSync, mount, unmount } from 'svelte';
import ModelDialog from './ModelDialog.svelte';
import type { MountDialog } from './contract';

// This entry runs in the dialog's own Window. Never load Svelte into the plugin sandbox.
const mountDialog: MountDialog = (props) => {
  const app = mount(ModelDialog, { target: document.getElementById('root')!, props });
  flushSync();
  return {
    read: app.read,
    updateSubscription: (key, patch) => flushSync(() => app.updateSubscription(key, patch)),
    destroy: () => void unmount(app),
  };
};
Object.assign(window, { mountModelDialog: mountDialog });
