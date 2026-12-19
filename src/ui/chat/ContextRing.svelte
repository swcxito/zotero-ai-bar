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
