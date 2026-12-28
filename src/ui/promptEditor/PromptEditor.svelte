<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { UserPrompt, UserPromptType } from '../../types';
  import { normalizeUserPromptType, USER_PROMPT_TYPE_HINT_KEYS, USER_PROMPT_TYPE_LABEL_KEYS, USER_PROMPT_TYPES } from '../../utils/userPrompts';
  import InlineButton from '../shared/InlineButton.svelte';
  import IconButton from '../shared/IconButton.svelte';
  import Icon from '../shared/Icon.svelte';
  import SegmentedControl from '../shared/SegmentedControl.svelte';
  import type { PromptEditorProps } from './contract';

  type PromptDraft = UserPrompt & { type: UserPromptType };

  const { initial, t }: PromptEditorProps = $props();
  const prompts = $state(untrack(() => Array.from(initial, (item) => ({ ...item }))));
  const blank: PromptDraft = { id: '', name: '', description: '', prompt: '', type: 'general' };
  let draft = $state<PromptDraft>({ ...blank });
  let draggedId: string | undefined;
  let list: HTMLElement;
  let nameInput: HTMLInputElement;
  const typeOptions = $derived(
    USER_PROMPT_TYPES.map((promptType) => ({
      value: promptType,
      label: t(USER_PROMPT_TYPE_LABEL_KEYS[promptType]),
    }))
  );

  // Only explicit saves commit form edits. List operations take effect immediately.
  export function read() {
    return prompts.map((item) => ({ ...item }));
  }

  function select(item: UserPrompt) {
    draft = { ...item, type: normalizeUserPromptType(item.type) };
  }

  async function add() {
    const item: PromptDraft = { ...blank, id: crypto.randomUUID(), name: t('pref-prompteditor-new') };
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
    item.type = normalizeUserPromptType(draft.type);
    draft = { ...item, type: item.type };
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
      <h2 class="font-skin-title text-xl font-semibold text-skin-base">{t('pref-prompteditor-section-custom')}</h2>
      <ul id="prompt-list" bind:this={list} class="flex max-h-[70vh] flex-col gap-2 overflow-y-auto py-1 pl-0.5 pr-2">
        {#each prompts as item, index (item.id)}
          {@const selected = draft.id === item.id}
          {@const itemType = normalizeUserPromptType(item.type)}
          <li
            class={[
              'prompt-row group flex shrink-0 items-center rounded-skin border bg-skin-surface pr-3 shadow-skin-card transition-all',
              selected ? 'border-skin-accent' : 'border-skin-line hover:border-skin-accent',
            ]}
            data-prompt-id={item.id}
            data-prompt-type={itemType}
            data-index={index}
            data-selected={String(selected)}
            draggable="true"
            ondragstart={(event) => startDrag(event, item.id)}
            ondragover={dragOver}
            ondrop={(event) => drop(event, index)}
            ondragend={() => (draggedId = undefined)}
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-3 rounded-skin-sm p-4 pr-2 text-left text-skin-base"
              aria-pressed={selected}
              onclick={() => select(item)}
            >
              <span class="cursor-grab text-skin-faint" title={t('pref-prompteditor-drag')}><Icon name="Grip" /></span>
              <span class="flex min-w-0 flex-col">
                <span class="flex min-w-0 items-center gap-1.5">
                  <span class="truncate font-medium text-skin-base">{item.name}</span>
                  <span
                    class={[
                      'prompt-type-badge shrink-0 rounded-skin-sm px-1.5 text-xs',
                      itemType === 'general' ? 'bg-skin-soft text-skin-muted' : 'bg-skin-accent-soft text-skin-accent-soft-ink',
                    ]}
                    data-prompt-type={itemType}>{t(USER_PROMPT_TYPE_LABEL_KEYS[itemType])}</span
                  >
                  {#if !item.prompt?.trim()}<span class="prompt-draft-badge shrink-0 rounded-skin-sm bg-skin-soft px-1.5 text-xs text-skin-muted"
                      >{t('pref-prompteditor-draft')}</span
                    >{/if}
                </span>
                <span class="truncate text-sm text-skin-muted">{item.description || t('pref-prompteditor-no-description')}</span>
              </span>
            </button>
            <IconButton
              name="Close"
              label={t('pref-prompteditor-delete')}
              onclick={() => remove(index)}
              class="rounded-skin-sm p-1 text-skin-faint opacity-0 transition-all hover:text-skin-danger focus:opacity-100 group-hover:opacity-100"
            />
          </li>
        {:else}
          <li class="rounded-skin border border-dashed border-skin-line p-4 text-sm text-skin-muted">
            {t('pref-prompteditor-empty-state')}
          </li>
        {/each}
      </ul>
      <div id="prompt-add-button-host" class="pr-2">
        <InlineButton
          label={t('pref-prompteditor-button-add')}
          onclick={add}
          class="flex w-full items-center justify-center gap-2 rounded-skin border-2 border-dashed border-skin-line bg-skin-surface p-4 text-sm font-semibold text-skin-muted transition-all duration-200 ease-out hover:-translate-y-[1px] hover:border-skin-accent hover:bg-skin-accent-soft hover:text-skin-accent-soft-ink active:translate-y-0"
        />
      </div>
    </div>
    <fieldset
      id="prompt-edit-panel"
      disabled={!draft.id}
      class="w-full min-w-0 transition-opacity duration-300 ease-out disabled:opacity-60 md:w-3/5"
    >
      <div class="rounded-skin border border-skin-line bg-skin-surface p-6 shadow-skin-card">
        <h3 class="mb-4 font-skin-title text-lg font-semibold text-skin-base">{t('pref-prompteditor-section-edit')}</h3>

        <div class="mb-4 flex flex-col gap-2">
          <label for="prompt-name-input" class="text-sm font-medium text-skin-muted">{t('pref-prompteditor-name-label')}</label>
          <input
            id="prompt-name-input"
            bind:value={draft.name}
            bind:this={nameInput}
            type="text"
            placeholder={t('pref-prompteditor-name-placeholder')}
            class="rounded-skin-sm border border-skin-line bg-skin-raised px-3 py-2 text-sm text-skin-base transition-all duration-200 ease-out focus:border-skin-accent focus:outline-none"
          />
        </div>

        <div class="mb-4 flex flex-col gap-2">
          <label for="prompt-desc-input" class="text-sm font-medium text-skin-muted">{t('pref-prompteditor-description-label')}</label>
          <input
            id="prompt-desc-input"
            bind:value={draft.description}
            type="text"
            placeholder={t('pref-prompteditor-description-placeholder')}
            class="rounded-skin-sm border border-skin-line bg-skin-raised px-3 py-2 text-sm text-skin-base transition-all duration-200 ease-out focus:border-skin-accent focus:outline-none"
          />
        </div>

        <div class="mb-4 flex flex-col gap-2">
          <span id="prompt-type-label" class="text-sm font-medium text-skin-muted">{t('pref-prompteditor-type-label')}</span>
          <SegmentedControl
            id="prompt-type-group"
            name="prompt-type"
            labelledBy="prompt-type-label"
            options={typeOptions}
            value={draft.type}
            disabled={!draft.id}
            onchange={(next) => (draft.type = next)}
          />
          <p id="prompt-type-hint" class="text-xs text-skin-muted">{t(USER_PROMPT_TYPE_HINT_KEYS[draft.type])}</p>
        </div>

        <div class="mb-4 flex flex-col gap-2">
          <label for="prompt-content-input" class="text-sm font-medium text-skin-muted">{t('pref-prompteditor-content-label')}</label>
          <textarea
            id="prompt-content-input"
            bind:value={draft.prompt}
            rows="6"
            placeholder={t('pref-prompteditor-content-placeholder')}
            class="resize-y rounded-skin-sm border border-skin-line bg-skin-raised px-3 py-2 text-sm text-skin-base transition-all duration-200 ease-out focus:border-skin-accent focus:outline-none"
          ></textarea>
          <p class="text-xs text-skin-muted">{t('pref-prompteditor-content-draft-hint')}</p>
        </div>

        <div class="flex justify-end gap-3">
          <button
            type="button"
            id="prompt-cancel-btn"
            onclick={() => (draft = { ...blank })}
            class="rounded-skin-sm px-4 py-2 text-sm font-medium text-skin-muted transition-all duration-200 ease-out hover:-translate-y-[1px] hover:bg-skin-soft hover:text-skin-base active:translate-y-0"
            >{t('pref-prompteditor-button-cancel')}</button
          >
          <button
            type="button"
            id="prompt-save-btn"
            onclick={save}
            class="rounded-skin-sm bg-skin-accent px-4 py-2 text-sm font-medium text-skin-accent-ink shadow-skin-card transition-all duration-200 ease-out hover:-translate-y-[1px] hover:bg-skin-accent-hover active:translate-y-0 active:scale-95"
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
      box-shadow: var(--za-card-shadow);
    }
  }
</style>
