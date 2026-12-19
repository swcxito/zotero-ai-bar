<script lang="ts">
  import type { DialogProps, ModelRow, Subscription } from './contract';
  import { BUTTON_VARIANTS } from '../../components/buttons/buttonVariants';
  let {
    models,
    t,
    icon,
    edit,
    enableModel,
    subscription,
    apps,
  }: Pick<DialogProps, 't' | 'icon'> & {
    models: ModelRow[];
    edit?: (row?: ModelRow) => void;
    enableModel?: DialogProps['enableModel'];
    subscription?: Subscription;
    apps?: HTMLElement;
  } = $props();
  function attach(host: HTMLElement, node: HTMLElement) {
    host.append(node);
  }
</script>

<div class="model-card-list flex flex-col gap-2" id={subscription ? subscription.key + '-model-list' : undefined} class:px-4={!!edit}>
  {#each models as row (edit ? row : row.id)}
    <div
      data-model-id={row.id}
      class="flex items-center gap-3 rounded-xl bg-zinc-50 p-2 transition-all duration-300 focus-within:ring-2 focus-within:ring-rose-100 hover:ring-2 hover:ring-rose-100 dark:bg-zinc-800 dark:focus-within:ring-rose-900/50 dark:hover:ring-rose-900/50"
    >
      <input
        type="checkbox"
        aria-label={t('model-dialog-model-label') + ': ' + row.name}
        checked={row.enabled}
        onchange={(e) => {
          row.enabled = e.currentTarget.checked;
          if (subscription) enableModel?.(subscription.providerId, row.id, row.enabled);
        }}
        class="mx-1 h-4 w-4 shrink-0 cursor-pointer rounded border-gray-300 bg-white accent-rose-500 dark:border-zinc-600 dark:bg-zinc-800"
      />
      <div class="relative flex min-w-0 flex-1 items-center">
        {#if edit}
          <button
            type="button"
            class="mr-2 inline-flex shrink-0 items-center justify-center rounded-md p-1.5 text-gray-400 transition-all duration-200 hover:bg-white hover:text-rose-400 dark:hover:bg-zinc-700"
            title={t('model-dialog-browse-model')}
            onclick={() => edit?.(row)}
            use:icon={'QuickInput'}
          ></button>
          <button
            type="button"
            class="model-row-name min-w-0 flex-1 truncate text-left text-sm font-semibold hover:underline"
            title={row.name}
            onclick={() => edit?.(row)}>{row.name}</button
          >
        {:else}
          <span class="mr-2 inline-flex shrink-0 items-center justify-center p-1.5" use:icon={row.family ?? 'gpt'}></span>
          <span class="model-row-name min-w-0 flex-1 truncate text-left text-sm font-semibold" title={row.name}>{row.name}</span>
        {/if}
      </div>
      {#if edit}
        <button
          type="button"
          class="inline-flex shrink-0 items-center justify-center rounded-lg p-2 text-gray-300 transition-all duration-200 hover:text-red-500"
          title={t('model-dialog-delete-model')}
          onclick={() => models.splice(models.indexOf(row), 1)}
          use:icon={'Delete'}
        ></button>
      {/if}
    </div>
  {/each}
  <button
    type="button"
    class={BUTTON_VARIANTS.inline.join(' ')}
    disabled={subscription?.busy}
    id={subscription ? subscription.key + '-refresh-models' : undefined}
    onclick={() => (edit ? edit() : subscription?.refresh())}
  >
    <span class="inline-flex" use:icon={edit ? 'Add' : 'Redo'}></span>
    <span class="inline-button-label">{t(edit ? 'model-dialog-add-model' : 'codex-refresh-models')}</span>
  </button>
  {#if apps}<section class="contents" use:attach={apps}></section>{/if}
</div>
