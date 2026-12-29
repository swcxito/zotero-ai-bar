<script lang="ts">
  import { tick } from 'svelte';
  import { cubicOut } from 'svelte/easing';
  import Icon from '../shared/Icon.svelte';
  import type { ComposerProps, ReferenceHint } from './contract';

  const {
    hints,
    t,
    changeReference,
    onHeight,
  }: Pick<ComposerProps, 't' | 'changeReference'> & {
    hints: ReferenceHint[];
    onHeight?: (height: number) => void;
  } = $props();
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let editing = $state<string>();
  let draft = $state('');
  let field = $state<HTMLTextAreaElement>();

  $effect(() => {
    if (editing && !hints.some((entry) => entry.key === editing)) editing = undefined;
  });

  async function edit(entry: ReferenceHint) {
    if (editing === entry.key) return;
    draft = entry.comment ?? '';
    editing = entry.key;
    await tick();
    field?.focus({ preventScroll: true });
    field?.setSelectionRange(draft.length, draft.length);
  }

  function finish(key: string, confirm: boolean) {
    editing = undefined;
    if (confirm) changeReference(key, draft);
  }

  // Collapse the occupied space and fade the contents on the same timeline.
  // The wrappers have no padding so they can reach zero height without a snap.
  function collapse(node: HTMLElement, { duration = 220 } = {}) {
    const height = node.getBoundingClientRect().height;
    return {
      duration: reduced.matches ? 0 : duration,
      easing: cubicOut,
      css: (t: number) => `height:${height * t}px; opacity:${t}; overflow:hidden;`,
    };
  }

  // Keep the excerpt wrapped through the editor's outro. Switching back to
  // nowrap at the start of the collapse would drop multiple lines at once.
  function wrapExcerpt(editor: HTMLElement) {
    const row = editor.parentElement!;
    row.classList.add('wrap-excerpt');
    return { destroy: () => row.classList.remove('wrap-excerpt') };
  }

  function measure(list: HTMLElement) {
    const parent = list.closest<HTMLElement>('.input-area')!;
    const observer = new list.ownerDocument.defaultView!.ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.target === list) {
          // Mirror the animated height before paint. A second transition would
          // lag behind the rows and move the input while they collapse.
          parent.style.setProperty('--hint-height', entry.contentRect.height + 'px');
          onHeight?.(entry.contentRect.height);
        } else {
          const row = entry.target as HTMLElement;
          const bottom = row.offsetTop + row.offsetHeight;
          if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
        }
      }
    });
    observer.observe(list);
    // Follow the growing edge only when adding a row or opening its editor.
    // Deleting the last row must not start another scroll animation.
    function track(event: Event) {
      const target = event.target as HTMLElement;
      const row = target.classList.contains('editor') ? target.parentElement : target;
      if (!row?.classList.contains('selection-hint-bar')) return;
      if (event.type === 'introstart') {
        if (target !== row || !row.nextElementSibling) observer.observe(row);
      } else observer.unobserve(row);
    }
    const events = ['introstart', 'introend', 'outrostart'];
    for (const type of events) list.addEventListener(type, track, true);
    return {
      destroy() {
        observer.disconnect();
        for (const type of events) list.removeEventListener(type, track, true);
      },
    };
  }
</script>

<div class="selection-hint-slot" data-open={String(!!hints.length)}>
  <div class="hint-list relative bg-skin-soft" use:measure>
    {#each hints as hint (hint.key)}
      {@const active = editing === hint.key}
      <div
        class="selection-hint-bar relative w-full select-none text-xs text-skin-muted"
        class:editing={active}
        transition:collapse={{ duration: 180 }}
      >
        <button
          type="button"
          class="summary flex w-full items-start gap-1 text-left"
          aria-label={t('input-reference-edit') + ' · ' + hint.text}
          aria-expanded={active}
          title={hint.text + (hint.comment ? '\n' + hint.comment : '')}
          onclick={() => edit(hint)}
        >
          <span class="quote-icon flex shrink-0 items-center opacity-70"><Icon name="Quote" /></span>
          <span class="min-w-0 flex-1">
            <span class="selection-hint-text block">“{hint.text.replace(/\s+/g, ' ').trim()}”</span>
            {#if hint.comment && !active}
              <span class="block" transition:collapse>
                <span class="comment text-skin-base">{hint.comment}</span>
              </span>
            {/if}
          </span>
        </button>
        {#if active}
          <div class="editor" transition:collapse use:wrapExcerpt>
            <textarea
              bind:this={field}
              bind:value={draft}
              rows="2"
              contenteditable="true"
              aria-label={t('input-reference-edit')}
              placeholder={t('reader-bar-comment-placeholder')}
              onkeydown={(event) => {
                if (event.isComposing || (event.key !== 'Escape' && (event.key !== 'Enter' || event.shiftKey))) return;
                event.preventDefault();
                event.stopPropagation();
                finish(hint.key, event.key === 'Enter');
              }}
            ></textarea>
          </div>
        {/if}
        {#if active}
          <button
            type="button"
            class="confirm"
            title={t('input-reference-confirm')}
            aria-label={t('input-reference-confirm')}
            onclick={() => finish(hint.key, true)}><Icon name="Check" /></button
          >
        {:else}
          <button
            type="button"
            class="remove"
            title={t('input-reference-remove')}
            aria-label={t('input-reference-remove')}
            onclick={() => changeReference(hint.key)}><Icon name="Close" size={0.95} /></button
          >
        {/if}
      </div>
    {/each}
  </div>
</div>

<style>
  .hint-list {
    max-height: min(28vh, 168px);
    overflow-x: hidden;
    overflow-y: auto;
    overflow-anchor: none;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }

  .selection-hint-bar {
    transition:
      background-color 150ms ease,
      color 150ms ease;
  }

  .selection-hint-bar:is(:hover, :focus-within, .editing) {
    background-color: color-mix(in srgb, var(--za-accent) 13%, var(--za-soft));
    color: var(--za-text);
  }

  button {
    background: none;
    border: none;
    color: inherit;
    padding: 0;
    font: inherit;
  }

  .summary {
    padding: 4px 28px 4px 8px;
    min-width: 0;
    line-height: 16px;
    cursor: text;
    text-align: left;
  }

  .quote-icon {
    height: 16px;
    width: 1rem;
    justify-content: center;
    transition:
      color 150ms ease,
      opacity 150ms ease;
  }

  .selection-hint-bar:is(:hover, .editing) .quote-icon {
    color: var(--za-accent-soft-ink);
    opacity: 1;
  }

  .selection-hint-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-height: 16px;
    transition: max-height 200ms cubic-bezier(0.33, 1, 0.68, 1);
  }

  .editing .selection-hint-text {
    max-height: 48px;
  }

  .selection-hint-bar:global(.wrap-excerpt) .selection-hint-text {
    white-space: normal;
    overflow-wrap: anywhere;
    overflow-y: auto;
    scrollbar-width: thin;
  }

  .comment {
    display: -webkit-box;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    overflow: hidden;
    padding-top: 1px;
    font-size: var(--zaibar-chat-aux-font-size, 11px);
  }

  .editor {
    overflow: hidden;
  }

  textarea {
    display: block;
    background: transparent;
    color: var(--za-text);
    margin: 0 0 4px calc(8px + 1.25rem);
    width: calc(100% - 36px - 1.25rem);
    line-height: 1.4;
    padding: 0;
    border: 0;
    outline: 0;
    resize: none;
    user-select: text;
    scrollbar-width: thin;
  }

  .remove,
  .confirm {
    position: absolute;
    right: 4px;
    top: 50%;
    translate: 0 -50%;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: var(--za-small-radius, 4px);
    cursor: pointer;
    color: var(--za-accent-soft-ink);
    transition:
      opacity 140ms ease,
      scale 140ms ease,
      background-color 140ms ease;
  }

  .remove {
    opacity: 0;
    scale: 0.8;
    pointer-events: none;
  }

  .selection-hint-bar:hover .remove,
  .remove:focus-visible {
    opacity: 1;
    scale: 1;
    pointer-events: auto;
  }

  .remove:hover,
  .confirm:hover {
    background: var(--za-accent-soft);
  }

  @media (prefers-reduced-motion: reduce) {
    .selection-hint-bar,
    .selection-hint-text,
    .quote-icon,
    .remove,
    .confirm {
      transition: none;
    }
  }
</style>
