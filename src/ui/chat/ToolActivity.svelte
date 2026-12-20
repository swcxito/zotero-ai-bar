<script lang="ts">
  import { flushSync, onMount } from 'svelte';
  const { target, title }: { target: HTMLElement; title: string } = $props();
  let body: HTMLElement;
  let expanded = $state(true);
  let status = $state('');
  let collapsedByUser = false;
  onMount(() => {
    target.className = 'chat-tool-activity my-2';
    target.toggleAttribute('data-open', true);
  });
  export function content() {
    return body;
  }
  export function setExpanded(value: boolean) {
    target.toggleAttribute('data-open', value);
    flushSync(() => (expanded = value));
  }
  function toggle() {
    collapsedByUser = expanded;
    target.toggleAttribute('data-user-collapsed', collapsedByUser);
    setExpanded(!expanded);
  }
  export function openForProgress() {
    if (!collapsedByUser && !expanded) setExpanded(true);
  }
  export function setStatus(value: string) {
    if (status !== value) flushSync(() => (status = value));
  }
</script>

<button
  type="button"
  data-zaibar-copy-ignore=""
  aria-expanded={expanded}
  onclick={toggle}
  class="chat-tool-activity-toggle cursor-pointer select-none text-left text-xs font-medium text-slate-600 dark:text-zinc-300">{title}</button
>
<span class="chat-tool-activity-status ml-2 text-xs text-slate-500 dark:text-zinc-400" role="status" data-zaibar-copy-ignore="">{status}</span>
<div class="chat-tool-activity-panel" inert={!expanded}><div bind:this={body} class="chat-tool-activity-content"></div></div>
