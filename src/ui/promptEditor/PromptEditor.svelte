<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { UserPrompt } from '../../types';
  import InlineButton from '../shared/InlineButton.svelte';
  import IconButton from '../shared/IconButton.svelte';
  import Icon from '../shared/Icon.svelte';
  import type { PromptEditorProps } from './contract';

  const { initial, t }: PromptEditorProps = $props();
  const prompts = $state(untrack(() => Array.from(initial, (item) => ({ ...item }))));
  const blank = { id: '', name: '', description: '', prompt: '' };
  let draft = $state<UserPrompt>({ ...blank });
  let draggedId: string | undefined;
  let list: HTMLElement;
  let nameInput: HTMLInputElement;

  // Only explicit saves commit form edits. List operations take effect immediately.
  export function read() {
    return prompts.map((item) => ({ ...item }));
  }

  async function add() {
    const item = { ...blank, id: crypto.randomUUID(), name: t('pref-prompteditor-new') };
    prompts.push(item);
    draft = { ...item };
    await tick();
    list.scrollTop = list.scrollHeight;
    nameInput.select();
  }

  function remove(index: number) {
    if (prompts[index].id === draft.id) draft = { ...blank };
    prompts.splice(index, 1);
  }

  function save() {
    const item = prompts.find((item) => item.id === draft.id);
    if (!item) return;
    item.name = draft.name.trim() || t('pref-prompteditor-untitled');
    item.description = draft.description.trim();
    item.prompt = draft.prompt;
    draft = { ...item };
  }

  function startDrag(event: DragEvent, id: string) {
    draggedId = id;
    if (event.dataTransfer) {
      event.dataTransfer.setData('text/plain', id);
      event.dataTransfer.effectAllowed = 'move';
    }
  }

  function dragOver(event: DragEvent) {
    if (!draggedId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  function drop(event: DragEvent, index: number) {
    if (!draggedId) return;
    event.preventDefault();
    const from = prompts.findIndex((item) => item.id === draggedId);
    draggedId = undefined;
    if (from < 0 || from === index) return;
    const [moved] = prompts.splice(from, 1);
    prompts.splice(index, 0, moved);
  }
</script>

<div class="mx-auto max-w-7xl px-6 py-3 sm:px-8">
  <div class="flex flex-col gap-6 md:flex-row md:items-start">
    <div class="flex w-full min-w-0 flex-col gap-3 md:w-2/5">
      <h2 class="text-xl font-semibold">{t('pref-prompteditor-section-custom')}</h2>
      <ul id="prompt-list" bind:this={list} class="flex max-h-[70vh] flex-col gap-2 overflow-y-auto py-1 pl-0.5 pr-2">
        {#each prompts as item, index (item.id)}
          {@const selected = draft.id === item.id}
          <li
            class={[
              'prompt-row group flex shrink-0 items-center rounded-xl border bg-white pr-3 shadow-sm transition-all dark:bg-zinc-900',
              selected
                ? 'border-rose-400 ring-1 ring-rose-300 dark:border-rose-400 dark:ring-rose-800'
                : 'border-zinc-200 hover:border-rose-400 dark:border-zinc-700 dark:hover:border-rose-400',
            ]}
            data-prompt-id={item.id}
            data-index={index}
            draggable="true"
            ondragstart={(event) => startDrag(event, item.id)}
            ondragover={dragOver}
            ondrop={(event) => drop(event, index)}
            ondragend={() => (draggedId = undefined)}
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-3 p-4 pr-2 text-left"
              aria-pressed={selected}
              onclick={() => (draft = { ...item })}
            >
              <span class="cursor-grab text-zinc-400" title={t('pref-prompteditor-drag')}><Icon name="Grip" /></span>
              <span class="flex min-w-0 flex-col">
                <span class="truncate font-medium">{item.name}</span>
                <span class="truncate text-sm text-zinc-500 dark:text-zinc-400">{item.description || t('pref-prompteditor-no-description')}</span>
              </span>
            </button>
            <IconButton
              name="Close"
              label={t('pref-prompteditor-delete')}
              onclick={() => remove(index)}
              class="p-1 text-zinc-400 opacity-0 transition-all hover:text-red-500 focus:opacity-100 group-hover:opacity-100"
            />
          </li>
        {:else}
          <li class="rounded-xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-500 dark:border-zinc-600 dark:text-zinc-400">
            {t('pref-prompteditor-empty-state')}
          </li>
        {/each}
      </ul>
      <div id="prompt-add-button-host" class="pr-2">
        <InlineButton
          label={t('pref-prompteditor-button-add')}
          onclick={add}
          class="flex w-full items-center justify-center gap-2 rounded-xl border-2 border-dashed border-zinc-300 p-4 text-sm font-semibold text-zinc-500 transition-all duration-200 ease-out hover:-translate-y-[1px] hover:border-zinc-400 hover:text-zinc-700 active:translate-y-0 dark:border-zinc-600 dark:text-zinc-400 dark:hover:border-zinc-500 dark:hover:text-zinc-300"
        />
      </div>
    </div>
    <fieldset
      id="prompt-edit-panel"
      disabled={!draft.id}
      class="w-full min-w-0 transition-opacity duration-300 ease-out disabled:opacity-60 md:w-3/5"
    >
      <div class="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-700 dark:bg-zinc-900">
        <h3 class="mb-4 text-lg font-semibold text-zinc-900 dark:text-zinc-100">{t('pref-prompteditor-section-edit')}</h3>

        <div class="mb-4 flex flex-col gap-2">
          <label for="prompt-name-input" class="text-sm font-medium text-zinc-700 dark:text-zinc-300">{t('pref-prompteditor-name-label')}</label>
          <input
            id="prompt-name-input"
            bind:value={draft.name}
            bind:this={nameInput}
            type="text"
            placeholder={t('pref-prompteditor-name-placeholder')}
            class="rounded-lg border border-zinc-200 bg-transparent px-3 py-2 text-sm text-zinc-900 transition-all duration-200 ease-out focus:border-rose-500 focus:outline-none focus:ring-[3px] focus:ring-rose-500/10 dark:border-zinc-700 dark:text-zinc-100 dark:focus:border-rose-500"
          />
        </div>

        <div class="mb-4 flex flex-col gap-2">
          <label for="prompt-desc-input" class="text-sm font-medium text-zinc-700 dark:text-zinc-300"
            >{t('pref-prompteditor-description-label')}</label
          >
          <input
            id="prompt-desc-input"
            bind:value={draft.description}
            type="text"
            placeholder={t('pref-prompteditor-description-placeholder')}
            class="rounded-lg border border-zinc-200 bg-transparent px-3 py-2 text-sm text-zinc-900 transition-all duration-200 ease-out focus:border-rose-500 focus:outline-none focus:ring-[3px] focus:ring-rose-500/10 dark:border-zinc-700 dark:text-zinc-100 dark:focus:border-rose-500"
          />
        </div>

        <div class="mb-4 flex flex-col gap-2">
          <label for="prompt-content-input" class="text-sm font-medium text-zinc-700 dark:text-zinc-300">{t('pref-prompteditor-content-label')}</label
          >
          <textarea
            id="prompt-content-input"
            bind:value={draft.prompt}
            rows="7"
            placeholder={t('pref-prompteditor-content-placeholder')}
            class="resize-y rounded-lg border border-zinc-200 bg-transparent px-3 py-2 text-sm text-zinc-900 transition-all duration-200 ease-out focus:border-rose-500 focus:outline-none focus:ring-[3px] focus:ring-rose-500/10 dark:border-zinc-700 dark:text-zinc-100 dark:focus:border-rose-500"
          ></textarea>
        </div>

        <div class="flex justify-end gap-3">
          <button
            type="button"
            id="prompt-cancel-btn"
            onclick={() => (draft = { ...blank })}
            class="rounded-lg px-4 py-2 text-sm font-medium text-zinc-600 transition-all duration-200 ease-out hover:-translate-y-[1px] hover:bg-zinc-100 active:translate-y-0 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
            >{t('pref-prompteditor-button-cancel')}</button
          >
          <button
            type="button"
            id="prompt-save-btn"
            onclick={save}
            class="rounded-lg bg-rose-500 px-4 py-2 text-sm font-medium text-white shadow-sm transition-all duration-200 ease-out hover:-translate-y-[1px] hover:bg-rose-400 active:translate-y-0 active:scale-95"
            >{t('pref-prompteditor-button-save')}</button
          >
        </div>
      </div>
    </fieldset>
  </div>
</div>

<style>
  @media (prefers-reduced-motion: no-preference) {
    .prompt-row:hover {
      transform: translateY(-2px);
      box-shadow: 0 4px 12px rgb(0 0 0 / 10%);
    }
  }
</style>
