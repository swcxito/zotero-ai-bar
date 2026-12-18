/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * contextRing.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { computePosition, flip, offset, shift } from '@floating-ui/dom';
import { installWebGlobals } from '../utils/installWebGlobals';
import { getString } from '../utils/locale';
import { createSVGElement } from '../utils/svgDOM';
import { formatTokenCount, formatTokenIO, type ContextTokenInfo } from '../utils/tokenUsage';

export const CONTEXT_RING_RADIUS = 6;
export const CONTEXT_RING_CIRCUMFERENCE = 2 * Math.PI * CONTEXT_RING_RADIUS;

export type ContextRingLevel = 'normal' | 'warning' | 'danger';
export type ContextRingState = 'empty' | 'active';

export interface ContextRingIndicator {
  element: HTMLElement;
  update: (info: ContextTokenInfo, contextLimit?: number) => void;
  dispose: () => void;
}

export function contextRingDashOffset(ratio: number | undefined): number {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return CONTEXT_RING_CIRCUMFERENCE;
  return CONTEXT_RING_CIRCUMFERENCE * (1 - Math.min(1, ratio));
}

export function contextRingLevel(ratio: number | undefined): ContextRingLevel {
  if (ratio === undefined || !Number.isFinite(ratio)) return 'normal';
  if (ratio >= 0.95) return 'danger';
  if (ratio >= 0.8) return 'warning';
  return 'normal';
}

interface PopoverView {
  title: string;
  usageLine: string;
  percent: string;
  io: string;
  ariaLabel: string;
}

function buildPopoverView(info: ContextTokenInfo, contextLimit?: number): PopoverView {
  const title = getString('token-usage-context-title');
  if (!info.text) {
    const hasLimit = typeof contextLimit === 'number' && contextLimit > 0;
    const percent = hasLimit ? '0%' : '—';
    const usage = `0 / ${hasLimit ? formatTokenCount(contextLimit) : '—'}`;
    const usageLine = getString('token-usage-used', { args: { usage } });
    const io = formatTokenIO(0, 0);
    return {
      title,
      usageLine,
      percent,
      io,
      ariaLabel: hasLimit ? `${title}: ${usage} · ${percent}` : `${title}: ${usage}`,
    };
  }

  const percent = info.percentText ?? '—';
  const usage = info.usageText ?? `— / ${contextLimit && contextLimit > 0 ? formatTokenCount(contextLimit) : '—'}`;
  const usageLine = getString('token-usage-used', { args: { usage } });
  const io = info.ioText ?? formatTokenIO(undefined, undefined);
  return {
    title,
    usageLine,
    percent,
    io,
    ariaLabel: info.text,
  };
}

/**
 * Compact circular context usage gauge mounted beside the model selector.
 * Hover or keyboard focus reveals percentage, context usage/limit, and input/output breakdown.
 */
export function createContextRingIndicator(doc: Document, popoverContainer: HTMLElement): ContextRingIndicator {
  const indicator = doc.createElement('span');
  indicator.classList.add('input-context-tokens', 'input-status-btn');
  indicator.setAttribute('role', 'meter');
  indicator.setAttribute('aria-valuemin', '0');
  indicator.setAttribute('aria-valuemax', '100');
  indicator.setAttribute('aria-valuenow', '0');
  indicator.tabIndex = 0;
  indicator.dataset.state = 'empty';
  indicator.dataset.level = 'normal';

  const dashArray = CONTEXT_RING_CIRCUMFERENCE.toFixed(2);
  const progressCircle = createSVGElement(doc, 'circle', {
    classList: ['input-context-ring-progress'],
    attributes: {
      cx: 9,
      cy: 9,
      r: CONTEXT_RING_RADIUS,
      fill: 'none',
      'stroke-width': 2.8,
      'stroke-linecap': 'round',
      transform: 'rotate(-90 9 9)',
      'stroke-dasharray': dashArray,
      'stroke-dashoffset': dashArray,
    },
    styles: { opacity: '0' },
  });
  const trackCircle = createSVGElement(doc, 'circle', {
    classList: ['input-context-ring-track'],
    attributes: {
      cx: 9,
      cy: 9,
      r: CONTEXT_RING_RADIUS,
      fill: 'none',
      'stroke-width': 2.8,
    },
  });
  const svg = createSVGElement(doc, 'svg', {
    classList: ['input-context-ring'],
    attributes: {
      viewBox: '0 0 18 18',
      width: 15,
      height: 15,
      'aria-hidden': 'true',
      focusable: 'false',
    },
  });
  svg.append(trackCircle, progressCircle);
  indicator.appendChild(svg);

  let popover: HTMLElement | undefined;
  let popoverTitle: HTMLElement | undefined;
  let popoverUsage: HTMLElement | undefined;
  let popoverValue: HTMLElement | undefined;
  let popoverIO: HTMLElement | undefined;
  let hideTimer: number | undefined;
  let showFrame: number | undefined;
  let positionSequence = 0;
  let disposed = false;
  let currentView: PopoverView = buildPopoverView({ text: '', title: '' });

  function clearTimers() {
    const view = doc.defaultView;
    if (hideTimer !== undefined) {
      (view?.clearTimeout ?? clearTimeout)(hideTimer);
      hideTimer = undefined;
    }
    if (showFrame !== undefined) {
      view?.cancelAnimationFrame?.(showFrame);
      showFrame = undefined;
    }
  }

  function ensurePopover(): HTMLElement {
    if (popover) return popover;
    popover = doc.createElement('div');
    popover.classList.add('input-context-popover');
    popover.setAttribute('role', 'tooltip');
    popover.dataset.visible = 'false';

    popoverTitle = doc.createElement('div');
    popoverTitle.classList.add('input-context-popover-title');

    const row = doc.createElement('div');
    row.classList.add('input-context-popover-row');

    popoverUsage = doc.createElement('span');
    popoverUsage.classList.add('input-context-popover-usage');

    popoverValue = doc.createElement('span');
    popoverValue.classList.add('input-context-popover-value');

    row.append(popoverUsage, popoverValue);

    popoverIO = doc.createElement('div');
    popoverIO.classList.add('input-context-popover-io');

    popover.append(popoverTitle, row, popoverIO);
    syncPopoverContent();
    return popover;
  }

  function syncPopoverContent() {
    if (!popoverTitle || !popoverUsage || !popoverValue || !popoverIO) return;
    popoverTitle.textContent = currentView.title;
    popoverUsage.textContent = currentView.usageLine;
    popoverValue.textContent = currentView.percent;
    popoverIO.textContent = currentView.io;
  }

  function positionPopover(el: HTMLElement) {
    const view = doc.defaultView;
    if (!view || !indicator.isConnected || !el.isConnected) return;

    const anchorRect = indicator.getBoundingClientRect();
    const containerRect = popoverContainer.getBoundingClientRect();
    el.style.bottom = `${containerRect.bottom - anchorRect.top + 6}px`;
    el.style.top = 'auto';
    el.style.right = `${Math.max(0, containerRect.right - anchorRect.right)}px`;
    el.style.left = 'auto';

    installWebGlobals(globalThis, view);
    const seq = ++positionSequence;
    const rootBoundary = { x: 0, y: 0, width: view.innerWidth, height: view.innerHeight };
    void computePosition(indicator, el, {
      placement: 'top',
      middleware: [offset(6), flip({ rootBoundary, boundary: [] }), shift({ padding: 8, rootBoundary, boundary: [] })],
    })
      .then((pos) => {
        if (disposed || seq !== positionSequence || !el.isConnected) return;
        el.style.bottom = 'auto';
        el.style.right = 'auto';
        el.style.left = `${pos.x}px`;
        el.style.top = `${pos.y}px`;
      })
      .catch(() => undefined);
  }

  function showPopover() {
    if (disposed || !indicator.isConnected) return;
    clearTimers();
    const el = ensurePopover();
    syncPopoverContent();
    if (!el.isConnected) popoverContainer.appendChild(el);
    positionPopover(el);
    const view = doc.defaultView;
    if (view?.requestAnimationFrame) {
      showFrame = view.requestAnimationFrame(() => {
        showFrame = undefined;
        if (!disposed && el.isConnected && hideTimer === undefined) {
          el.dataset.visible = 'true';
        }
      });
    } else {
      el.dataset.visible = 'true';
    }
  }

  function hidePopover(immediate = false) {
    clearTimers();
    if (!popover) return;
    popover.dataset.visible = 'false';
    if (immediate) {
      popover.remove();
      return;
    }
    const schedule = doc.defaultView?.setTimeout ?? setTimeout;
    hideTimer = schedule(() => {
      hideTimer = undefined;
      if (popover?.dataset.visible === 'false') popover.remove();
    }, 130) as unknown as number;
  }

  const onEnter = () => showPopover();
  const onLeave = () => hidePopover();
  const onFocus = () => showPopover();
  const onBlur = () => hidePopover(true);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') hidePopover(true);
  };

  indicator.addEventListener('mouseenter', onEnter);
  indicator.addEventListener('mouseleave', onLeave);
  indicator.addEventListener('focus', onFocus);
  indicator.addEventListener('blur', onBlur);
  indicator.addEventListener('keydown', onKeyDown);

  function update(info: ContextTokenInfo, contextLimit?: number) {
    if (disposed) return;
    currentView = buildPopoverView(info, contextLimit);

    const ratio = info.ratio;
    const hasArc = ratio !== undefined && ratio > 0;
    const state: ContextRingState = hasArc ? 'active' : 'empty';
    const level = contextRingLevel(ratio);

    indicator.dataset.state = state;
    indicator.dataset.level = level;
    indicator.dataset.summary = info.text;
    indicator.dataset.detail = info.title;
    indicator.setAttribute('aria-label', currentView.ariaLabel);
    indicator.setAttribute('aria-valuenow', ratio !== undefined ? String(Math.round(ratio * 100)) : '0');

    const dashOffset = contextRingDashOffset(ratio);
    progressCircle.setAttribute('stroke-dashoffset', dashOffset.toFixed(2));
    progressCircle.style.opacity = hasArc ? '1' : '0';

    if (popover?.isConnected) {
      syncPopoverContent();
      positionPopover(popover);
    }
  }

  update({ text: '', title: '' });

  return {
    element: indicator,
    update,
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimers();
      indicator.removeEventListener('mouseenter', onEnter);
      indicator.removeEventListener('mouseleave', onLeave);
      indicator.removeEventListener('focus', onFocus);
      indicator.removeEventListener('blur', onBlur);
      indicator.removeEventListener('keydown', onKeyDown);
      popover?.remove();
      popover = undefined;
    },
  };
}
