<script lang="ts">
  import EmptyState from './EmptyState.svelte';
  import TurnNavigator from './TurnNavigator.svelte';
  import type { SessionPageProps } from './contract';
  const { sidebar, t, turnLabel, translationLabel, empty }: SessionPageProps = $props();
  let shell = $state<HTMLElement>();
  let messageContainer = $state<HTMLElement>();
  let emptyView = $state<EmptyState>();
  export function elements() {
    return { shell: shell!, messageContainer: messageContainer! };
  }
  export function refreshEmpty() {
    emptyView?.refresh();
  }
</script>

<div bind:this={shell} class="chat-turn-navigator-shell">
  <div
    bind:this={messageContainer}
    class={['message-container flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto pb-7', sidebar ? 'overflow-x-auto' : 'overflow-x-hidden px-1']}
    style="user-select:text;outline:none"
  ></div>
  {#if shell && messageContainer}
    <TurnNavigator {shell} {messageContainer} {t} {turnLabel} {translationLabel} />
    {#if empty}
      <EmptyState bind:this={emptyView} {t} container={messageContainer} {...empty} />
    {/if}
  {/if}
</div>
