<script lang="ts">
  import { flushSync, onDestroy, tick } from 'svelte';
  import type { ComposerProps, PdfFigure } from './contract';
  import InlineButton from '../shared/InlineButton.svelte';
  import IconButton from '../shared/IconButton.svelte';

  let {
    t,
    scanFigures,
    anchor,
    full,
    insert,
    open = $bindable(false),
  }: Pick<ComposerProps, 't' | 'scanFigures'> & {
    anchor: HTMLButtonElement;
    full: boolean;
    insert: (image?: string, caption?: string) => void;
    open: boolean;
  } = $props();
  let figures = $state.raw<PdfFigure[]>([]);
  const cache = new Map<number, PdfFigure[]>();
  let origin = 1;
  let moreBelow = $state(false);
  let filter = $state(true);
  const visible = $derived(filter ? figures.filter((f) => !f.filtered) : figures);
  const title = $derived(t('figures-title', { args: { count: visible.length } }));
  const hidden = $derived(figures.length - visible.length);
  let list = $state<HTMLDivElement>()!;
  let rows = $state<HTMLDivElement>()!;
  let includeCaption = $state(true);
  let status = $state('');
  let progress = $state('');

  let rendering = $state(false);
  let panel = $state<HTMLElement>();
  let generation = 0;
  function close() {
    generation++;
    open = false;
    rendering = false;
  }
  onDestroy(() => {
    generation++;
  });

  // Keep the same row at the same screen coordinate when earlier pages arrive.
  // Reserve space only while later pages are pending. Once the end is known,
  // let the browser clamp scrollTop to the last real row.
  function updateRows(change: () => void, refilter = false) {
    const top = list.getBoundingClientRect().top;
    const keep = refilter
      ? Array.from(rows.children).find((row, i) => row.getBoundingClientRect().bottom > top && (filter || !visible[i].filtered))
      : rows.firstElementChild;
    const before = keep?.getBoundingClientRect().top;
    flushSync(change);
    if (!visible.length) {
      rows.style.paddingBottom = '';
      return;
    }
    let target = 0;
    if (keep?.isConnected && before !== undefined) {
      target = list.scrollTop + keep.getBoundingClientRect().top - before;
    } else {
      // A cached scan can be reopened after scrolling to a different page.
      const nearest = visible.reduce((a, b) => (Math.abs(a.page - origin) <= Math.abs(b.page - origin) ? a : b));
      target = list.scrollTop + rows.children[visible.indexOf(nearest)].getBoundingClientRect().top - top;
    }
    if (moreBelow) {
      const contentHeight = rows.lastElementChild!.getBoundingClientRect().bottom - rows.getBoundingClientRect().top;
      rows.style.paddingBottom = Math.max(0, Math.ceil(target + list.clientHeight - contentHeight)) + 'px';
    }
    list.scrollTop = target;
  }

  export async function toggle() {
    if (open) return close();
    open = true;
    const current = ++generation;
    figures = [];
    moreBelow = true;
    status = t('figures-loading');
    progress = '';
    await tick();
    if (current !== generation) return;
    panel?.focus();
    let failed = 0;
    try {
      await scanFigures(
        ({ origin: start, moreBelow: pending, scanned, total, failed: errors, figures: next }) => {
          if (current !== generation) return;
          origin = start;
          moreBelow = pending;
          failed = errors;
          status = progress = t('figures-progress', { args: { scanned, total } });
          if (next.length)
            updateRows(() => {
              figures = figures.length && next[0].page < origin ? [...next, ...figures] : [...figures, ...next];
            });
          // A final batch may itself fill the reserved space. Remove the spacer
          // after rendering it so the browser doesn't clamp the scroll twice.
          if (!pending) rows.style.paddingBottom = '';
        },
        () => current !== generation,
        cache
      );
      if (current !== generation) return;
      status = failed ? t('figures-partial', { args: { count: failed } }) : figures.length ? '' : t('figures-empty');
    } catch {
      if (current === generation) {
        moreBelow = false;
        rows.style.paddingBottom = '';
        status = t('figures-error');
      }
    }
  }

  function listen(node: HTMLElement) {
    const doc = node.ownerDocument;
    function outside(event: Event) {
      const path = event.composedPath();
      if (!path.includes(node) && !path.includes(anchor)) close();
    }
    function key(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      close();
      anchor.focus();
    }
    doc.addEventListener('pointerdown', outside, true);
    doc.addEventListener('focusin', outside, true);
    doc.addEventListener('keydown', key, true);
    return {
      destroy() {
        doc.removeEventListener('pointerdown', outside, true);
        doc.removeEventListener('focusin', outside, true);
        doc.removeEventListener('keydown', key, true);
      },
    };
  }

  async function choose(figure: PdfFigure) {
    if (rendering || full) return;
    const current = generation;
    rendering = true;
    try {
      const image = await figure.render();
      if (generation !== current || full) return;
      close();
      insert(image, includeCaption ? figure.caption : undefined);
    } catch {
      if (generation === current) status = t('figures-render-error');
    } finally {
      if (generation === current) rendering = false;
    }
  }
</script>

{#if open}
  <div
    bind:this={panel}
    use:listen
    tabindex="-1"
    role="dialog"
    aria-label={title}
    data-scanning={moreBelow}
    class="figure-picker absolute bottom-full left-0 z-[10001] mb-2 flex w-full max-w-lg flex-col overflow-hidden rounded-skin border border-skin-control bg-skin-raised text-xs text-skin-base outline-none"
  >
    <div class="figure-header flex shrink-0 flex-wrap items-center gap-2 border-b border-skin-control px-2 py-2 text-skin-muted">
      <strong class="mr-auto whitespace-nowrap text-skin-base">{title}</strong>
      <label class="flex cursor-pointer items-center gap-1">
        <input type="checkbox" bind:checked={includeCaption} disabled={rendering || full} />
        {t('figures-with-caption')}
      </label>
      <label class="flex cursor-pointer items-center gap-1" title={t('figures-filter-hint')}>
        <input
          class="figure-filter"
          type="checkbox"
          checked={filter}
          disabled={rendering}
          onchange={(event) => {
            const enabled = event.currentTarget.checked;
            updateRows(() => (filter = enabled), true);
          }}
        />
        {t('figures-filter')}
      </label>
      <IconButton
        name="Close"
        label={t('chat-image-close')}
        class="flex h-5 w-5 shrink-0 items-center justify-center rounded-skin-sm hover:bg-skin-soft"
        onclick={() => {
          close();
          anchor.focus();
        }}
      />
    </div>
    <div bind:this={list} class="figure-list min-h-0 flex-auto overflow-y-auto overscroll-contain">
      <div bind:this={rows}>
        {#each visible as figure, index (figure)}
          {@const page = t('figures-page', { args: { page: figure.page } })}
          <div
            class="figure-row relative flex items-center gap-3 px-3 py-2 transition-colors focus-within:bg-skin-soft hover:bg-skin-soft"
            data-page={figure.page}
          >
            <button
              type="button"
              disabled={full || rendering}
              class="figure-insert w-2/5 shrink-0 cursor-pointer border-0 bg-transparent p-0 disabled:cursor-default"
              aria-label={t('figures-insert') + ' ' + (index + 1) + ' · ' + page}
              onclick={() => choose(figure)}
            >
              <img class="h-24 w-full object-contain" src={figure.thumbnail} alt={page} loading="lazy" />
            </button>
            <div class="figure-info flex min-w-0 flex-1 flex-col items-start justify-center gap-1">
              <div class="font-semibold text-skin-muted">{page}</div>
              {#if figure.caption}
                <p class="m-0 whitespace-pre-wrap break-words leading-relaxed">{figure.caption}</p>
                <InlineButton
                  label={t('figures-caption')}
                  class="figure-caption relative z-10 inline-flex cursor-pointer items-center gap-1 py-1 text-skin-accent-soft-ink hover:underline"
                  disabled={rendering}
                  onclick={() => {
                    close();
                    insert(undefined, figure.caption);
                  }}
                />
              {/if}
            </div>
          </div>
        {/each}
      </div>
    </div>
    <div class="figure-status shrink-0 px-3 py-2 text-skin-muted" role="status">
      {rendering
        ? t('figures-rendering')
        : full
          ? t('input-screenshot-full-tooltip')
          : status || (hidden ? t('figures-filtered', { args: { count: hidden } }) : progress)}
    </div>
  </div>
{/if}

<style>
  .figure-picker {
    container-type: inline-size;
    height: min(52vh, 460px);
    box-shadow: var(--za-popup-shadow, 0 8px 24px rgba(0, 0, 0, 0.16));
  }
  .figure-list {
    overflow-anchor: none;
    scrollbar-gutter: stable;
  }
  /* Extend the image button across the row, with the separate caption action above it. */
  .figure-insert::after {
    content: '';
    position: absolute;
    inset: 0;
  }
  .figure-row {
    border-bottom: 1px solid var(--za-line, #ddd);
  }
  .figure-info {
    overflow-wrap: anywhere;
  }
  .figure-header label {
    white-space: nowrap;
  }
  @container (max-width: 304px) {
    .figure-header {
      gap: 4px;
      padding-inline: 5px;
      font-size: 11px;
    }
    .figure-header label {
      gap: 2px;
    }
  }
  .figure-picker input {
    margin: 0;
    width: 12px;
    height: 12px;
    accent-color: var(--za-accent);
  }
  .figure-status {
    min-height: 2rem;
  }
</style>
