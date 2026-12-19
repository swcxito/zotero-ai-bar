<script lang="ts">
  import { onDestroy } from 'svelte';
  import { BUTTON_VARIANTS } from '../shared/buttonVariants';
  import { showRipple } from '../shared/ripple';
  import type { WindowServices } from '../shared/contract';

  const {
    icon,
    name,
    title,
    label,
    run,
  }: Pick<WindowServices, 'icon'> & {
    name: 'Copy' | 'Markdown' | 'Redo';
    title: string;
    label: string;
    run: () => boolean | void;
  } = $props();
  let copied = $state(false);
  let timer: number | undefined;
  function click(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    showRipple(event, event.currentTarget);
    if (run() === true && name !== 'Redo') {
      copied = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => (copied = false), 4000);
    }
  }
  onDestroy(() => window.clearTimeout(timer));
</script>

<button type="button" class={[BUTTON_VARIANTS.action, name === 'Redo' && 'retry-action']} {title} onclick={click}>
  <span class="inline-flex" aria-hidden="true" use:icon={name}></span>
  <span class="btn-label">{copied ? 'Copied' : label}</span>
</button>
