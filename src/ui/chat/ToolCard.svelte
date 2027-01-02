<script module lang="ts">
  const ICON_MAP: Record<string, string> = {
    grep: 'TextSearch',
    read: 'LayoutList',
    get_selected_items: 'CatalogCard',
    get_items: 'CatalogCard',
    get_figure: 'Figures',
    glob: 'FolderOpen',
    tree: 'Tree',
    search_papers: 'DatabaseSearch',
    web_search: 'Earth',
    google_search: 'Earth',
    add_paper: 'FilePlus',
    ask_user: 'CircleQuestion',
    translate: 'Translate',
    capture_page: 'Crop',
    thinking: 'Brain',
  };
</script>

<script lang="ts">
  import type { ToolDetails } from './contract';
  import type { WindowServices } from '../shared/contract';
  import type { FluentMessageId } from '../../../typings/i10n';
  import Icon from '../shared/Icon.svelte';
  import { syncInert } from '../shared/syncInert';
  import { TOOL_TEXT_INITIAL_CHARS, TOOL_TEXT_STEP_CHARS, sliceToolText, type SlicedToolText } from '../../utils/toolCardDisplay';
  import { flushSync, onDestroy } from 'svelte';

  let {
    name,
    icon,
    label,
    t,
    running = false,
    iconRunning,
    titleShimmer,
    openPage,
    summary,
    details,
    expanded = $bindable(false),
    isReasoning = false,
    onToggle,
    resolvePayload,
    copyText,
    openImage,
    onElement,
  }: {
    name: string;
    icon?: string;
    label?: string;
    t?: WindowServices['t'];
    running?: boolean;
    iconRunning?: boolean;
    titleShimmer?: boolean;
    openPage?: (id: number, page: number) => void;
    summary: string;
    details: ToolDetails;
    expanded?: boolean;
    isReasoning?: boolean;
    onToggle?: (next: boolean) => void;
    resolvePayload?: (payloadRef: string) => string | undefined;
    copyText?: (text: string) => boolean;
    openImage?: (anchor: HTMLElement, images: string[], index: number) => void;
    onElement?: (el: HTMLElement) => void;
  } = $props();

  const resolvedIcon = $derived(icon || ICON_MAP[name] || 'Wrench');
  const iconAnimating = $derived(iconRunning ?? running);
  const titleShimmering = $derived(titleShimmer ?? running);
  const headerSummary = $derived.by(() => {
    if (!running && !expanded && typeof details === 'object' && details.kind === 'figures') {
      const caption = details.caption?.replace(/\s+/g, ' ').trim();
      if (caption) return caption;
    }
    return summary;
  });

  let rootEl = $state<HTMLElement>();
  let detailsEl = $state<HTMLElement>();
  let closing = $state(false);
  const contentMounted = $derived(expanded || closing);
  let visibleLimit = $state(TOOL_TEXT_INITIAL_CHARS);
  let copied = $state(false);
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  let collapseTimer: ReturnType<typeof setTimeout> | undefined;

  function clearCopyTimer() {
    if (copyTimer !== undefined) {
      clearTimeout(copyTimer);
      copyTimer = undefined;
    }
  }

  function clearCollapseTimer() {
    if (collapseTimer !== undefined) {
      clearTimeout(collapseTimer);
      collapseTimer = undefined;
    }
  }

  onDestroy(() => {
    clearCopyTimer();
    clearCollapseTimer();
  });

  function resetChunkState() {
    visibleLimit = TOOL_TEXT_INITIAL_CHARS;
    copied = false;
    clearCopyTimer();
  }

  function finishCollapse() {
    clearCollapseTimer();
    closing = false;
    if (!expanded) resetChunkState();
  }

  function hasGridTransition(): boolean {
    if (!detailsEl) return false;
    const style = detailsEl.ownerDocument.defaultView?.getComputedStyle(detailsEl);
    if (!style || style.display !== 'grid') return false;
    const duration = Number.parseFloat(style.transitionDuration || '0');
    return Number.isFinite(duration) && duration > 0;
  }

  function handleDetailsTransitionEnd(event: TransitionEvent) {
    if (event.target !== event.currentTarget || event.propertyName !== 'grid-template-rows') return;
    if (!expanded) finishCollapse();
  }

  $effect(() => {
    if (expanded) {
      clearCollapseTimer();
      closing = false;
    } else if (!closing) {
      resetChunkState();
    }
  });

  function report(el: HTMLElement) {
    rootEl = el;
    onElement?.(el);
  }

  function handleToggle() {
    const next = !expanded;
    if (next) {
      clearCollapseTimer();
      closing = false;
    } else if (hasGridTransition()) {
      clearCollapseTimer();
      closing = true;
      collapseTimer = setTimeout(() => {
        collapseTimer = undefined;
        finishCollapse();
      }, 260);
    } else {
      closing = false;
      resetChunkState();
    }
    if (onToggle) {
      onToggle(next);
    } else {
      flushSync(() => (expanded = next));
    }
  }

  function loadMore() {
    flushSync(() => {
      visibleLimit += TOOL_TEXT_STEP_CHARS;
    });
  }

  function handleCopyAll(text: string) {
    if (!copyText?.(text)) return;
    copied = true;
    clearCopyTimer();
    copyTimer = setTimeout(() => {
      copied = false;
      copyTimer = undefined;
    }, 1500);
  }

  function labelOr(key: FluentMessageId, fallback: string, args?: Record<string, string | number>): string {
    if (!t) return fallback;
    const translated = args ? t(key, { args }) : t(key);
    return translated && translated !== key ? translated : fallback;
  }

  // Lazy-resolve deferred heavy tool payloads only while expanded (or closing
  // during the collapse transition), and bound rendered characters per step.
  const fullPlainText = $derived(
    typeof details === 'string'
      ? details
      : typeof details === 'object' && details.kind === 'deferred-text'
        ? contentMounted
          ? (resolvePayload?.(details.payloadRef) ?? details.preview)
          : ''
        : ''
  );

  const slicedPlainText = $derived(fullPlainText ? sliceToolText(fullPlainText, visibleLimit) : undefined);

  const fullGrepResults = $derived(
    typeof details === 'object' && details.kind === 'grep'
      ? details.results !== undefined
        ? details.results
        : contentMounted && details.payloadRef
          ? (resolvePayload?.(details.payloadRef) ?? '')
          : ''
      : ''
  );

  const slicedGrepResults = $derived(fullGrepResults ? sliceToolText(fullGrepResults, visibleLimit) : undefined);

  const resolvedImageSrc = $derived(
    contentMounted && typeof details === 'object' && details.kind === 'image'
      ? details.src || (details.payloadRef ? resolvePayload?.(details.payloadRef) : undefined)
      : undefined
  );

  function reasoning(target: HTMLElement, text: string) {
    const node = target.ownerDocument.createTextNode(text);
    target.replaceChildren(node);
    return {
      update(next: string) {
        if (next.length > node.length && next.startsWith(node.data)) {
          node.appendData(next.slice(node.length));
        } else if (next !== node.data) {
          node.data = next;
        }
        const panel = target.closest('.tool-call-details-viewport') ?? target.closest('.tool-call-details');
        if (panel) panel.scrollTop = panel.scrollHeight;
      },
    };
  }
</script>

{#snippet truncationBar(sliced: SlicedToolText, fullText: string)}
  {#if expanded && sliced.truncated}
    <div
      data-zaibar-copy-ignore=""
      class="tool-call-truncation-bar mt-2 flex flex-wrap items-center gap-2 border-t border-skin-line pt-2 font-sans text-xs text-skin-muted"
    >
      <span>
        {labelOr('tool-call-showing-chars', `Showing ${sliced.shown.toLocaleString()} / ${sliced.total.toLocaleString()} chars`, {
          shown: sliced.shown.toLocaleString(),
          total: sliced.total.toLocaleString(),
        })}
      </span>
      <button
        type="button"
        class="tool-call-load-more cursor-pointer rounded-skin-sm bg-skin-soft px-2 py-0.5 text-skin-accent-soft-ink hover:underline"
        onclick={loadMore}
      >
        {labelOr('tool-call-load-more', 'Load more')}
      </button>
      {#if copyText}
        <button
          type="button"
          class="tool-call-copy-all cursor-pointer rounded-skin-sm bg-skin-soft px-2 py-0.5 text-skin-muted hover:text-skin-base"
          onclick={() => handleCopyAll(fullText)}
        >
          {copied ? labelOr('chat-selection-copy-copied', 'Copied') : labelOr('tool-call-copy-all', 'Copy all')}
        </button>
      {/if}
    </div>
  {/if}
{/snippet}

<div
  use:report
  data-running={running ? 'true' : undefined}
  class={[
    'tool-call-box my-2 w-full overflow-hidden rounded-skin-sm border border-skin-control bg-skin-surface text-skin-base',
    isReasoning && 'chat-reasoning',
  ]}
>
  <button
    type="button"
    class="tool-call-header flex w-full cursor-pointer select-none items-center gap-2 p-2 text-left"
    aria-expanded={expanded}
    onclick={handleToggle}
  >
    <span
      class="tool-call-icon flex size-5 shrink-0 items-center justify-center"
      aria-busy={running}
      data-anim-running={iconAnimating ? 'true' : 'false'}
    >
      <Icon name={resolvedIcon} size={1} />
    </span>
    <span class="tool-call-name shrink-0 text-xs font-semibold leading-none text-skin-base" data-title-shimmer={titleShimmering ? 'true' : undefined}
      >{label || name}</span
    >
    <span
      class="tool-call-summary truncate text-xs leading-none text-skin-muted"
      title={!running && !expanded && typeof details === 'object' && details.kind === 'figures' ? headerSummary : undefined}>{headerSummary}</span
    >
    <span
      class="tool-call-chevron ml-auto flex shrink-0 items-center justify-center text-skin-muted transition-transform duration-200"
      class:rotate-180={expanded}><Icon name="Chevron" /></span
    >
  </button>
  <div
    bind:this={detailsEl}
    use:syncInert={!expanded}
    ontransitionend={handleDetailsTransitionEnd}
    class={['tool-call-details', expanded ? 'is-expanded' : 'max-h-0']}
  >
    <div class={['tool-call-details-viewport max-h-[32rem]', expanded ? 'overflow-y-auto overflow-x-hidden' : 'overflow-hidden']}>
      <div class="tool-call-details-inner p-2 font-mono text-xs text-skin-base">
        {#if typeof details === 'string' || details.kind === 'deferred-text'}
          {#if slicedPlainText}
            <div class="whitespace-pre-wrap">{slicedPlainText.visible}</div>
            {@render truncationBar(slicedPlainText, fullPlainText)}
          {/if}
        {:else if details.kind === 'reasoning'}
          <div class="chat-reasoning-text whitespace-pre-wrap" use:reasoning={details.text}></div>
        {:else if details.kind === 'grep'}
          <div class="flex flex-col gap-2">
            <div class="flex flex-wrap gap-x-3 gap-y-1.5 border-b border-skin-line pb-2">
              {#each details.params as param}<span class="inline-flex items-center rounded-skin-sm bg-skin-soft px-1.5 text-skin-muted">{param}</span
                >{/each}
            </div>
            {#if slicedGrepResults}
              <div class="whitespace-pre-wrap">{slicedGrepResults.visible}</div>
              {@render truncationBar(slicedGrepResults, fullGrepResults)}
            {/if}
          </div>
        {:else if details.kind === 'figures'}
          {#if contentMounted}
            {@const figure = details}
            {#each figure.pages as page, index}
              {@const src = resolvePayload?.(page.payloadRef)}
              {#if src}
                <button type="button" class="block max-w-full" onclick={(event) => openImage?.(rootEl ?? event.currentTarget, [src], 0)}>
                  <img
                    {src}
                    alt={headerSummary}
                    width={page.width}
                    height={page.height}
                    decoding="async"
                    style:aspect-ratio={page.width && page.height ? `${page.width} / ${page.height}` : undefined}
                    class="h-auto max-h-96 w-auto max-w-full cursor-pointer rounded-skin-sm object-contain"
                  />
                </button>
              {/if}
              <div class="mt-1 flex flex-wrap items-baseline gap-x-1.5">
                {#if figure.title && index === 0}<span>{figure.title}</span>{/if}
                <button class="cursor-pointer underline" type="button" onclick={() => openPage?.(figure.attachmentId, page.pageNumber)}
                  >p. {page.pageNumber}</button
                >
              </div>
            {/each}
            {#if figure.caption}<div class="mt-1 whitespace-pre-wrap">{figure.caption}</div>{/if}
          {/if}
        {:else if details.kind === 'image'}
          {#if resolvedImageSrc}
            <button
              type="button"
              class="block max-w-full"
              onclick={(event) => {
                if (details.open) details.open();
                else if (openImage && resolvedImageSrc) openImage(rootEl ?? event.currentTarget, [resolvedImageSrc], 0);
              }}
            >
              <img
                src={resolvedImageSrc}
                alt={summary}
                width={details.width}
                height={details.height}
                decoding="async"
                style:aspect-ratio={details.width && details.height ? `${details.width} / ${details.height}` : undefined}
                class="h-auto max-h-96 w-auto max-w-full cursor-pointer rounded-skin-sm object-contain"
              />
            </button>
          {/if}
        {:else if details.kind === 'error'}
          <span class="text-skin-danger">{details.message}</span>
        {:else if details.kind === 'answers'}
          <div class="flex flex-col gap-3">
            {#each details.answers as answer}
              <div class="flex flex-col gap-2 border-b border-skin-line pb-3 last:border-0">
                <div class="flex items-center gap-2 font-medium">
                  <span class="shrink-0 text-skin-accent"><Icon name="CircleQuestion" /></span>{answer.question}
                </div>
                <div class="flex items-center gap-2">
                  <span class="shrink-0 text-skin-success"><Icon name="MessageSquare" /></span>{[...answer.selectedOptions, answer.customInput]
                    .filter(Boolean)
                    .join(', ') || '—'}
                </div>
              </div>
            {/each}
          </div>
        {/if}
      </div>
    </div>
  </div>
</div>
