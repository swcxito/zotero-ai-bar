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
  let hoveredIndex = $state<number | null>(null);
  let pointerInside = false;
  let suppressedPointerIndex: number | null = null;
  let keyboardFocused = false;
  let scheduledFrame: number | undefined;
  let disposed = false;
  let geometryDirty = true;
  let anchorOffsets: number[] = [];
  const observedTurns = new Set<HTMLElement>();

  const reducedMotion = () => view?.matchMedia('(prefers-reduced-motion: reduce)')?.matches ?? false;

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
    if (hoveredIndex !== null && hoveredIndex >= turns.length) hoveredIndex = turns.length ? turns.length - 1 : null;

    const hasRoom = shell.clientWidth >= CHAT_TURN_NAVIGATOR_MIN_WIDTH;
    shell.dataset.navigatorCompact = String(shouldUseCompactNavigator(shell.clientWidth, getRootFontSize()));
    const hasScrollableTurns = turns.length >= 2 && messageContainer.scrollHeight > messageContainer.clientHeight + 1;
    const visible = hasRoom && hasScrollableTurns;
    shell.dataset.navigatorVisible = String(visible);

    if (!visible) {
      hoveredIndex = null;
      markerPositions = [];
      maskBounds = undefined;
      return;
    }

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
    hoveredIndex = index;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (shell.dataset.navigatorVisible !== 'true') return;
    pointerInside = true;
    const rect = rail.getBoundingClientRect();
    const targetIndex = getMarkerHitIndex(markerPositions, event.clientY - rect.top);
    if (targetIndex >= 0 && targetIndex === suppressedPointerIndex) return;
    if (targetIndex >= 0) suppressedPointerIndex = null;
    if (targetIndex >= 0) {
      showIndex(targetIndex);
    } else {
      hoveredIndex = null;
    }
  };
  const onPointerLeave = () => {
    pointerInside = false;
    suppressedPointerIndex = null;
    if (keyboardFocused) return;
    hoveredIndex = null;
  };
  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || shell.dataset.navigatorVisible !== 'true') return;
    event.preventDefault();
    const rect = rail.getBoundingClientRect();
    const targetIndex = getMarkerHitIndex(markerPositions, event.clientY - rect.top);
    if (targetIndex < 0) return;
    jumpToTurn(targetIndex);
    suppressedPointerIndex = targetIndex;
    keyboardFocused = false;
    hoveredIndex = null;
    rail.blur();
  };
  const onFocus = () => {
    keyboardFocused = true;
    if (suppressedPointerIndex !== null) return;
    showIndex(activeIndex >= 0 ? activeIndex : 0);
  };
  const onBlur = () => {
    keyboardFocused = false;
    if (pointerInside) return;
    hoveredIndex = null;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!turns.length) return;
    suppressedPointerIndex = null;
    let nextIndex = hoveredIndex ?? Math.max(0, activeIndex);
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
  data-expanded={String(hoveredIndex !== null)}
  style:--chat-turn-navigator-mask-top={maskBounds ? maskBounds.top + 'px' : undefined}
  style:--chat-turn-navigator-mask-height={maskBounds ? maskBounds.height + 'px' : undefined}
  onpointermove={onPointerMove}
  onpointerleave={onPointerLeave}
  onpointerdown={onPointerDown}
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
        style:width={(hoveredIndex === null ? 8 : getHoverMarkerWidth(index, hoveredIndex)) + 'px'}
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
