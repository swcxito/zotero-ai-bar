<script lang="ts">
  import TurnNavigator from './TurnNavigator.svelte';
  import type { SessionPageProps } from './contract';
  const { sidebar, t, turnLabel, translationLabel }: SessionPageProps = $props();
  let shell = $state<HTMLElement>();
  let messageContainer = $state<HTMLElement>();
  export function elements() {
    return { shell: shell!, messageContainer: messageContainer! };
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
  {/if}
</div>
