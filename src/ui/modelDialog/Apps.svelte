<script lang="ts">
  import type { AppsData, DialogProps } from './contract';
  import InlineButton from '../shared/InlineButton.svelte';
  import ChoiceControl from '../shared/ChoiceControl.svelte';
  let { apps, t }: Pick<DialogProps, 't'> & { apps: AppsData } = $props();
</script>

<details
  data-codex-apps="true"
  class="mt-3 border-t border-skin-line pt-3 text-sm"
  ontoggle={(e) => {
    if (e.currentTarget.open) apps.load();
  }}
>
  <summary class="cursor-pointer font-medium text-skin-base">{t('codex-apps-title')}</summary>
  <div data-codex-apps-content="" class="mt-2 flex flex-col gap-2">
    <p class="text-skin-muted">{t('codex-apps-help')}</p>
    <InlineButton name="Redo" label={t('codex-apps-refresh')} onclick={apps.refresh} disabled={apps.loading} />
    <p role="status" class="text-skin-muted">{apps.loading ? t('codex-apps-loading') : apps.status}</p>
    {#each apps.rows as row (row.id)}
      <div class="flex flex-wrap items-center gap-2">
        <label class="flex cursor-pointer items-center gap-2">
          <ChoiceControl
            kind="checkbox"
            checked={row.selected}
            disabled={!row.accessible && !row.selected}
            onchange={(next) => apps.select(row.id, next)}
          />
          <span title={row.description}>{row.name} · {t(row.accessible ? 'codex-apps-accessible' : 'codex-apps-unavailable')}</span>
        </label>
        {#if row.manage}<button
            type="button"
            class="text-skin-accent-soft-ink underline underline-offset-2 hover:text-skin-accent"
            onclick={row.manage}>{t('codex-apps-manage')}</button
          >{/if}
      </div>
    {/each}
    {#if apps.more}<p class="text-skin-muted">{apps.more}</p>{/if}
  </div>
</details>
