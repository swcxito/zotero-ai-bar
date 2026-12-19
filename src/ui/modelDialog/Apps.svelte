<script lang="ts">
  import type { AppsData, DialogProps } from './contract';
  import InlineButton from '../shared/InlineButton.svelte';
  let { apps, t, icon }: Pick<DialogProps, 't' | 'icon'> & { apps: AppsData } = $props();
</script>

<details
  data-codex-apps="true"
  class="mt-3 border-t border-gray-200 pt-3 text-sm dark:border-zinc-700"
  ontoggle={(e) => {
    if (e.currentTarget.open) apps.load();
  }}
>
  <summary class="cursor-pointer font-medium">{t('codex-apps-title')}</summary>
  <div data-codex-apps-content="" class="mt-2 flex flex-col gap-2">
    <p>{t('codex-apps-help')}</p>
    <InlineButton {icon} name="Redo" label={t('codex-apps-refresh')} onclick={apps.refresh} disabled={apps.loading} />
    <p role="status">{apps.loading ? t('codex-apps-loading') : apps.status}</p>
    {#each apps.rows as row (row.id)}
      <div class="flex flex-wrap items-center gap-2">
        <label class="flex items-center gap-2">
          <input
            type="checkbox"
            checked={row.selected}
            disabled={!row.accessible && !row.selected}
            onchange={(e) => apps.select(row.id, e.currentTarget.checked)}
          />
          <span title={row.description}>{row.name} · {t(row.accessible ? 'codex-apps-accessible' : 'codex-apps-unavailable')}</span>
        </label>
        {#if row.manage}<button type="button" class="text-blue-600 underline" onclick={row.manage}>{t('codex-apps-manage')}</button>{/if}
      </div>
    {/each}
    {#if apps.more}<p class="text-zinc-500">{apps.more}</p>{/if}
  </div>
</details>
