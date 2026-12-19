import { flushSync, mount, unmount, type Component } from 'svelte';

// Called from the browser entry for each window. Only the view contract crosses into the sandbox.
export function mountWindow<Props extends Record<string, any>, Exports extends Record<string, any>>(
  component: Component<Props, Exports>,
  props: Props
) {
  const target = document.getElementById('root');
  if (!target) throw new Error('Missing Svelte window root');
  const app = mount(component, { target, props });
  flushSync();
  return { app, destroy: () => void unmount(app) };
}
