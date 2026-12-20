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
  style="display:flex;align-items:center;gap:2px;padding:4px;border:1px solid var(--za-control-line);backdrop-filter:blur(12px)"
>
  {#each [true, false] as markdown (markdown)}
    <button
      type="button"
      class="chat-selection-copy-button"
      disabled={copied !== undefined}
      data-copied={copied === markdown || undefined}
      style="min-height:26px;padding:3px 10px;border:0;border-radius:9999px;background:transparent;color:inherit;font:inherit;font-size:12px;font-weight:600;line-height:20px;white-space:nowrap"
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
