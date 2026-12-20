<script lang="ts">
  import { onMount } from 'svelte';
  import Popover from '../shared/Popover.svelte';
  import type { CitationProps } from './contract';

  const { source, metadata, skin, close }: CitationProps = $props();
  let popup = $state<Popover>();
  let info = $state.raw<ReturnType<typeof metadata>>();
  const header = $derived(source.classList.contains('zaibar-cite-header'));
  const page = $derived(source.dataset.pageRange || source.dataset.page);
  const line = $derived(source.dataset.lineRange || source.dataset.line);

  onMount(() => {
    const timer = window.setTimeout(() => {
      if (!source.isConnected) return close();
      const data = metadata();
      if ((!data.title || header) && !data.journal && !data.authors && !page && !line) return close();
      info = data;
    }, 180);
    const hide = () => {
      if (popup) popup.dismiss();
      else close();
    };
    source.addEventListener('mouseleave', hide);
    source.addEventListener('click', hide);
    const container = source.closest('.message-container');
    container?.addEventListener('scroll', hide, true);
    // Zotero dispatches layout notifications even when the viewport hasn't changed.
    const { innerWidth, innerHeight } = window;
    const resize = () => {
      if (window.innerWidth !== innerWidth || window.innerHeight !== innerHeight) hide();
    };
    window.addEventListener('resize', resize);
    return () => {
      window.clearTimeout(timer);
      source.removeEventListener('mouseleave', hide);
      source.removeEventListener('click', hide);
      container?.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', resize);
    };
  });
</script>

{#if info}
  <Popover bind:this={popup} anchor={source.getBoundingClientRect()} {skin} {close} preferBelow={header} class="chat-citation-popover" role="tooltip">
    {#if !header && info.title}<div class="citation-title">{info.title}</div>{/if}
    {#if info.journal}<div class="citation-journal">{info.journal}</div>{/if}
    {#if info.authors}<div class="citation-authors">{info.authors}</div>{/if}
    {#if page}<div class="citation-meta">p.{page}</div>{/if}
    {#if line}<div class="citation-meta">L.{line}</div>{/if}
  </Popover>
{/if}

<style>
  :global(.chat-citation-popover) {
    width: max-content;
    min-width: min(200px, 95vw);
    max-width: min(360px, 95vw);
    padding: 8px 10px;
    border: var(--za-border-width, 1px) solid var(--za-line, #e2e8f0);
    font: 400 12px/1.45 var(--za-font, sans-serif);
    white-space: normal;
    word-break: break-word;
  }

  .citation-title {
    font-weight: 600;
    margin-bottom: 4px;
  }

  .citation-journal {
    font-style: italic;
    color: var(--za-muted, #475569);
    margin-bottom: 4px;
  }

  .citation-authors {
    color: var(--za-faint, #64748b);
  }

  .citation-meta {
    margin-top: 4px;
    color: var(--za-muted, #475569);
    font-size: 11px;
  }
</style>
