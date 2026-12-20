<script lang="ts">
  import { flushSync, onMount, type Snippet } from 'svelte';
  const {
    target,
    title,
    expanded: controlledExpanded,
    collapsedByUser: controlledCollapsed,
    status: controlledStatus,
    onToggle,
    children,
  }: {
    target?: HTMLElement;
    title: string;
    expanded?: boolean;
    collapsedByUser?: boolean;
    status?: string;
    onToggle?: () => void;
    children?: Snippet;
  } = $props();
  let body: HTMLElement;
  let localExpanded = $state(true);
  let localStatus = $state('');
  let localCollapsedByUser = false;
  const expanded = $derived(target ? localExpanded : (controlledExpanded ?? true));
  const status = $derived(target ? localStatus : (controlledStatus ?? ''));

  onMount(() => {
    if (!target) return;
    target.className = 'chat-tool-activity my-2';
    target.toggleAttribute('data-open', true);
  });
  export function content() {
    return body;
  }
  export function setExpanded(value: boolean) {
    target?.toggleAttribute('data-open', value);
    flushSync(() => (localExpanded = value));
  }
  function toggle() {
    if (onToggle) {
      onToggle();
      return;
    }
    localCollapsedByUser = localExpanded;
    target?.toggleAttribute('data-user-collapsed', localCollapsedByUser);
    setExpanded(!localExpanded);
  }
  export function openForProgress() {
    if (!localCollapsedByUser && !localExpanded) setExpanded(true);
  }
  export function setStatus(value: string) {
    if (localStatus !== value) flushSync(() => (localStatus = value));
  }
</script>

{#snippet inner()}
  <button
    type="button"
    data-zaibar-copy-ignore=""
    aria-expanded={expanded}
    onclick={toggle}
    class="chat-tool-activity-toggle cursor-pointer select-none text-left text-xs font-medium text-slate-600 dark:text-zinc-300">{title}</button
  >
  <span class="chat-tool-activity-status ml-2 text-xs text-slate-500 dark:text-zinc-400" role="status" data-zaibar-copy-ignore="">{status}</span>
  <div class="chat-tool-activity-panel" inert={!expanded}>
    <div bind:this={body} class="chat-tool-activity-content">
      {#if children}{@render children()}{/if}
    </div>
  </div>
{/snippet}

{#if target}
  {@render inner()}
{:else}
  <div class="chat-tool-activity my-2" data-open={expanded ? '' : undefined} data-user-collapsed={controlledCollapsed ? '' : undefined}>
    {@render inner()}
  </div>
{/if}
