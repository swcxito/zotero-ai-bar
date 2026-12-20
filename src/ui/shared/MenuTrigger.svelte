<script module lang="ts">
  // Sidebar shadow roots share a document. Only one of their menus can be open.
  const openMenus = new WeakMap<Document, () => void>();
</script>

<script lang="ts">
  import { flushSync, onMount, type Snippet } from 'svelte';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import type { MenuOptions } from './contract';

  import Dropdown from './Dropdown.svelte';

  let {
    children,
    options,
    watch,
    hover = false,
    enabled = true,
    class: classes,
    ...button
  }: HTMLButtonAttributes & {
    children?: Snippet;
    options: () => MenuOptions | undefined;
    watch?: (anchor: HTMLButtonElement) => () => void;
    hover?: boolean;
    enabled?: boolean;
  } = $props();
  let anchor = $state<HTMLButtonElement>();
  let active = $state.raw<MenuOptions>();
  let dropdown = $state<ReturnType<typeof Dropdown>>();
  let visible = $state(false);
  let menu: HTMLElement | undefined;
  let leaveTimer: number | undefined;
  let fadeTimer: number | undefined;
  let frame: number | undefined;
  function cancelTimers() {
    const view = menu?.ownerDocument.defaultView ?? anchor?.ownerDocument.defaultView;
    view?.clearTimeout(leaveTimer);
    view?.clearTimeout(fadeTimer);
    if (frame !== undefined) view?.cancelAnimationFrame(frame);
    frame = leaveTimer = fadeTimer = undefined;
  }
  function cancelClose() {
    cancelTimers();
    if (menu) visible = true;
  }
  function scheduleClose() {
    const view = anchor?.ownerDocument.defaultView;
    if (!view || !menu || leaveTimer !== undefined || fadeTimer !== undefined) return;
    leaveTimer = view.setTimeout(() => {
      leaveTimer = undefined;
      visible = false;
      fadeTimer = view.setTimeout(close, 150);
    }, 250);
  }
  function inRegion(event: Event) {
    const path = event.composedPath();
    return path.includes(anchor!) || (!!menu && path.includes(menu));
  }
  function move(event: Event) {
    if (inRegion(event)) cancelClose();
    else scheduleClose();
  }
  function outside(event: Event) {
    if (!inRegion(event)) close();
  }
  function keydown(event: KeyboardEvent) {
    if (!menu) return;
    if (event.key === 'Tab') {
      close();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      anchor?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const path = event.composedPath();
    if (!inRegion(event)) return;
    const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (!items.length) return;
    const index = items.findIndex((item) => path.includes(item));
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (index + 1) % items.length
            : index < 0
              ? items.length - 1
              : (index - 1 + items.length) % items.length;
    event.preventDefault();
    items[next].focus();
  }

  export function open() {
    if (!anchor || !enabled || anchor.disabled || anchor.getAttribute('aria-disabled') === 'true') return;
    if (active) {
      cancelClose();
      return;
    }
    const next = options();
    if (!next) return;
    const doc = anchor.ownerDocument;
    openMenus.get(doc)?.();
    openMenus.set(doc, close);
    flushSync(() => (active = next));
    menu = dropdown!.element();
    frame = doc.defaultView?.requestAnimationFrame(() => {
      frame = undefined;
      if (fadeTimer === undefined) visible = true;
    });
  }
  export function close() {
    if (!active) return;
    cancelTimers();
    menu = undefined;
    flushSync(() => {
      active = undefined;
      visible = false;
    });
  }

  // Listen only while expanded. Capture keeps shortcuts and outside clicks working in Shadow DOM.
  $effect(() => {
    if (!active || !anchor) return;
    const doc = anchor.ownerDocument;
    doc.addEventListener('click', outside, true);
    doc.addEventListener('mousemove', move, true);
    doc.addEventListener('keydown', keydown, true);
    return () => {
      if (openMenus.get(doc) === close) openMenus.delete(doc);
      doc.removeEventListener('click', outside, true);
      doc.removeEventListener('mousemove', move, true);
      doc.removeEventListener('keydown', keydown, true);
    };
  });
  onMount(() => {
    const unsubscribe = watch?.(anchor!);
    return () => {
      cancelTimers();
      unsubscribe?.();
    };
  });
</script>

<button
  type="button"
  {...button}
  bind:this={anchor}
  class={[classes, active && 'is-open']}
  aria-haspopup="menu"
  aria-expanded={!!active}
  aria-controls={active?.menuId}
  onmouseenter={() => (hover ? open() : cancelClose())}
  onmouseleave={scheduleClose}
  onclickcapture={(event) => {
    if (hover) return;
    event.stopPropagation();
    if (active) close();
    else open();
  }}
>
  {#if children}{@render children()}{:else}{button['aria-label']}{/if}
</button>
{#if active && anchor}
  <Dropdown {...active} {anchor} {close} {visible} enter={cancelClose} leave={scheduleClose} bind:this={dropdown} />
{/if}
