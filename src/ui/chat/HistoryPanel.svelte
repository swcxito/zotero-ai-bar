<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { fly } from 'svelte/transition';
  import type { HistoryItem, HistoryProps, HistoryState } from './contract';

  const { initial, subscribe, contentUrl, t, close, activate, rename, toggleFavorite, remove }: HistoryProps = $props();
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  let history = $state.raw(untrack(() => initial));
  let favorites = $state(false);
  let items = $derived(favorites ? history.items.filter((item) => item.favorite) : history.items);
  let editing = $state<string>();
  let draft = $state('');
  let field = $state<HTMLInputElement>();
  let pending = $state<string>();
  let confirmation: HTMLButtonElement | undefined;
  let width = $state(72);

  onMount(() => subscribe(update));
  function previewText(raw: string) {
    return raw
      .replace(/<[^>]+>/g, ' ')
      .replace(/[`*_>#~-]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }
  function update(next: HistoryState) {
    pending = undefined;
    confirmation = undefined;
    if (next.busy || !next.items.some((item) => item.id === editing)) editing = undefined;
    history = next;
  }

  async function edit(item: HistoryItem) {
    editing = item.id;
    draft = item.title;
    await tick();
    if (editing !== item.id) return;
    field?.focus();
    field?.select();
  }

  function finish(save: boolean) {
    const id = editing;
    editing = undefined;
    if (save && id && draft.trim()) rename(id, draft);
  }

  async function requestDelete(id: string, button: HTMLButtonElement) {
    if (pending === id) {
      pending = undefined;
      confirmation = undefined;
      remove(id);
      return;
    }
    width = 72;
    pending = id;
    confirmation = button;
    await tick();
    if (confirmation === button) width = Math.max(72, Math.ceil(button.scrollWidth) + 2);
  }

  // The first click elsewhere only dismisses the destructive action.
  onMount(() => {
    function dismiss(event: MouseEvent) {
      if (!confirmation || event.composedPath().includes(confirmation)) return;
      event.preventDefault();
      event.stopPropagation();
      pending = undefined;
      confirmation = undefined;
    }
    document.addEventListener('click', dismiss, true);
    return () => document.removeEventListener('click', dismiss, true);
  });

  function star(id: string, button: HTMLButtonElement) {
    toggleFavorite(id);
    if (!favorites && !reduced.matches) {
      button.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.28) rotate(12deg)' }, { transform: 'scale(1)' }], { duration: 160 });
    }
  }
  const icon = (name: string) => 'url("' + contentUrl + 'icons/' + name + '.svg")';
</script>

<div class="zaibar-history-panel">
  <div class="toolbar">
    <button
      class="icon"
      type="button"
      title={t('history-back')}
      aria-label={t('history-back')}
      disabled={history.busy}
      style:background-image={icon('arrow-left')}
      onclick={close}
    ></button>
    <strong>{t('history-title')}</strong>
    <button type="button" aria-pressed={!favorites} disabled={history.busy} onclick={() => (favorites = false)}>{t('history-filter-all')}</button>
    <button type="button" aria-pressed={favorites} disabled={history.busy} onclick={() => (favorites = true)}>{t('history-filter-favorite')}</button>
  </div>
  {#key favorites}
    <div class="list" in:fly={{ y: 4, duration: reduced.matches ? 0 : 140 }}>
      {#each items as item (item.id)}
        {@const preview = previewText(item.preview)}
        {@const confirming = pending === item.id}
        {@const starLabel = t(item.favorite ? 'history-unfavorite' : 'history-favorite')}
        {@const deleteLabel = t(confirming ? 'history-delete-confirm' : 'history-delete')}
        <div
          class="row"
          data-conversation-id={item.id}
          data-current={String(item.id === history.currentId)}
          data-confirm-delete={confirming ? 'true' : undefined}
          style:--confirm-width={confirming ? width + 'px' : '28px'}
          out:fly={{ y: -4, duration: reduced.matches ? 0 : 140 }}
        >
          <button
            type="button"
            class="icon star"
            aria-pressed={item.favorite}
            title={starLabel}
            aria-label={starLabel}
            disabled={history.busy}
            style:background-image={icon(item.favorite ? 'star-filled' : 'star')}
            onclick={(event) => star(item.id, event.currentTarget)}
          ></button>
          {#if editing === item.id}
            <input
              type="text"
              aria-label={t('history-rename')}
              maxlength="120"
              bind:this={field}
              bind:value={draft}
              onblur={() => finish(true)}
              onkeydown={(event) => {
                event.stopPropagation();
                if (event.isComposing) return;
                if (event.key === 'Enter') finish(true);
                if (event.key === 'Escape') finish(false);
              }}
            />
          {:else}
            <button type="button" class="open" disabled={history.busy} onclick={() => activate(item.id)}>
              <span>{item.title || t('history-default-title')}</span>
              <small>{date.format(item.lastMessageAt)}{preview ? ' · ' + preview : ''}</small>
            </button>
          {/if}
          <button
            type="button"
            class="icon"
            title={t('history-rename')}
            aria-label={t('history-rename')}
            disabled={history.busy}
            style:background-image={icon('pencil')}
            onclick={() => edit(item)}
          ></button>
          <button
            type="button"
            class="icon delete"
            title={deleteLabel}
            aria-label={deleteLabel}
            aria-expanded={confirming}
            disabled={history.busy}
            onclick={(event) => requestDelete(item.id, event.currentTarget)}>{confirming ? deleteLabel : ''}</button
          >
        </div>
      {:else}
        <div class="empty">{t(favorites ? 'history-empty-favorite' : 'history-empty')}</div>
      {/each}
    </div>
  {/key}
</div>

<style>
  .zaibar-history-panel,
  .list {
    display: flex;
    flex: 1;
    min-width: 0;
    width: 100%;
    min-height: 0;
    flex-direction: column;
    overflow: hidden;
    box-sizing: border-box;
  }
  .zaibar-history-panel {
    padding: 8px;
  }
  .toolbar {
    display: flex;
    align-items: center;
    min-width: 0;
    min-height: 32px;
    gap: 4px;
    margin-bottom: 8px;
  }
  strong {
    margin-inline-end: auto;
    line-height: 1.2;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .list {
    gap: 5px;
    padding-bottom: 4px;
    overflow-y: auto;
  }
  .empty {
    padding: 36px 12px;
    text-align: center;
    color: var(--za-muted, currentColor);
  }
  button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: var(--za-small-radius, 7px);
    height: auto;
    min-height: 0;
    max-height: none;
    padding: 5px 9px;
    margin: 0;
    font: inherit;
    cursor: pointer;
    color: var(--za-text, currentColor);
    background: transparent;
    box-sizing: border-box;
    min-width: 0;
  }
  button:disabled {
    opacity: 0.5;
    cursor: default;
  }
  .toolbar button:hover:not(:disabled) {
    background-color: var(--za-soft, rgba(127, 127, 127, 0.14));
    color: var(--za-accent-soft-ink, currentColor);
  }
  .toolbar button[aria-pressed='true'] {
    background-color: var(--za-accent-soft, rgba(127, 127, 127, 0.18));
    color: var(--za-accent-soft-ink, currentColor);
  }
  .row[data-current='true'] {
    background: var(--za-accent-soft, rgba(127, 127, 127, 0.18));
  }
  .icon {
    width: 28px;
    height: 28px;
    padding: 6px;
    flex: none;
    line-height: 0;
    background-position: center;
    background-repeat: no-repeat;
    background-size: 16px 16px;
    -moz-context-properties: fill, stroke;
    fill: currentColor;
    stroke: currentColor;
  }
  .row {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr) 28px var(--confirm-width);
    align-items: center;
    flex: none;
    min-width: 0;
    width: 100%;
    box-sizing: border-box;
    gap: 4px;
    padding: 6px 6px;
    border: 1px solid var(--za-line, #d9dfe3);
    border-radius: var(--za-small-radius, 9px);
  }
  .star {
    color: var(--za-muted, currentColor);
  }
  .star[aria-pressed='true'] {
    color: var(--za-accent, #e11d48);
  }
  .open {
    display: block;
    width: 100%;
    color: inherit;
    text-align: start;
    padding: 1px 3px;
  }
  .open span,
  small {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .open span {
    font-weight: 600;
    line-height: 1.3;
  }
  small {
    font-size: 11px;
    line-height: 1.25;
    color: var(--za-muted, currentColor);
    margin-top: 2px;
  }
  input {
    width: 100%;
    min-width: 0;
    max-height: none;
    box-sizing: border-box;
    border: 1px solid var(--za-control-line, #d9dfe3);
    border-radius: var(--za-small-radius, 5px);
    padding: 4px 6px;
    background: var(--za-raised, #fff);
    color: var(--za-text, inherit);
  }
  .delete {
    width: 100%;
    background-image: url('chrome://zotero/skin/16/universal/empty-trash.svg');
  }
  .delete[aria-expanded='true'] {
    padding: 5px 10px;
    overflow: hidden;
    white-space: nowrap;
    font-size: 12px;
    font-weight: 600;
    line-height: 1;
    color: var(--za-danger-ink, #fff);
    background: var(--za-danger, #be123c);
  }
  @media (prefers-reduced-motion: no-preference) {
    .row {
      transition: grid-template-columns 180ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .delete {
      transition:
        background-color 180ms,
        color 180ms,
        padding 180ms;
    }
  }
</style>
