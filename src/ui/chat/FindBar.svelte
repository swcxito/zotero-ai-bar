<script lang="ts">
  import type { FindProps } from './contract';
  import Icon from '../shared/Icon.svelte';
  const { t, search, move, close }: FindProps = $props();
  let input: HTMLInputElement;
  let count = $state('');
  let disabled = $state(true);
  export function field() {
    return input;
  }
  export function update(searching: boolean, index: number, total: number) {
    count = !searching ? '' : total ? index + 1 + '/' + total : t('chat-find-empty');
    disabled = !total;
  }
  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape') close();
    else if (event.key === 'Enter' && event.target === input) move(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  }
</script>

<div
  class="chat-find-bar flex h-[34px] shrink-0 select-none items-center gap-0.5 rounded-skin border border-skin-control bg-skin-raised pl-2.5 pr-1 text-[13px] text-skin-base focus-within:border-skin-accent"
  role="search"
  data-zaibar-copy-ignore=""
>
  <span class="mr-1.5 inline-flex shrink-0 text-skin-muted"><Icon name="Search" size={0.875} /></span>
  <input
    bind:this={input}
    type="text"
    placeholder={t('chat-find-placeholder')}
    aria-label={t('chat-find-placeholder')}
    class="min-w-0 flex-1"
    oninput={search}
    onkeydown={keydown}
  />
  <span class="chat-find-count shrink-0 whitespace-nowrap px-1.5 text-xs tabular-nums text-skin-muted" role="status">{count}</span>
  {#each ['previous', 'next', 'close'] as name}
    {@const label = t(name === 'previous' ? 'chat-find-previous' : name === 'next' ? 'chat-find-next' : 'chat-find-close')}
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled && name !== 'close'}
      onkeydown={keydown}
      class={[
        'chat-find-button inline-flex h-6 w-6 shrink-0 items-center justify-center text-skin-muted enabled:hover:bg-skin-soft enabled:hover:text-skin-accent-soft-ink disabled:opacity-35',
        'chat-find-' + name,
        name === 'previous' && 'rotate-180',
      ]}
      onclick={() => (name === 'close' ? close() : move(name === 'previous' ? -1 : 1))}
    >
      <Icon name={name === 'close' ? 'CloseCircle' : 'Chevron'} />
    </button>
  {/each}
</div>

<style>
  input {
    padding: 0 !important;
    border: 0 !important;
    outline: none !important;
    background: transparent !important;
    box-shadow: none !important;
    font-size: inherit;
  }
</style>
