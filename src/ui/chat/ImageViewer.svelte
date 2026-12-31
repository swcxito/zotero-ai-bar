<script lang="ts">
  import { flushSync, onMount, untrack } from 'svelte';
  import type { ImageViewerData } from './contract';
  import { createImageNavigation } from '../../utils/imageNavigation';

  const { images, startIndex, overlay = false, skin, close, t }: ImageViewerData = $props();
  const initialImages = untrack(() => images);
  const initialStart = untrack(() => startIndex);
  let overlayEl = $state<HTMLElement>();
  let current = $state({ index: 0, counter: '', hasPrevious: false, hasNext: false });
  let info = $state('');
  const image = $derived(images[current.index]);
  const navigation = createImageNavigation(
    initialImages.length,
    initialStart,
    (index, state) => {
      current = { index, ...state };
    },
    () => close()
  );

  export function element() {
    return overlayEl;
  }

  function applySkin(node: HTMLElement) {
    skin?.(node);
  }

  onMount(() => {
    const layer = overlayEl;
    const previous = layer?.ownerDocument.activeElement;
    const win = layer?.ownerDocument.defaultView as (Window & { browsingContext?: { topChromeWindow?: Window } }) | null;
    // The reader handles Escape in window capture. Consume preview keys
    // before they reach it, without intercepting keys from other panes.
    const chrome = win?.browsingContext?.topChromeWindow;
    const target = layer ?? document;
    const key = (e: Event) => {
      const name = (e as KeyboardEvent).key;
      if (name !== 'Escape' && name !== 'ArrowLeft' && name !== 'ArrowRight') return;
      if (layer && (!(e.target as Node)?.nodeType || !layer.contains(e.target as Node))) return;
      e.preventDefault();
      e.stopPropagation();
      flushSync(() => navigation.key(name));
    };
    const contain = (event: Event) => event.stopPropagation();
    layer?.addEventListener('focusin', contain);
    layer?.addEventListener('pointerdown', contain);
    chrome?.addEventListener('keydown', key, true);
    target.addEventListener('keydown', key);
    layer?.focus();
    return () => {
      layer?.removeEventListener('focusin', contain);
      layer?.removeEventListener('pointerdown', contain);
      chrome?.removeEventListener('keydown', key, true);
      target.removeEventListener('keydown', key);
      if (previous?.isConnected && layer?.contains(layer.ownerDocument.activeElement)) (previous as HTMLElement).focus?.();
    };
  });
  async function copy() {
    try {
      const blob = await (await fetch(image.src)).blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    } catch {
      info = t('chat-image-copy-error');
    }
  }
</script>

{#snippet caption()}
  {#if image.caption}
    {#key current.index}
      <div class="viewer-caption">{image.caption}</div>
    {/key}
  {/if}
{/snippet}

{#snippet arrow(previous: boolean)}
  <button
    type="button"
    aria-label={t(previous ? 'chat-image-previous' : 'chat-image-next')}
    id={overlay ? undefined : previous ? 'prev-btn' : 'next-btn'}
    class={[overlay ? 'zaibar-image-viewer-button' : 'nav-btn', previous ? 'nav-prev' : 'nav-next']}
    style:display={(previous ? current.hasPrevious : current.hasNext) ? 'flex' : 'none'}
    onclick={previous ? navigation.previous : navigation.next}
  >
    <svg viewBox="0 0 24 24"><path d={previous ? 'm15 18-6-6 6-6' : 'm9 18 6-6-6-6'} /></svg>
  </button>
{/snippet}
{#if overlay}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_click_events_have_key_events -->
  <div
    bind:this={overlayEl}
    use:applySkin
    class="zaibar-image-overlay"
    tabindex="-1"
    role="dialog"
    aria-label={t('chat-image-preview')}
    onclick={(e) => {
      e.stopPropagation();
      if (e.target === overlayEl) close();
    }}
  >
    <img src={image.src} alt={t('chat-image-preview')} class="overlay-image" />
    {@render caption()}
    {#if images.length > 1}
      {@render arrow(true)}
      {@render arrow(false)}
      <div class="overlay-counter">
        {current.counter}
      </div>
    {/if}
  </div>
{:else}
  <div id="toolbar">
    <button type="button" id="copy-btn" onclick={copy}>{t('chat-image-copy')}</button>
    <span id="counter">{images.length > 1 ? current.counter : ''}</span>
    <span id="info">{info}</span>
    <button type="button" id="close-btn" onclick={close}>{t('chat-image-close')}</button>
  </div>
  <div id="image-container">
    {@render arrow(true)}
    <img
      id="captured-image"
      tabindex="-1"
      src={image.src}
      alt={t('chat-image-preview')}
      onload={(e) => {
        const img = e.currentTarget as HTMLImageElement;
        info = img.naturalWidth + ' × ' + img.naturalHeight + ' px';
      }}
    />
    {@render caption()}
    {@render arrow(false)}
  </div>
{/if}

<style>
  .zaibar-image-overlay,
  #image-container {
    flex-direction: column;
    min-height: 0;
  }
  .viewer-caption {
    color: white;
    background: rgba(17, 24, 39, 0.74);
    font: 14px/1.55 var(--za-font, sans-serif);
    margin-top: 8px;
    box-sizing: border-box;
    padding: 8px 14px;
    border-radius: var(--za-small-radius, 6px);
    max-width: min(85vw, 52rem);
    max-height: 22vh;
    flex-shrink: 0;
    overflow-y: auto;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    cursor: text;
    user-select: text;
  }
  #captured-image,
  .overlay-image {
    min-height: 0;
    object-fit: contain;
  }
  .zaibar-image-overlay {
    position: fixed;
    inset: 0;
    z-index: 2147483647;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.72);
    cursor: pointer;
    user-select: none;
  }

  #toolbar {
    background: var(--za-surface, #111827);
    color: var(--za-text, #f9fafb);
    border-bottom: var(--za-border-width, 1px) solid var(--za-line, #374151);
    padding: 8px 16px;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  #toolbar button {
    padding: 6px 14px;
    border: 1px solid var(--za-control-line, #4b5563);
    border-radius: var(--za-small-radius, 6px);
    font-size: 13px;
    cursor: pointer;
    transition:
      background-color 0.2s,
      color 0.2s,
      border-color 0.2s;
    background: var(--za-raised, #1f2937);
    color: var(--za-text, #d1d5db);
  }

  #toolbar button:hover {
    background: var(--za-soft, #374151);
    color: var(--za-accent-soft-ink, #f9fafb);
    border-color: var(--za-accent, #e11d48);
  }

  #close-btn {
    margin-left: auto;
  }

  #counter {
    color: var(--za-muted, #9ca3af);
    font-size: 13px;
    margin: 0 12px;
  }

  #image-container {
    flex: 1;
    overflow: auto;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 20px;
    position: relative;
  }

  #captured-image {
    max-width: 100%;
    max-height: 100%;
    box-shadow: var(--za-shadow, 0 4px 16px rgba(0, 0, 0, 0.4));
    border-radius: var(--za-small-radius, 4px);
  }

  .overlay-image {
    max-width: 85vw;
    max-height: 90vh;
    box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.5);
    border-radius: var(--za-small-radius, 6px);
    cursor: default;
  }

  .overlay-counter {
    position: absolute;
    top: 16px;
    left: 50%;
    transform: translateX(-50%);
    padding: 4px 12px;
    border: 1px solid var(--za-control-line, rgba(255, 255, 255, 0.2));
    border-radius: var(--za-small-radius, 9999px);
    background: var(--za-surface, rgba(17, 24, 39, 0.85));
    color: var(--za-text, #ffffff);
    font-family: var(--za-font, sans-serif);
    font-size: 13px;
    pointer-events: none;
  }

  .nav-btn,
  .zaibar-image-viewer-button {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 44px;
    height: 44px;
    border: 1px solid var(--za-control-line, rgba(255, 255, 255, 0.2));
    border-radius: var(--za-small-radius, 9999px);
    background: var(--za-surface, rgba(24, 24, 27, 0.85));
    color: var(--za-text, #ffffff);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 10;
    transition:
      background-color 0.2s,
      color 0.2s,
      border-color 0.2s;
  }

  .nav-btn:hover,
  .zaibar-image-viewer-button:hover {
    background: var(--za-soft, rgba(39, 39, 42, 0.95));
    color: var(--za-accent-soft-ink, #ffffff);
    border-color: var(--za-accent, #e11d48);
  }

  .nav-btn svg,
  .zaibar-image-viewer-button svg {
    width: 22px;
    height: 22px;
    stroke: currentColor;
    stroke-width: 2;
    fill: none;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .nav-prev {
    left: 16px;
  }

  .nav-next {
    right: 16px;
  }

  #info {
    color: var(--za-muted, #9ca3af);
    font-size: 12px;
    margin-left: 8px;
  }
</style>
