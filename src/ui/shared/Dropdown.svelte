<script lang="ts">
  import { onMount } from 'svelte';
  import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
  import type { DropdownData } from './contract';
  import Icon from './Icon.svelte';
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
    close,
  }: DropdownData & { visible: boolean; enter: () => void; leave: () => void } = $props();
  let dropdown: HTMLElement;
  export function element() {
    return dropdown;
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
  class={['dropdown-root', presentation?.menu ?? 'model-dropdown-menu']}
  onmouseenter={enter}
  onmouseleave={leave}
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
          title={item.title}
          tabindex="-1"
          disabled={item.disabled}
          data-zaibar-copy-ignore="true"
          class={[presentation?.item ?? 'model-dropdown-item', item.selected && (presentation ? 'is-selected' : 'selected')]}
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
          {#if item.modelIcon}<span class="model-dropdown-icon-holder" aria-hidden="true"
              ><Icon model={item.modelIcon} size={1.2} class="model-dropdown-icon" /></span
            >
          {:else if item.iconMarkup}<span class="dropdown-item-icon-text" aria-hidden="true"><Icon markup={item.iconMarkup} /></span>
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
          const action = footer?.action;
          close();
          action?.();
        }}
      >
        <span class="dropdown-item-icon-text" aria-hidden="true">+</span><span>{footer.label}</span></button
      >
    </div>
  {/if}
</div>

<style>
  .dropdown-root {
    position: absolute;
    z-index: 10001;
    transition:
      opacity 150ms ease-out,
      transform 150ms ease-out;
    transform-origin: bottom;
  }

  .dropdown-root button[role='menuitem'],
  .dropdown-root button[role='menuitemradio'] {
    user-select: none;
  }

  :global(.model-dropdown-menu) {
    position: absolute;
    z-index: 10001;
    border-radius: var(--za-small-radius, 10px);
    overflow-y: auto;
    max-height: 300px;
    background-color: var(--za-surface, #ffffff);
    color: var(--za-text, #1f2937);
    border: var(--za-border-width, 1px) solid var(--za-control-line, #e5e7eb);
    box-shadow: var(--za-shadow, 0 4px 12px rgba(0, 0, 0, 0.12));
    min-width: 200px;
    max-width: 300px;
    font-family: var(--za-font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);
  }

  :global(.model-dropdown-group-title) {
    padding: 3px 12px;
    font-size: 11px;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--za-muted, #4b5563);
    background-color: var(--za-raised, #f9fafb);
    border-top: 1px solid var(--za-line, #e5e7eb);
    border-bottom: 1px solid var(--za-line, #e5e7eb);
  }

  :global(.model-dropdown-group-title:first-child) {
    padding-top: 4px;
    border-top: none;
  }

  :global(.model-dropdown-group-list) {
    display: flex;
    flex-direction: column;
    padding-bottom: 4px;
  }

  :global(.model-dropdown-item) {
    border: 0;
    background: transparent;
    color: var(--za-text, #1f2937);
    width: 100%;
    text-align: left;
    font-family: inherit;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 12px;
    cursor: pointer;
    font-size: 13px;
    user-select: none;
    transition:
      background-color 0.15s,
      color 0.15s;
  }

  :global(.model-dropdown-item:hover) {
    background-color: var(--za-soft, #f3f4f6);
    color: var(--za-accent-soft-ink, #e11d48);
  }

  :global(.model-dropdown-item.selected) {
    font-weight: 500;
    background-color: var(--za-accent-soft, rgba(244, 63, 94, 0.1));
    color: var(--za-accent-soft-ink, inherit);
  }

  :global(.model-dropdown-item.selected:hover) {
    color: var(--za-accent-soft-ink, #e11d48);
  }

  :global(.model-dropdown-item.selected::after) {
    content: '';
    display: block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    margin-left: auto;
    background-color: var(--za-accent, #e11d48);
  }

  .model-dropdown-icon-holder {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  :global(.model-dropdown-icon) {
    width: 18px;
    height: 18px;
    object-fit: contain;
    flex-shrink: 0;
  }

  .model-dropdown-empty {
    padding: 12px;
    text-align: center;
    font-size: 13px;
    color: var(--za-muted, #6b7280);
  }

  .model-dropdown-add-footer {
    flex-shrink: 0;
    border-top: 1px solid var(--za-line, #e5e7eb);
  }

  .model-dropdown-add-button {
    justify-content: center;
  }

  .model-dropdown-add-button .dropdown-item-icon-text {
    font-size: 18px;
    font-weight: 700;
  }

  .dropdown-item-icon-text {
    width: 18px;
    height: 18px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-size: 14px;
    flex-shrink: 0;
  }

  @media (prefers-color-scheme: dark) {
    :global(.model-dropdown-menu) {
      background-color: var(--za-surface, rgba(45, 45, 48, 0.98));
      border-color: var(--za-control-line, rgba(255, 255, 255, 0.08));
      color: var(--za-text, #f3f4f6);
      box-shadow: var(--za-shadow, 0 4px 12px rgba(0, 0, 0, 0.5));
    }
    :global(.model-dropdown-group-title) {
      color: var(--za-muted, #cbd5e1);
      background-color: var(--za-raised, rgba(0, 0, 0, 0.2));
      border-top-color: var(--za-line, rgba(255, 255, 255, 0.08));
      border-bottom-color: var(--za-line, rgba(255, 255, 255, 0.08));
    }
    :global(.model-dropdown-item) {
      color: var(--za-text, #f3f4f6);
    }
    :global(.model-dropdown-item:hover) {
      background-color: var(--za-soft, #374151);
      color: var(--za-accent-soft-ink, #f87171);
    }
    :global(.model-dropdown-item.selected) {
      background-color: var(--za-accent-soft, rgba(244, 63, 94, 0.15));
      color: var(--za-accent-soft-ink, inherit);
    }
    :global(.model-dropdown-item.selected:hover) {
      color: var(--za-accent-soft-ink, #f87171);
    }
    :global(.model-dropdown-item.selected::after) {
      background-color: var(--za-accent, #f87171);
    }
    .model-dropdown-empty {
      color: var(--za-muted, #9ca3af);
    }
    .model-dropdown-add-footer {
      border-top-color: var(--za-line, rgba(255, 255, 255, 0.08));
    }
  }
</style>
