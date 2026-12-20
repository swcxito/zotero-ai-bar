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
  <Popover
    bind:this={popup}
    anchor={source.getBoundingClientRect()}
    {skin}
    {close}
    preferBelow={header}
    class="chat-citation-popover"
    role="tooltip"
    style="width:max-content;min-width:min(200px,95vw);max-width:min(360px,95vw);padding:8px 10px;border:1px solid var(--line);font:400 12px/1.45 var(--font, sans-serif);white-space:normal;word-break:break-word;"
  >
    {#if !header && info.title}<div style="font-weight:600;margin-bottom:4px">{info.title}</div>{/if}
    {#if info.journal}<div style="font-style:italic;color:var(--muted);margin-bottom:4px">{info.journal}</div>{/if}
    {#if info.authors}<div style="color:var(--faint)">{info.authors}</div>{/if}
    {#if page}<div style="margin-top:4px;color:var(--muted);font-size:11px">p.{page}</div>{/if}
    {#if line}<div style="margin-top:4px;color:var(--muted);font-size:11px">L.{line}</div>{/if}
  </Popover>
{/if}
