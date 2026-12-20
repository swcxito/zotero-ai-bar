<script lang="ts">
  import { onMount } from 'svelte';
  import type { CaptureProps } from './contract';

  const { viewer, hint, skin, cancel, capture }: CaptureProps = $props();
  let start = $state<{ x: number; y: number }>();
  let end = $state({ x: 0, y: 0 });
  const rect = $derived(
    start && {
      left: Math.min(start.x, end.x),
      top: Math.min(start.y, end.y),
      right: Math.max(start.x, end.x),
      bottom: Math.max(start.y, end.y),
    }
  );
  function consume(event: Event) {
    event.preventDefault();
    event.stopPropagation();
  }
  function down(event: MouseEvent) {
    if (event.button !== 0) return;
    consume(event);
    start = end = { x: event.clientX, y: event.clientY };
  }
  function move(event: MouseEvent) {
    if (!start) return;
    consume(event);
    end = { x: event.clientX, y: event.clientY };
  }
  function up(event: MouseEvent) {
    if (!start || event.button !== 0) return;
    move(event);
    const selection = rect;
    start = undefined;
    if (!selection || selection.right - selection.left < 10 || selection.bottom - selection.top < 10) cancel();
    else capture(selection);
  }
  function key(event: KeyboardEvent) {
    if (event.key !== 'Escape') return;
    consume(event);
    cancel();
  }
  function wheel(event: WheelEvent) {
    if (start) return;
    const parent = viewer.parentElement;
    const scroller = parent && parent.scrollHeight > parent.clientHeight ? parent : viewer.ownerDocument.body;
    if (scroller.scrollHeight <= scroller.clientHeight) return;
    scroller.scrollTop += event.deltaY * 20;
    scroller.scrollLeft += event.deltaX * 20;
    consume(event);
  }

  onMount(() => {
    // The nested PDF document owns the events, even in a reader sandbox.
    const doc = viewer.ownerDocument;
    doc.addEventListener('mousedown', down, true);
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('mouseup', up, true);
    doc.addEventListener('keydown', key, true);
    doc.addEventListener('wheel', wheel, { capture: true, passive: false });
    doc.defaultView?.addEventListener('pagehide', cancel);
    return () => {
      doc.removeEventListener('mousedown', down, true);
      doc.removeEventListener('mousemove', move, true);
      doc.removeEventListener('mouseup', up, true);
      doc.removeEventListener('keydown', key, true);
      doc.removeEventListener('wheel', wheel, true);
      doc.defaultView?.removeEventListener('pagehide', cancel);
    };
  });
</script>

<div class="capture-overlay"></div>
<div class="capture-tooltip" role="status" use:skin>
  {hint}
</div>
{#if rect}
  <div
    class="capture-selection"
    use:skin
    style:left={rect.left + 'px'}
    style:top={rect.top + 'px'}
    style:width={rect.right - rect.left + 'px'}
    style:height={rect.bottom - rect.top + 'px'}
  ></div>
{/if}

<style>
  .capture-overlay {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.3);
    cursor: crosshair;
    z-index: 999999;
    user-select: none;
  }

  .capture-tooltip {
    position: fixed;
    top: 20px;
    left: 50%;
    transform: translateX(-50%);
    background: var(--za-surface, rgba(24, 24, 27, 0.92));
    color: var(--za-text, #ffffff);
    border: var(--za-border-width, 1px) solid var(--za-control-line, rgba(255, 255, 255, 0.16));
    border-radius: var(--za-small-radius, 8px);
    box-shadow: var(--za-shadow, 0 8px 24px rgba(0, 0, 0, 0.28));
    font-family: var(--za-font, sans-serif);
    font-size: 13px;
    padding: 8px 16px;
    pointer-events: none;
    z-index: 1000000;
  }

  .capture-selection {
    position: fixed;
    border: 2px solid var(--za-accent, #e11d48);
    box-sizing: border-box;
    background: color-mix(in srgb, var(--za-accent, #e11d48) 12%, transparent);
    pointer-events: none;
    z-index: 1000001;
  }
</style>
