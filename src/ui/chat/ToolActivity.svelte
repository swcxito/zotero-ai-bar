<script lang="ts">
  import type { Snippet } from 'svelte';

  const {
    title,
    expanded = true,
    collapsedByUser = false,
    status = '',
    onToggle,
    children,
  }: {
    title: string;
    expanded?: boolean;
    collapsedByUser?: boolean;
    status?: string;
    onToggle?: () => void;
    children?: Snippet;
  } = $props();
  let panelEl = $state<HTMLElement>();

  // Gecko 115 (Zotero 7) resolves `inert` via computed style and drops clicks
  // inside a freshly reopened panel until pending restyles flush.
  $effect(() => {
    if (expanded && panelEl) {
      void panelEl.ownerDocument.defaultView?.getComputedStyle(panelEl).pointerEvents;
    }
  });
</script>

<div class="chat-tool-activity my-2" data-open={expanded ? '' : undefined} data-user-collapsed={collapsedByUser ? '' : undefined}>
  <button
    type="button"
    data-zaibar-copy-ignore=""
    aria-expanded={expanded}
    onclick={() => onToggle?.()}
    class="chat-tool-activity-toggle cursor-pointer select-none text-left text-xs font-medium text-skin-muted">{title}</button
  >
  <span class="chat-tool-activity-status ml-2 text-xs text-skin-faint" role="status" data-zaibar-copy-ignore="">{status}</span>
  <div bind:this={panelEl} class="chat-tool-activity-panel" inert={!expanded}>
    <div class="chat-tool-activity-content">
      {#if children}{@render children()}{/if}
    </div>
  </div>
</div>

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
