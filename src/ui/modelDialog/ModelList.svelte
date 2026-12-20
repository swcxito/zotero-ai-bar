<script lang="ts">
  import type { DialogProps, ModelRow, Subscription } from './contract';
  import Apps from './Apps.svelte';
  import InlineButton from '../shared/InlineButton.svelte';
  import IconButton from '../shared/IconButton.svelte';
  import Icon from '../shared/Icon.svelte';
  let {
    models,
    t,
    edit,
    enableModel,
    subscription,
  }: Pick<DialogProps, 't'> & {
    models: ModelRow[];
    edit?: (row?: ModelRow) => void;
    enableModel?: DialogProps['enableModel'];
    subscription?: Subscription;
  } = $props();
</script>

<div class="model-card-list flex flex-col gap-2" id={subscription ? subscription.key + '-model-list' : undefined} class:px-4={!!edit}>
  {#each models as row (edit ? row : row.id)}
    <div data-model-id={row.id} class="flex items-center gap-3 rounded-skin-sm bg-skin-raised p-2 transition-all duration-300">
      <input
        type="checkbox"
        aria-label={t('model-dialog-model-label') + ': ' + row.name}
        checked={row.enabled}
        onchange={(e) => {
          row.enabled = e.currentTarget.checked;
          if (subscription) enableModel?.(subscription.providerId, row.id, row.enabled);
        }}
        class="mx-1 h-4 w-4 shrink-0 cursor-pointer rounded border-skin-control bg-skin-surface accent-skin-accent"
      />
      <div class="relative flex min-w-0 flex-1 items-center">
        {#if edit}
          <IconButton
            name="QuickInput"
            class="mr-2 inline-flex shrink-0 items-center justify-center rounded-skin-sm p-1.5 text-skin-muted transition-all duration-200 hover:bg-skin-surface hover:text-skin-accent-soft-ink"
            label={t('model-dialog-browse-model')}
            onclick={() => edit?.(row)}
          />
          <button
            type="button"
            class="model-row-name min-w-0 flex-1 truncate text-left text-sm font-semibold text-skin-base hover:underline"
            title={row.name}
            onclick={() => edit?.(row)}>{row.name}</button
          >
        {:else}
          <span class="mr-2 inline-flex shrink-0 items-center justify-center p-1.5"><Icon name={row.family ?? 'gpt'} /></span>
          <span class="model-row-name min-w-0 flex-1 truncate text-left text-sm font-semibold text-skin-base" title={row.name}>{row.name}</span>
        {/if}
      </div>
      {#if edit}
        <IconButton
          name="Delete"
          class="inline-flex shrink-0 items-center justify-center rounded-skin-sm p-2 text-skin-faint transition-all duration-200 hover:bg-skin-danger-soft hover:text-skin-danger"
          label={t('model-dialog-delete-model')}
          onclick={() => models.splice(models.indexOf(row), 1)}
        />
      {/if}
    </div>
  {/each}
  <InlineButton
    name={edit ? 'Add' : 'Redo'}
    label={t(edit ? 'model-dialog-add-model' : 'codex-refresh-models')}
    disabled={subscription?.busy}
    id={subscription ? subscription.key + '-refresh-models' : undefined}
    onclick={() => (edit ? edit() : subscription?.refresh(subscription.settings.path.trim()))}
  />
  {#if subscription?.apps}<Apps apps={subscription.apps} {t} />{/if}
</div>
