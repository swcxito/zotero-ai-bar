<script lang="ts">
  import { flushSync, onMount, untrack } from 'svelte';
  import type { Readable } from 'svelte/store';
  import type { ImageViewerData } from './contract';
  import { createImageNavigation } from '../../utils/imageNavigation';
  const { data }: { data: Readable<ImageViewerData> } = $props();
  const { images, startIndex, overlay, close, t } = untrack(() => $data);
  let current = $state({ index: 0, counter: '', hasPrevious: false, hasNext: false });
  let info = $state('');
  const navigation = createImageNavigation(
    images.length,
    startIndex,
    (index, state) => {
      current = { index, ...state };
    },
    close
  );
  onMount(() => {
    const previous = overlay?.ownerDocument.activeElement;
    if (overlay) {
      overlay.style.cssText =
        'position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.72);cursor:pointer;user-select:none;';
      overlay.tabIndex = -1;
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-label', t('chat-image-preview'));
      overlay.focus();
    }
    const target = overlay ?? document;
    const key = (e: Event) => flushSync(() => navigation.key((e as KeyboardEvent).key));
    const background = (e: MouseEvent) => {
      if (e.target === overlay) close();
    };
    target.addEventListener('keydown', key);
    overlay?.addEventListener('click', background);
    return () => {
      target.removeEventListener('keydown', key);
      overlay?.removeEventListener('click', background);
      if (previous?.isConnected && overlay?.ownerDocument.activeElement === overlay) (previous as HTMLElement).focus?.();
    };
  });
  async function copy() {
    try {
      const blob = await (await fetch(images[current.index])).blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    } catch {
      info = t('chat-image-copy-error');
    }
  }
</script>

{#snippet arrow(previous: boolean)}
  <button
    type="button"
    aria-label={t(previous ? 'chat-image-previous' : 'chat-image-next')}
    id={overlay ? undefined : previous ? 'prev-btn' : 'next-btn'}
    class={[overlay ? 'zaibar-image-viewer-button' : 'nav-btn', !overlay && (previous ? 'nav-prev' : 'nav-next')]}
    style={overlay
      ? 'position:absolute;top:50%;transform:translateY(-50%);width:44px;height:44px;align-items:center;justify-content:center;cursor:pointer;z-index:1;transition:background 0.2s;' +
        (previous ? 'left' : 'right') +
        ':12px;'
      : ''}
    style:display={(previous ? current.hasPrevious : current.hasNext) ? 'flex' : 'none'}
    onclick={previous ? navigation.previous : navigation.next}
  >
    <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
      ><path d={previous ? 'm15 18-6-6 6-6' : 'm9 18 6-6-6-6'} /></svg
    >
  </button>
{/snippet}
{#if overlay}
  <img
    src={images[current.index]}
    alt={t('chat-image-preview')}
    style="max-width:85vw;max-height:90vh;object-fit:contain;box-shadow:0 25px 50px -12px rgba(0,0,0,.5);cursor:default;"
  />
  {#if images.length > 1}
    {@render arrow(true)}
    {@render arrow(false)}
    <div style="position:absolute;top:16px;left:50%;transform:translateX(-50%);color:white;font-size:13px;pointer-events:none;">
      {current.counter}
    </div>
  {/if}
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
      src={images[current.index]}
      alt={t('chat-image-preview')}
      onload={(e) => {
        const img = e.currentTarget as HTMLImageElement;
        info = img.naturalWidth + ' × ' + img.naturalHeight + ' px';
      }}
    />
    {@render arrow(false)}
  </div>
{/if}

<style>
  #toolbar {
    background: #111827;
    border-bottom: 1px solid #374151;
    padding: 8px 16px;
    display: flex;
    align-items: center;
    gap: 8px;
  }

  #toolbar button {
    padding: 6px 14px;
    border: 1px solid #4b5563;
    border-radius: 6px;
    font-size: 13px;
    cursor: pointer;
    transition: all 0.2s;
    background: #1f2937;
    color: #d1d5db;
  }

  #toolbar button:hover {
    background: #374151;
    color: #f9fafb;
  }

  #close-btn {
    margin-left: auto;
  }

  #counter {
    color: #9ca3af;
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
    box-shadow: 0 4px 16px rgba(0, 0, 0, 0.4);
    border-radius: 4px;
  }

  .nav-btn {
    position: absolute;
    top: 50%;
    transform: translateY(-50%);
    width: 44px;
    height: 44px;
    border: none;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.12);
    color: white;
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 10;
    transition: background 0.2s;
  }

  .nav-btn:hover {
    background: rgba(255, 255, 255, 0.25);
  }

  .nav-btn svg {
    width: 22px;
    height: 22px;
    stroke: white;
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
    color: #9ca3af;
    font-size: 12px;
    margin-left: 8px;
  }
</style>
