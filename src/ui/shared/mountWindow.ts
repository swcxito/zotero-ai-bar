import { flushSync, mount, unmount, type Component } from 'svelte';
import { writable, type Readable } from 'svelte/store';
import type { Render } from './contract';

// Called from the browser entry for each window. Only the view contract crosses into the sandbox.
export function mountWindow<Props extends Record<string, any>, Exports extends Record<string, any>>(
  component: Component<Props, Exports>,
  props: Props,
  target: HTMLElement | ShadowRoot | null = document.getElementById('root')
) {
  if (!target) throw new Error('Missing Svelte window root');
  const app = mount(component, { target, props });
  flushSync();
  return { app, destroy: () => void unmount(app) };
}

// Host callbacks can query the rendered nodes immediately after a state change.
export function renderer<T>(component: Component<{ data: Readable<T> }>): Render<T> {
  return (target, initial) => {
    const data = writable(initial);
    const { destroy } = mountWindow(component, { data }, target);
    return { update: (next) => flushSync(() => data.set(next)), destroy };
  };
}
