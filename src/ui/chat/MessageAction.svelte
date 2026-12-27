<script lang="ts">
  import IconButton from '../shared/IconButton.svelte';
  import { onDestroy } from 'svelte';
  import { BUTTON_VARIANTS } from '../shared/buttonVariants';
  import { showRipple } from '../shared/ripple';
  import Icon from '../shared/Icon.svelte';

  let {
    name,
    title,
    label,
    run,
    code = false,
    copiedLabel = 'Copied',
    disabled = false,
  }: {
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
  onDestroy(() => {
    if (timer !== undefined) window.clearTimeout(timer);
  });
</script>

{#if code}
  <IconButton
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
    <span class="inline-flex" aria-hidden="true"><Icon {name} /></span>
    <span class="btn-label">{copied ? copiedLabel : label}</span>
  </button>
{/if}
