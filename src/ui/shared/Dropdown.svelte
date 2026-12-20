<script lang="ts">
  import { onMount } from 'svelte';
  import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
  import type { DropdownData } from './contract';
  const {
    visible,
    enter,
    leave,
    groups,
    menuId,
    anchor,
    dropUp,
    align,
    presentation,
    emptyText,
    footer,
    icon,
    close,
  }: DropdownData & { visible: boolean; enter: () => void; leave: () => void } = $props();
  let dropdown: HTMLElement;
  export function element() {
    return dropdown;
  }
  function draw(target: HTMLElement, markup: string) {
    icon?.(target, markup, false);
  }
  function drawModel(target: HTMLElement, markup: string) {
    icon?.(target, markup, true);
  }
  onMount(() => {
    const doc = anchor.ownerDocument;
    const container = dropdown.offsetParent ?? dropdown.parentElement!;
    const containerRect = container.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    // Set the initial vertical offset synchronously. Floating UI then handles viewport collisions.
    dropdown.style.bottom = dropUp ? containerRect.bottom - anchorRect.top + 2 + 'px' : 'auto';
    dropdown.style.top = dropUp ? 'auto' : anchorRect.bottom - containerRect.top + 2 + 'px';
    const horizontal = align ?? (dropUp ? 'right' : 'left');
    dropdown.style.left =
      horizontal === 'right' ? 'auto' : `${anchorRect.left - containerRect.left + (horizontal === 'center' ? anchorRect.width / 2 : 0)}px`;
    dropdown.style.right = horizontal === 'right' ? `${containerRect.right - anchorRect.right}px` : 'auto';
    if (horizontal === 'center') dropdown.style.translate = '-50% 0';
    let disposed = false;
    let sequence = 0;
    const computed = doc.defaultView!.getComputedStyle(dropdown);
    const maxHeight = Number.parseFloat(computed?.maxHeight || '') || 300;
    const maxWidth = Number.parseFloat(computed?.maxWidth || '') || Infinity;
    const placement = `${dropUp ? 'top' : 'bottom'}${horizontal === 'center' ? '' : horizontal === 'right' ? '-end' : '-start'}` as const;
    const updatePosition = async () => {
      const current = ++sequence;
      const rootBoundary = { x: 0, y: 0, width: doc.defaultView!.innerWidth, height: doc.defaultView!.innerHeight };
      const position = await computePosition(anchor, dropdown, {
        placement,
        middleware: [
          offset(2),
          flip({ rootBoundary, boundary: [] }),
          shift({ padding: 8, rootBoundary, boundary: [] }),
          size({
            padding: 8,
            rootBoundary,
            boundary: [],
            apply({ availableHeight, availableWidth }) {
              if (disposed) return;
              dropdown.style.maxHeight = `${Math.max(0, Math.min(maxHeight, availableHeight))}px`;
              dropdown.style.maxWidth = `${Math.max(0, Math.min(maxWidth, availableWidth))}px`;
              dropdown.style.overflowY = 'auto';
            },
          }),
        ],
      });
      if (disposed || current !== sequence || !dropdown.isConnected) return;
      // Floating UI has already applied alignment, including centering.
      dropdown.style.translate = 'none';
      dropdown.style.bottom = dropdown.style.right = 'auto';
      dropdown.style.left = `${position.x}px`;
      dropdown.style.top = `${position.y}px`;
    };
    const update = () => {
      if (!anchor.isConnected || !dropdown.isConnected) {
        queueMicrotask(() => {
          if (!disposed) close();
        });
        return;
      }
      void updatePosition().catch((error) => console.warn('[dropdown] positioning failed:', error));
    };
    // XUL windows have no HTML body. Floating UI's ancestor discovery assumes one;
    // use the document's scroll capture and window resize events on native hosts.
    const nativeDocument = !doc.body;
    const cleanup = autoUpdate(anchor, dropdown, update, {
      ancestorScroll: !nativeDocument,
      ancestorResize: !nativeDocument,
      layoutShift: !nativeDocument,
      animationFrame: nativeDocument,
    });
    if (nativeDocument) {
      doc.addEventListener('scroll', update, true);
      doc.defaultView!.addEventListener('resize', update);
    }
    return () => {
      disposed = true;
      cleanup();
      if (nativeDocument) {
        doc.removeEventListener('scroll', update, true);
        doc.defaultView!.removeEventListener('resize', update);
      }
    };
  });
</script>

<!-- Keep the menu out of normal flow before measuring a bottom-aligned composer. -->
<div
  role="menu"
  tabindex="-1"
  bind:this={dropdown}
  id={menuId}
  class={presentation?.menu ?? 'model-dropdown-menu'}
  onmouseenter={enter}
  onmouseleave={leave}
  style="position:absolute;z-index:10001;transition:opacity 150ms ease-out,transform 150ms ease-out;transform-origin:bottom"
  style:opacity={visible ? 1 : 0}
  style:transform={visible ? 'scale(1)' : 'scale(0.95)'}
  style:min-width={presentation?.minWidth}
>
  {#each groups.filter((group) => group.items.length) as group}
    {#if group.title}<div class={presentation?.title ?? 'model-dropdown-group-title'}>{group.title}</div>{/if}
    <div class={presentation?.list ?? 'model-dropdown-group-list'}>
      {#each group.items as item}
        <button
          type="button"
          role={item.selected === undefined ? 'menuitem' : 'menuitemradio'}
          aria-checked={item.selected}
          aria-label={item.label}
          tabindex="-1"
          disabled={item.disabled}
          data-zaibar-copy-ignore="true"
          class={[presentation?.item ?? 'model-dropdown-item', item.selected && (presentation ? 'is-selected' : 'selected')]}
          style:user-select="none"
          style:opacity={item.disabled ? '0.45' : undefined}
          onmouseenter={(e) => {
            if (!item.disabled) e.currentTarget.classList.add('is-hover');
          }}
          onmouseleave={(e) => e.currentTarget.classList.remove('is-hover')}
          onclick={(e) => {
            e.stopPropagation();
            if (!item.disabled) {
              item.onClick?.();
              close();
            }
          }}
        >
          {#if item.modelIcon}<span class="model-dropdown-icon-holder" aria-hidden="true" use:drawModel={item.modelIcon}></span>
          {:else if item.iconMarkup}<span class="dropdown-item-icon-text" aria-hidden="true" use:draw={item.iconMarkup}></span>
          {:else if item.iconText}<span class="dropdown-item-icon-text" aria-hidden="true">{item.iconText}</span>{/if}<span>{item.label}</span>
        </button>
      {/each}
    </div>
  {:else}
    <div class="model-dropdown-empty">{emptyText || 'No options available'}</div>
  {/each}
  {#if footer}
    <div class="model-dropdown-add-footer">
      <button
        type="button"
        role="menuitem"
        tabindex="-1"
        class="model-dropdown-item model-dropdown-add-button"
        onclick={(e) => {
          e.stopPropagation();
          close();
          footer?.action();
        }}
      >
        <span class="dropdown-item-icon-text" aria-hidden="true">+</span><span>{footer.label}</span></button
      >
    </div>
  {/if}
</div>
