<script lang="ts">
  import { onDestroy } from 'svelte';
  import Popover from '../shared/Popover.svelte';
  import type { SelectionProps } from './contract';

  const { anchor, skin, close, t, copy }: SelectionProps = $props();
  let popup: Popover;
  let copied = $state<boolean>();
  let timer: number | undefined;
  const success = $derived(t('chat-selection-copy-copied'));
  export function contains(node: Node) {
    return popup.contains(node);
  }
  export function dismiss() {
    popup.dismiss();
  }
  function select(event: MouseEvent, markdown: boolean) {
    event.preventDefault();
    event.stopPropagation();
    if (copied !== undefined) return;
    copy(markdown);
    copied = markdown;
    timer = window.setTimeout(dismiss, 1000);
  }
  onDestroy(() => window.clearTimeout(timer));
</script>

<Popover
  bind:this={popup}
  {anchor}
  {skin}
  {close}
  class="chat-selection-copy-popover"
  role={copied === undefined ? 'toolbar' : 'status'}
  label={copied === undefined ? t('chat-selection-copy-actions') : success}
>
  {#each [true, false] as markdown (markdown)}
    <button
      type="button"
      class="chat-selection-copy-button"
      disabled={copied !== undefined}
      data-copied={copied === markdown || undefined}
      style:opacity={copied === undefined || copied === markdown ? 1 : 0.42}
      style:cursor={copied === undefined ? 'pointer' : 'default'}
      onmousedown={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onclick={(event) => select(event, markdown)}
    >
      {copied === markdown ? '✓ ' + success : t(markdown ? 'chat-selection-copy-markdown' : 'chat-selection-copy-plain')}
    </button>
  {/each}
</Popover>

<style>
  :global(.chat-selection-copy-popover) {
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px;
    border: var(--za-border-width, 1px) solid var(--za-control-line, rgba(148, 163, 184, 0.35));
    border-radius: var(--za-small-radius, 9999px);
    backdrop-filter: blur(12px);
  }

  .chat-selection-copy-button {
    appearance: none;
    min-height: 26px;
    padding: 3px 10px;
    border: 0;
    border-radius: var(--za-small-radius, 9999px);
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 12px;
    font-weight: 600;
    line-height: 20px;
    white-space: nowrap;
    transition:
      background-color 140ms ease,
      color 140ms ease,
      opacity 140ms ease;
  }

  .chat-selection-copy-button:hover:not(:disabled) {
    background: var(--za-soft, rgba(148, 163, 184, 0.18));
    color: var(--za-accent-soft-ink, inherit);
  }

  .chat-selection-copy-button:focus-visible {
    outline: 2px solid var(--za-accent, #e11d48);
    outline-offset: 1px;
  }

  .chat-selection-copy-button[data-copied='true'] {
    background: var(--za-accent-soft, rgba(244, 63, 94, 0.14));
    color: var(--za-accent-soft-ink, #be123c);
  }

  .chat-selection-copy-button:disabled {
    cursor: default;
  }
</style>
