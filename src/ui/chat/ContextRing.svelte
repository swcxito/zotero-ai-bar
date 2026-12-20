<script lang="ts">
  import { flushSync, onDestroy } from 'svelte';
  import { computePosition, offset, flip, shift } from '@floating-ui/dom';
  import { formatTokenCount, type ContextTokenInfo } from '../../utils/tokenCount';
  import type { ComposerProps } from './contract';

  let { tokens, limit, t, usageLine }: Pick<ComposerProps, 't' | 'usageLine'> & { tokens: ContextTokenInfo; limit?: number } = $props();
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  const ratio = $derived(Math.max(0, Math.min(1, tokens.ratio || 0)));
  const title = $derived(t('token-usage-context-title'));
  const knownLimit = $derived(limit !== undefined && limit > 0);
  const usage = $derived(tokens.usageText ?? (tokens.text ? '—' : '0') + ' / ' + (knownLimit ? formatTokenCount(limit) : '—'));
  const percent = $derived(tokens.percentText ?? (!tokens.text && knownLimit ? '0%' : '—'));
  const fallback = $derived(tokens.text ? '—' : '0');
  const io = $derived(tokens.ioText ?? t('token-usage-input') + ': ' + fallback + ' · ' + t('token-usage-output') + ': ' + fallback);
  const label = $derived(tokens.text || title + ': ' + usage + (knownLimit ? ' · ' + percent : ''));
  let indicator: HTMLElement;
  let popover = $state<HTMLElement>();
  let open = $state(false);
  let visible = $state(false);
  let hideTimer: number | undefined;
  let frame: number | undefined;

  function cancel() {
    window.clearTimeout(hideTimer);
    if (frame !== undefined) window.cancelAnimationFrame(frame);
  }
  onDestroy(cancel);
  function show() {
    cancel();
    flushSync(() => (open = true));
    frame = window.requestAnimationFrame(() => (visible = true));
  }
  function hide(immediate: boolean) {
    cancel();
    visible = false;
    if (immediate) flushSync(() => (open = false));
    else hideTimer = window.setTimeout(() => (open = false), 130);
  }
  $effect(() => {
    const el = popover;
    if (!el || !open) return;
    // Recompute after text changes as streaming can change the tooltip width.
    const content = { usage, percent, io };
    const rootBoundary = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    let stale = false;
    const rect = indicator.getBoundingClientRect();
    const parent = el.offsetParent?.getBoundingClientRect();
    if (parent) {
      el.style.bottom = parent.bottom - rect.top + 6 + 'px';
      el.style.right = Math.max(0, parent.right - rect.right) + 'px';
      el.style.left = el.style.top = 'auto';
    }
    void computePosition(indicator, el, {
      placement: 'top',
      middleware: [offset(6), flip({ rootBoundary, boundary: [] }), shift({ padding: 8, rootBoundary, boundary: [] })],
    })
      .then((pos) => {
        if (stale || !el.isConnected || content.usage !== usage || content.io !== io || content.percent !== percent) return;
        el.style.bottom = el.style.right = 'auto';
        el.style.left = pos.x + 'px';
        el.style.top = pos.y + 'px';
      })
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  });
</script>

<!-- The read-only meter is focusable so keyboard users can inspect and dismiss the tooltip. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<span
  bind:this={indicator}
  class="input-context-tokens input-status-btn"
  role="meter"
  tabindex="0"
  aria-valuemin="0"
  aria-valuemax="100"
  aria-valuenow={Math.round(ratio * 100)}
  aria-label={label}
  data-state={ratio > 0 ? 'active' : 'empty'}
  data-level={ratio >= 0.95 ? 'danger' : ratio >= 0.8 ? 'warning' : 'normal'}
  data-summary={tokens.text}
  data-detail={tokens.title}
  onmouseenter={show}
  onmouseleave={() => hide(false)}
  onfocus={show}
  onblur={() => hide(true)}
  onkeydown={(e) => {
    if (e.key === 'Escape') hide(true);
  }}
>
  <svg class="input-context-ring" viewBox="0 0 18 18" width="15" height="15" aria-hidden="true" focusable="false">
    <circle class="input-context-ring-track" cx="9" cy="9" r={radius} fill="none" stroke-width="2.8" />
    <circle
      class="input-context-ring-progress"
      cx="9"
      cy="9"
      r={radius}
      fill="none"
      stroke-width="2.8"
      stroke-linecap="round"
      transform="rotate(-90 9 9)"
      stroke-dasharray={circumference.toFixed(2)}
      stroke-dashoffset={(circumference * (1 - ratio)).toFixed(2)}
      style:opacity={ratio > 0 ? '1' : '0'}
    />
  </svg>
</span>
{#if open}
  <div bind:this={popover} class="input-context-popover" role="tooltip" data-visible={String(visible)}>
    <div class="input-context-popover-title">{title}</div>
    <div class="input-context-popover-row">
      <span class="input-context-popover-usage">{usageLine(usage)}</span>
      <span class="input-context-popover-value">{percent}</span>
    </div>
    <div class="input-context-popover-io">{io}</div>
  </div>
{/if}

<style>
  .input-context-tokens {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    padding: 0;
    margin-right: 1px;
    border-radius: var(--za-small-radius, 6px);
    color: var(--za-faint, #64748b);
    flex-shrink: 0;
    cursor: default;
    transition:
      background-color 150ms ease,
      color 150ms ease;
  }

  @media (prefers-color-scheme: dark) {
    .input-context-tokens {
      color: var(--za-faint, #a1a1aa);
    }
  }

  .input-context-ring {
    display: block;
    width: 15px;
    height: 15px;
    overflow: visible;
    pointer-events: none;
  }

  .input-context-ring-track {
    stroke: color-mix(in srgb, currentColor 24%, transparent);
  }

  .input-context-ring-progress {
    stroke: currentColor;
    transition:
      stroke-dashoffset 220ms ease,
      stroke 180ms ease,
      opacity 160ms ease;
  }

  .input-context-tokens[data-level='warning'] .input-context-ring-progress {
    stroke: var(--za-warning, #b45309);
  }

  .input-context-tokens[data-level='danger'] .input-context-ring-progress {
    stroke: var(--za-danger, #be123c);
  }

  @media (prefers-color-scheme: dark) {
    .input-context-tokens[data-level='warning'] .input-context-ring-progress {
      stroke: var(--za-warning, #f59e0b);
    }

    .input-context-tokens[data-level='danger'] .input-context-ring-progress {
      stroke: var(--za-danger, #fb7185);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .input-context-ring-progress,
    .input-context-popover {
      transition: none;
    }
  }

  .input-context-popover {
    position: absolute;
    z-index: 10000;
    pointer-events: none;
    min-width: 148px;
    max-width: 260px;
    padding: 7px 10px;
    border-radius: var(--za-small-radius, 8px);
    border: var(--za-border-width, 1px) solid var(--za-control-line, rgba(15, 23, 42, 0.12));
    background: var(--za-surface, rgba(255, 255, 255, 0.96));
    color: var(--za-text, #1e293b);
    box-shadow: var(--za-popup-shadow, var(--za-shadow, 0 8px 24px rgba(15, 23, 42, 0.14)));
    font-family: var(--za-font, inherit);
    font-size: 11px;
    line-height: 1.45;
    text-align: center;
    white-space: nowrap;
    opacity: 0;
    transform: translateY(3px) scale(0.97);
    transition:
      opacity 120ms ease,
      transform 120ms ease;
  }

  .input-context-popover[data-visible='true'] {
    opacity: 1;
    transform: translateY(0) scale(1);
  }

  @media (prefers-color-scheme: dark) {
    .input-context-popover {
      border-color: var(--za-control-line, rgba(255, 255, 255, 0.14));
      background: var(--za-surface, rgba(39, 39, 42, 0.96));
      color: var(--za-text, #f4f4f5);
      box-shadow: var(--za-popup-shadow, var(--za-shadow, 0 10px 28px rgba(0, 0, 0, 0.45)));
    }
  }

  .input-context-popover-title {
    font-weight: 600;
    text-align: center;
  }

  .input-context-popover-row {
    display: flex;
    align-items: baseline;
    justify-content: center;
    gap: 8px;
    margin-top: 3px;
  }

  .input-context-popover-usage {
    font-size: 11px;
    font-weight: 500;
    opacity: 0.88;
    font-variant-numeric: tabular-nums;
  }

  .input-context-popover-value {
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }

  .input-context-popover-io {
    margin-top: 2px;
    font-size: 10.5px;
    opacity: 0.68;
    text-align: center;
    font-variant-numeric: tabular-nums;
    white-space: normal;
  }
</style>
