<script lang="ts">
  import IconButton from '../shared/IconButton.svelte';
  import { onDestroy } from 'svelte';
  import { BUTTON_VARIANTS } from '../shared/buttonVariants';
  import { showRipple } from '../shared/ripple';
  import type { WindowServices } from '../shared/contract';

  let {
    icon,
    name,
    title,
    label,
    run,
    code = false,
    copiedLabel = 'Copied',
    disabled = false,
  }: Pick<WindowServices, 'icon'> & {
    name: 'Copy' | 'Markdown' | 'Redo';
    title: string;
    label?: string;
    run: () => boolean | void;
    copiedLabel?: string;
    code?: boolean;
    disabled?: boolean;
  } = $props();
  let copied = $state(false);
  let timer: number | undefined;
  function click(event: MouseEvent & { currentTarget: HTMLButtonElement }) {
    if (code) event.stopPropagation();
    else showRipple(event, event.currentTarget);
    if (run() === true && name !== 'Redo') {
      copied = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => (copied = false), code ? 1600 : 4000);
    }
  }
  onDestroy(() => window.clearTimeout(timer));
</script>

{#if code}
  <IconButton
    {icon}
    class={copied ? 'chat-code-copy is-copied' : 'chat-code-copy'}
    name={copied ? 'Check' : 'Copy'}
    label={copied ? copiedLabel : title}
    onclick={click}
  />
{:else}
  <button
    type="button"
    {disabled}
    style:opacity={disabled ? '0.4' : undefined}
    style:pointer-events={disabled ? 'none' : undefined}
    class={[BUTTON_VARIANTS.action, name === 'Redo' && 'retry-action']}
    {title}
    onclick={click}
  >
    <span class="inline-flex" aria-hidden="true" use:icon={name}></span>
    <span class="btn-label">{copied ? copiedLabel : label}</span>
  </button>
{/if}
