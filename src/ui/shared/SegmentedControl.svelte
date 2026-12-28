<script lang="ts" generics="T extends string">
  import { onMount } from 'svelte';
  import type { SegmentedOption } from './contract';

  let {
    id,
    name,
    labelledBy,
    options,
    value,
    disabled = false,
    class: classes = '',
    onchange,
  }: {
    id?: string;
    name: string;
    labelledBy?: string;
    options: readonly SegmentedOption<T>[];
    value: T;
    disabled?: boolean;
    class?: string;
    onchange: (value: T) => void;
  } = $props();

  let group: HTMLElement;
  let indicatorVisible = $state(false);
  let indicatorReady = $state(false);
  let readyQueued = false;
  let readyFrame: number | undefined;

  function positionIndicator() {
    if (!group) return;
    const active = group.querySelector<HTMLElement>(':scope > .zaibar-segmented-option[data-selected="true"]');
    if (!active) {
      indicatorVisible = false;
      return;
    }
    const container = group.getBoundingClientRect();
    const target = active.getBoundingClientRect();
    if (!container.width || !target.width) return;
    group.style.setProperty('--zaibar-segmented-x', `${target.left - container.left - group.clientLeft}px`);
    group.style.setProperty('--zaibar-segmented-y', `${target.top - container.top - group.clientTop}px`);
    group.style.setProperty('--zaibar-segmented-width', `${target.width}px`);
    group.style.setProperty('--zaibar-segmented-height', `${target.height}px`);
    indicatorVisible = true;
    if (!readyQueued) {
      readyQueued = true;
      const view = group.ownerDocument.defaultView;
      readyFrame = view?.requestAnimationFrame(() => {
        readyFrame = undefined;
        if (group?.isConnected) indicatorReady = true;
      });
    }
  }

  onMount(() => {
    const view = group.ownerDocument.defaultView;
    const ResizeObserverClass = view?.ResizeObserver;
    const observer = ResizeObserverClass ? new ResizeObserverClass(positionIndicator) : undefined;
    observer?.observe(group);
    return () => {
      observer?.disconnect();
      if (readyFrame !== undefined) {
        view?.cancelAnimationFrame(readyFrame);
        readyFrame = undefined;
        readyQueued = false;
      }
    };
  });

  $effect(() => {
    void options;
    void value;
    positionIndicator();
  });
</script>

<div
  {id}
  bind:this={group}
  role="radiogroup"
  aria-labelledby={labelledBy}
  data-disabled={String(disabled)}
  data-indicator-visible={String(indicatorVisible)}
  data-indicator-ready={String(indicatorReady)}
  style:--zaibar-segmented-count={Math.max(options.length, 1)}
  class={['zaibar-segmented-control', classes]}
>
  <span class="zaibar-segmented-indicator" aria-hidden="true"></span>
  {#each options as option (option.value)}
    {@const active = value === option.value}
    {@const itemDisabled = disabled || !!option.disabled}
    <label
      class="zaibar-segmented-option"
      data-value={option.value}
      data-selected={String(active)}
      data-disabled={String(itemDisabled)}
      title={option.title}
    >
      <input
        type="radio"
        {name}
        value={option.value}
        checked={active}
        disabled={itemDisabled}
        onchange={() => onchange(option.value)}
        class="zaibar-segmented-input"
      />
      <span class="zaibar-segmented-focus" aria-hidden="true"></span>
      <span class="zaibar-segmented-label">{option.label}</span>
    </label>
  {/each}
</div>

<style>
  .zaibar-segmented-control {
    position: relative;
    isolation: isolate;
    display: grid;
    grid-template-columns: repeat(var(--zaibar-segmented-count, 1), minmax(0, 1fr));
    gap: 0.25rem;
    padding: 0.25rem;
    border: var(--za-border-width, 1px) solid var(--za-line);
    border-radius: var(--za-small-radius, 10px);
    background: var(--za-raised);
    box-sizing: border-box;
  }

  .zaibar-segmented-indicator {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 0;
    pointer-events: none;
    width: var(--zaibar-segmented-width, 0px);
    height: var(--zaibar-segmented-height, 0px);
    transform: translate3d(var(--zaibar-segmented-x, 0px), var(--zaibar-segmented-y, 0px), 0);
    opacity: 0;
    box-sizing: border-box;
    border: var(--za-border-width, 1px) solid var(--za-accent);
    border-radius: max(0px, calc(var(--za-small-radius, 10px) - 2px));
    background: var(--za-accent-soft);
    box-shadow: var(--za-control-shadow);
    clip-path: var(--za-control-clip-path);
    will-change: transform, width;
  }

  .zaibar-segmented-control[data-indicator-visible='true'] > .zaibar-segmented-indicator {
    opacity: 1;
  }

  .zaibar-segmented-control[data-indicator-ready='true'] > .zaibar-segmented-indicator {
    transition:
      transform 280ms cubic-bezier(0.22, 1, 0.36, 1),
      width 280ms cubic-bezier(0.22, 1, 0.36, 1),
      height 280ms cubic-bezier(0.22, 1, 0.36, 1),
      opacity 160ms ease;
  }

  .zaibar-segmented-option {
    position: relative;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 0;
    padding: 0.375rem 0.75rem;
    border: var(--za-border-width, 1px) solid transparent;
    border-radius: max(0px, calc(var(--za-small-radius, 10px) - 2px));
    background: transparent;
    color: var(--za-muted);
    font-size: 0.875rem;
    line-height: 1.25rem;
    font-weight: 500;
    cursor: pointer;
    user-select: none;
    transition:
      color 180ms cubic-bezier(0.22, 1, 0.36, 1),
      background-color 160ms ease;
  }

  .zaibar-segmented-option:not([data-selected='true']):not([data-disabled='true']):hover {
    background: var(--za-soft);
    color: var(--za-text);
  }

  .zaibar-segmented-option[data-selected='true'] {
    color: var(--za-accent-soft-ink);
  }

  .zaibar-segmented-input {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  .zaibar-segmented-focus {
    position: absolute;
    inset: 0;
    border-radius: inherit;
    pointer-events: none;
  }

  .zaibar-segmented-input:focus-visible + .zaibar-segmented-focus {
    outline: var(--za-segmented-focus-width, 2px) solid var(--za-accent);
    outline-offset: var(--za-segmented-focus-offset, 1px);
  }

  .zaibar-segmented-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .zaibar-segmented-control[data-disabled='true'] .zaibar-segmented-option,
  .zaibar-segmented-option[data-disabled='true'],
  :global(fieldset:disabled) .zaibar-segmented-option {
    cursor: default;
    pointer-events: none;
  }

  @media (prefers-reduced-motion: reduce) {
    .zaibar-segmented-indicator,
    .zaibar-segmented-option {
      transition: none !important;
    }
  }
</style>
