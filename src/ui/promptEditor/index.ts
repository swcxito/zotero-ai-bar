import { mountWindow } from '../shared/mountWindow';
import type { MountPromptEditor } from './contract';
import PromptEditor from './PromptEditor.svelte';

const mountPromptEditor: MountPromptEditor = (props) => {
  const { app, destroy } = mountWindow(PromptEditor, props);
  return { read: app.read, destroy };
};
Object.assign(window, { mountPromptEditor });
