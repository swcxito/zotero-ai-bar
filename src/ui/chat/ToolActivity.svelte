<script lang="ts">
  import { flushSync, onMount, type Snippet } from 'svelte';
  import { syncInert } from '../shared/syncInert';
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
    class="chat-tool-activity-toggle cursor-pointer select-none text-left text-xs font-medium text-skin-muted">{title}</button
  >
  <span class="chat-tool-activity-status ml-2 text-xs text-skin-faint" role="status" data-zaibar-copy-ignore="">{status}</span>
  <div class="chat-tool-activity-panel" use:syncInert={!expanded}>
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

<style>
  .chat-tool-activity-toggle::before {
    content: '';
    display: inline-block;
    margin-inline-end: 0.4rem;
    border-block: 0.22rem solid transparent;
    border-inline-start: 0.32rem solid currentColor;
    transition: transform 180ms ease;
  }

  .chat-tool-activity-panel {
    display: grid;
    grid-template-rows: 0fr;
    visibility: hidden;
    transition:
      grid-template-rows 180ms ease,
      visibility 0s 180ms;
  }

  .chat-tool-activity-content {
    min-height: 0;
    overflow: hidden;
  }

  .chat-tool-activity-status:empty,
  :global(.chat-tool-activity[data-open]) .chat-tool-activity-status,
  :global(.chat-tool-activity[data-user-collapsed] ~ .chat-tool-pending-text) {
    display: none;
  }

  :global(.chat-tool-activity[data-open]) .chat-tool-activity-toggle::before {
    transform: rotate(90deg);
  }

  :global(.chat-tool-activity[data-open]) .chat-tool-activity-panel {
    grid-template-rows: 1fr;
    visibility: visible;
    transition-delay: 0s;
  }

  @media (prefers-reduced-motion: reduce) {
    .chat-tool-activity-toggle::before,
    .chat-tool-activity-panel {
      transition: none;
    }
  }
</style>
