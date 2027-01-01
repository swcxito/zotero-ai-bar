<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import {
    getDirectTurnNodes,
    getAnchorOffset,
    elementsMatch,
    getMarkerHitIndex,
    CHAT_TURN_NAVIGATOR_MIN_WIDTH,
    shouldUseCompactNavigator,
    getCenteredMarkerPositions,
    getMarkerGroupMaskBounds,
    getActiveTurnIndex,
    getHoverMarkerWidth,
    type ChatTurnNodes,
    type MarkerGroupMaskBounds,
  } from '../../utils/turnNavigation';
  import type { NavigatorProps } from './contract';
  const { shell, messageContainer, t, turnLabel, translationLabel }: NavigatorProps = $props();
  function collapseWhitespace(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
  }

  function userPreview(turn: ChatTurnNodes): string {
    const translation = turn.assistant?.dataset.chatTranslationPreview;
    if (translation?.trim()) {
      return translationLabel(collapseWhitespace(translation));
    }
    const preview = turn.user?.dataset.chatPreviewText;
    if (preview?.trim()) return collapseWhitespace(preview);
    return t('chat-turn-navigator-empty-user');
  }

  function assistantPreview(turn: ChatTurnNodes): string {
    const preview = turn.assistant?.dataset.chatPreviewText;
    if (preview === undefined) return t('chat-turn-navigator-generating');
    return collapseWhitespace(preview) || t('chat-turn-navigator-empty-assistant');
  }

  const doc = untrack(() => shell.ownerDocument);
  let rail: HTMLElement;
  let preview: HTMLElement;
  let resizeObserver: ResizeObserver | undefined;
  let maskBounds = $state.raw<MarkerGroupMaskBounds>();
  const view = doc.defaultView;
  let turns = $state.raw<ChatTurnNodes[]>([]);

  let markerPositions = $state.raw<number[]>([]);
  let activeIndex = $state(-1);
  let expandedIndex = $state<number | null>(null);
  let suppressPreviewUntilLeave = $state(false);
  const hoveredIndex = $derived(suppressPreviewUntilLeave ? null : expandedIndex);
  let pointerInside = false;
  let pointerDown = false;
  let keyboardFocused = false;
  let scheduledFrame: number | undefined;
  let disposed = false;
  let geometryDirty = true;
  let anchorOffsets: number[] = [];
  const observedTurns = new Set<HTMLElement>();

  const reducedMotion = () => view?.matchMedia('(prefers-reduced-motion: reduce)')?.matches ?? false;
  const isRailFocused = () => {
    const root = rail?.getRootNode?.();
    const active = root && 'activeElement' in root ? (root as Document | ShadowRoot).activeElement : doc.activeElement;
    return active === rail;
  };

  const getRootFontSize = () => {
    const root = doc.documentElement;
    if (!view || !root) return 16;
    const fontSize = view.getComputedStyle(root)?.fontSize;
    const parsed = Number.parseFloat(fontSize || '');
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 16;
  };

  const selected = $derived(hoveredIndex === null ? undefined : turns[hoveredIndex]);
  $effect(() => {
    if (!selected || hoveredIndex === null) return;
    preview.style.width = Math.max(180, Math.min(360, shell.clientWidth - 54)) + 'px';
    const railHeight = rail.clientHeight;
    const previewHeight = preview.getBoundingClientRect().height;
    const desiredTop = (markerPositions[hoveredIndex] ?? railHeight / 2) - previewHeight / 2;
    preview.style.top = Math.max(8, Math.min(desiredTop, Math.max(8, railHeight - previewHeight - 8))) + 'px';
  });
  export function refresh() {
    if (disposed) return;
    geometryDirty = false;
    const nextTurns = getDirectTurnNodes(messageContainer);
    if (!elementsMatch(turns, nextTurns)) {
      const nodes = new Set(nextTurns.flatMap((turn) => [turn.user, turn.assistant].filter((node): node is HTMLElement => !!node)));
      for (const node of observedTurns)
        if (!nodes.has(node)) {
          resizeObserver?.unobserve(node);
          observedTurns.delete(node);
        }
      for (const node of nodes)
        if (!observedTurns.has(node)) {
          resizeObserver?.observe(node);
          observedTurns.add(node);
        }
    }
    turns = nextTurns;
    if (expandedIndex !== null && expandedIndex >= turns.length) expandedIndex = turns.length ? turns.length - 1 : null;

    const hasRoom = shell.clientWidth >= CHAT_TURN_NAVIGATOR_MIN_WIDTH;
    shell.dataset.navigatorCompact = String(shouldUseCompactNavigator(shell.clientWidth, getRootFontSize()));
    const hasScrollableTurns = turns.length >= 2 && messageContainer.scrollHeight > messageContainer.clientHeight + 1;
    const visible = hasRoom && hasScrollableTurns;
    shell.dataset.navigatorVisible = String(visible);

    if (!visible) {
      pointerInside = false;
      pointerDown = false;
      suppressPreviewUntilLeave = false;
      keyboardFocused = false;
      expandedIndex = null;
      markerPositions = [];
      maskBounds = undefined;
      return;
    }

    // Leave the native thumb draggable, including on overlay-scrollbar platforms.
    rail.style.right = Math.max(8, messageContainer.offsetWidth - messageContainer.clientWidth) + 'px';
    const containerTop = messageContainer.getBoundingClientRect().top;
    const scrollTop = messageContainer.scrollTop;
    anchorOffsets = turns.map((turn) => turn.anchor.getBoundingClientRect().top - containerTop + scrollTop);
    const height = rail.clientHeight || shell.clientHeight;
    markerPositions = getCenteredMarkerPositions(turns.length, height);
    maskBounds = getMarkerGroupMaskBounds(markerPositions, height);
    updateActiveTurn();
  }

  function updateActiveTurn() {
    activeIndex = getActiveTurnIndex(anchorOffsets, messageContainer.scrollTop, messageContainer.clientHeight, messageContainer.scrollHeight);
  }

  function refreshFrame() {
    scheduledFrame = undefined;
    if (disposed) return;
    // Resize and mutation observers invalidate the layout. Scrolling only moves the current marker.
    if (geometryDirty) refresh();
    else if (markerPositions.length) updateActiveTurn();
  }

  function scheduleRefresh(event?: Event) {
    if (event?.type !== 'scroll') geometryDirty = true;
    if (disposed || scheduledFrame !== undefined) return;
    if (!view?.requestAnimationFrame) return refreshFrame();
    scheduledFrame = view.requestAnimationFrame(refreshFrame);
  }

  const jumpToTurn = (index: number) => {
    const turn = turns[index];
    if (!turn) return;
    const top = Math.max(0, getAnchorOffset(turn.anchor, messageContainer) - 12);
    activeIndex = index;

    messageContainer.scrollTo({ top, behavior: reducedMotion() ? 'auto' : 'smooth' });
  };

  const showIndex = (index: number) => {
    if (index < 0 || index >= turns.length) return;
    expandedIndex = index;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (shell.dataset.navigatorVisible !== 'true') return;
    pointerInside = true;
    const rect = rail.getBoundingClientRect();
    const targetIndex = getMarkerHitIndex(markerPositions, event.clientY - rect.top);
    if (targetIndex >= 0) {
      showIndex(targetIndex);
    } else {
      expandedIndex = null;
    }
  };
  const onPointerLeave = () => {
    pointerInside = false;
    pointerDown = false;
    suppressPreviewUntilLeave = false;
    if (keyboardFocused && isRailFocused()) return;
    keyboardFocused = false;
    expandedIndex = null;
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || shell.dataset.navigatorVisible !== 'true') return;
    event.preventDefault();
    pointerInside = true;
    pointerDown = true;
    keyboardFocused = false;
    const rect = rail.getBoundingClientRect();
    const targetIndex = getMarkerHitIndex(markerPositions, event.clientY - rect.top);
    if (targetIndex >= 0) {
      jumpToTurn(targetIndex);
      expandedIndex = targetIndex;
      suppressPreviewUntilLeave = true;
    } else {
      expandedIndex = null;
      suppressPreviewUntilLeave = false;
    }
    rail.blur();
  };
  const onPointerUp = () => {
    pointerDown = false;
  };
  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || shell.dataset.navigatorVisible !== 'true') return;
    // Gecko still focuses tabindex="0" on mousedown even when pointerdown calls preventDefault().
    event.preventDefault();
  };
  const onFocus = () => {
    if (shell.dataset.navigatorVisible !== 'true') {
      keyboardFocused = false;
      expandedIndex = null;
      rail.blur();
      return;
    }
    if (pointerDown) {
      keyboardFocused = false;
      rail.blur();
      return;
    }
    suppressPreviewUntilLeave = false;
    keyboardFocused = true;
    showIndex(activeIndex >= 0 ? activeIndex : 0);
  };
  const onBlur = () => {
    keyboardFocused = false;
    if (pointerInside) return;
    expandedIndex = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!turns.length) return;
    suppressPreviewUntilLeave = false;
    if (event.key === 'Escape') {
      expandedIndex = null;
      return;
    }
    let nextIndex = expandedIndex ?? Math.max(0, activeIndex);
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') nextIndex = Math.max(0, nextIndex - 1);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') nextIndex = Math.min(turns.length - 1, nextIndex + 1);
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = turns.length - 1;
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      jumpToTurn(nextIndex);
      return;
    } else {
      return;
    }
    event.preventDefault();
    showIndex(nextIndex);
  };

  onMount(() => {
    shell.classList.add('chat-turn-navigator-shell');
    messageContainer.addEventListener('scroll', scheduleRefresh, { passive: true });
    const onWindowBlur = () => {
      pointerInside = false;
      pointerDown = false;
      suppressPreviewUntilLeave = false;
      keyboardFocused = false;
      expandedIndex = null;
    };
    view?.addEventListener('blur', onWindowBlur);

    const MutationObserverCtor = view?.MutationObserver;
    const structureObserver = MutationObserverCtor ? new MutationObserverCtor(() => scheduleRefresh()) : undefined;
    structureObserver?.observe(messageContainer, {
      childList: true,
    });
    const previewObserver = MutationObserverCtor ? new MutationObserverCtor(() => scheduleRefresh()) : undefined;
    previewObserver?.observe(messageContainer, {
      attributes: true,
      subtree: true,
      attributeFilter: ['data-chat-role', 'data-chat-preview-text', 'data-chat-translation-preview'],
    });

    const ResizeObserverCtor = (view as any)?.ResizeObserver as typeof ResizeObserver | undefined;
    resizeObserver = ResizeObserverCtor ? new ResizeObserverCtor(() => scheduleRefresh()) : undefined;
    resizeObserver?.observe(shell);
    resizeObserver?.observe(messageContainer);
    if (!resizeObserver) view?.addEventListener('resize', scheduleRefresh);

    refresh();
    return () => {
      if (disposed) return;
      disposed = true;
      structureObserver?.disconnect();
      previewObserver?.disconnect();
      resizeObserver?.disconnect();
      observedTurns.clear();
      if (!resizeObserver) view?.removeEventListener('resize', scheduleRefresh);
      view?.removeEventListener('blur', onWindowBlur);
      messageContainer.removeEventListener('scroll', scheduleRefresh);
      if (scheduledFrame !== undefined) view?.cancelAnimationFrame(scheduledFrame);
      scheduledFrame = undefined;
    };
  });
</script>

<!-- The whole rail is one keyboard stop. Arrow keys select a turn and Enter jumps to it. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<nav
  bind:this={rail}
  class="chat-turn-navigator"
  aria-label={t('chat-turn-navigator-label')}
  tabindex="0"
  data-expanded={String(expandedIndex !== null)}
  style:--chat-turn-navigator-mask-top={maskBounds ? maskBounds.top + 'px' : undefined}
  style:--chat-turn-navigator-mask-height={maskBounds ? maskBounds.height + 'px' : undefined}
  onpointermove={onPointerMove}
  onpointerleave={onPointerLeave}
  onpointerdown={onPointerDown}
  onpointerup={onPointerUp}
  onpointercancel={onPointerLeave}
  onmousedown={onMouseDown}
  onfocus={onFocus}
  onblur={onBlur}
  onkeydown={onKeyDown}
>
  <div class="chat-turn-navigator-markers">
    {#each markerPositions as position, index}
      <span
        class="chat-turn-navigator-marker"
        aria-hidden="true"
        title={turnLabel(index)}
        data-active={String(index === activeIndex)}
        data-hovered={String(index === hoveredIndex)}
        style:top={position + 'px'}
        style:width={(expandedIndex === null ? 8 : getHoverMarkerWidth(index, expandedIndex)) + 'px'}
      ></span>
    {/each}
  </div>
  <div bind:this={preview} class="chat-turn-navigator-preview" aria-live="polite" hidden={!selected}>
    <div
      class="chat-turn-navigator-preview-text chat-turn-navigator-preview-user"
      data-translation-preview={String(!!selected?.assistant?.dataset.chatTranslationPreview?.trim())}
    >
      {selected ? userPreview(selected) : ''}
    </div>
    <div class="chat-turn-navigator-preview-text chat-turn-navigator-preview-assistant">{selected ? assistantPreview(selected) : ''}</div>
  </div>
</nav>

<style>
  .chat-turn-navigator {
    position: relative;
    z-index: 20;
    display: none;
    grid-area: 1 / 1;
    justify-self: end;
    pointer-events: none;
    width: 36px;
    height: 100%;
    overflow: visible;
    outline: none;
    cursor: pointer;
    user-select: none;
    transition: width 160ms ease;
  }

  :global(.chat-turn-navigator-shell[data-navigator-visible='true']) .chat-turn-navigator {
    display: block;
  }

  :global(.chat-turn-navigator-shell[data-navigator-visible='true'][data-navigator-compact='true']) .chat-turn-navigator {
    width: 10px;
  }

  .chat-turn-navigator::before {
    position: absolute;
    z-index: 0;
    top: var(--chat-turn-navigator-mask-top, 50%);
    right: 2px;
    width: 26px;
    height: var(--chat-turn-navigator-mask-height, 0px);
    border-radius: var(--za-small-radius, 10px);
    background: linear-gradient(
      to left,
      var(--za-surface, rgba(212, 212, 216, 0.98)) 0%,
      color-mix(in srgb, var(--za-surface, #d4d4d8) 82%, transparent) 52%,
      transparent 100%
    );
    box-shadow:
      inset -1px 0 var(--za-line, rgba(255, 255, 255, 0.7)),
      -4px 0 14px rgba(15, 23, 42, 0.2);
    backdrop-filter: blur(4px);
    mask-image: linear-gradient(to bottom, transparent 0%, black 10%, black 90%, transparent 100%);
    opacity: 0;
    pointer-events: none;
    content: '';
    transition: opacity 160ms ease;
  }

  :global(.chat-turn-navigator-shell[data-navigator-compact='true']) .chat-turn-navigator::before {
    right: 0;
  }

  .chat-turn-navigator[data-expanded='true']::before {
    opacity: 1;
  }

  .chat-turn-navigator-markers {
    position: absolute;
    z-index: 1;
    inset: 0;
    pointer-events: none;
  }

  /* Only intercept input at the markers. The rest of the transcript
     stays selectable and scrollable right up to the scrollbar. */
  .chat-turn-navigator-markers::before {
    position: absolute;
    top: var(--chat-turn-navigator-mask-top);
    right: 0;
    width: 100%;
    height: var(--chat-turn-navigator-mask-height);
    pointer-events: auto;
    content: '';
  }

  .chat-turn-navigator-marker {
    position: absolute;
    right: 2px;
    display: block;
    height: 2px;
    border-radius: 9999px;
    background: color-mix(in srgb, var(--za-muted, #64748b) 55%, transparent);
    opacity: 0.72;
    transform: translateY(-50%);
    transform-origin: right center;
    transition:
      width 160ms cubic-bezier(0.22, 1, 0.36, 1),
      right 160ms cubic-bezier(0.22, 1, 0.36, 1),
      opacity 140ms ease,
      background-color 140ms ease;
  }

  :global(.chat-turn-navigator-shell[data-navigator-compact='true']) .chat-turn-navigator-marker {
    right: 0;
  }

  .chat-turn-navigator:hover .chat-turn-navigator-marker,
  .chat-turn-navigator:focus-visible .chat-turn-navigator-marker {
    opacity: 0.86;
  }

  .chat-turn-navigator-marker[data-active='true'] {
    background: var(--za-accent, #e11d48);
    opacity: 1;
  }

  .chat-turn-navigator-marker[data-hovered='true'] {
    background: color-mix(in srgb, var(--za-accent, #e11d48) 70%, var(--za-text, #ffffff));
    opacity: 1;
  }

  .chat-turn-navigator:focus-visible::after {
    position: absolute;
    inset: 4px 2px;
    border: 1px solid color-mix(in srgb, var(--za-accent, #e11d48) 55%, transparent);
    border-radius: var(--za-small-radius, 8px);
    pointer-events: none;
    content: '';
  }

  .chat-turn-navigator-preview {
    position: absolute;
    right: 34px;
    z-index: 30;
    box-sizing: border-box;
    max-width: 360px;
    padding: 11px 13px;
    border: var(--za-border-width, 1px) solid var(--za-control-line, rgba(15, 23, 42, 0.13));
    border-radius: var(--za-small-radius, 12px);
    background: var(--za-surface, rgba(255, 255, 255, 0.97));
    color: var(--za-text, #334155);
    box-shadow: var(--za-popup-shadow, var(--za-shadow, 0 12px 32px rgba(15, 23, 42, 0.18)));
    backdrop-filter: blur(12px);
    pointer-events: none;
  }

  .chat-turn-navigator-preview[hidden] {
    display: none;
  }

  .chat-turn-navigator-preview-text {
    display: -webkit-box;
    overflow: hidden;
    font-size: 12px;
    line-height: 1.45;
    overflow-wrap: anywhere;
    -webkit-box-orient: vertical;
  }

  .chat-turn-navigator-preview-user {
    color: var(--za-text, #475569);
    font-weight: 600;
    line-clamp: 2;
    -webkit-line-clamp: 2;
  }

  .chat-turn-navigator-preview-user[data-translation-preview='true'] {
    display: block;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .chat-turn-navigator-preview-assistant {
    margin-top: 9px;
    padding-top: 9px;
    border-top: 1px solid var(--za-line, rgba(148, 163, 184, 0.2));
    color: var(--za-muted, #64748b);
    line-clamp: 4;
    -webkit-line-clamp: 4;
  }

  @media (prefers-reduced-motion: reduce) {
    .chat-turn-navigator,
    .chat-turn-navigator::before,
    .chat-turn-navigator-marker {
      transition: none;
    }
  }
</style>
