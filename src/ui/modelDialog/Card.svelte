<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import RuntimeSettings from './RuntimeSettings.svelte';
  import ModelList from './ModelList.svelte';
  import IconButton from '../shared/IconButton.svelte';
  import type { DialogProps, ProviderDraft, Subscription, ModelRow } from './contract';
  let {
    card,
    bridge,
    edit,
    remove,
  }: {
    card: (ProviderDraft & { collapsed: boolean }) | Subscription;
    bridge: DialogProps;
    edit?: (row?: ModelRow) => void;
    remove?: () => void;
  } = $props();
  const { t, icon } = untrack(() => bridge);
</script>

<div
  class="provider-card relative h-fit break-inside-avoid overflow-clip rounded-3xl border border-gray-200 bg-white shadow-sm transition-all duration-300 dark:border-zinc-800 dark:bg-zinc-900"
  id={'key' in card ? card.key + '-provider-card' : undefined}
  data-subscription={'key' in card ? card.providerId : undefined}
  data-provider-id={card.providerId}
  data-collapsed={String(card.collapsed)}
  hidden={'key' in card && !card.visible}
>
  <div
    class="flex items-center justify-between gap-4 border-b border-zinc-300 bg-zinc-300/80 p-4 transition-all duration-300 dark:border-zinc-700/50 dark:bg-zinc-700"
  >
    <div class="flex min-w-0 flex-1 items-center gap-4">
      <img alt="" src={card.iconUrl} class="h-6 w-6 shrink-0" class:provider-icon-img={!card.iconUrl.startsWith('chrome://')} />
      {#if 'key' in card}
        {@const details = card.details}
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <div class="text-sm font-semibold text-zinc-700 dark:text-zinc-200">{card.name}</div>
          <div class={[card.key + '-head-details', 'flex min-w-0 flex-col gap-1 text-xs text-zinc-600 dark:text-zinc-300']}>
            {#if details.message}{details.message}
            {:else}
              {#if details.email || details.plan}
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {#if details.email}<span class="break-all">{details.email}</span>{/if}
                  {#if details.plan}<span
                      class={[
                        'box-border inline-flex h-4 shrink-0 items-center rounded-full border px-2 text-xs font-medium leading-none',
                        details.colors,
                      ]}>{details.plan}</span
                    >{/if}
                </div>
              {/if}
              <div class="break-words text-xs text-zinc-500 dark:text-zinc-400">{details.runtime}</div>
            {/if}
          </div>
        </div>
      {:else}
        <div class="flex min-w-0 flex-1 flex-col gap-2 xl:flex-row xl:items-center">
          {#if card.isCustom}
            <input
              class="custom-name-input w-32 min-w-0 truncate rounded-sm border border-gray-300 bg-white px-2 py-1 text-xs font-semibold text-zinc-700 opacity-80 outline-none transition-all duration-200 ease-in-out focus:ring-1 focus:ring-rose-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300"
              type="text"
              placeholder={t('model-dialog-provider-name')}
              bind:value={card.name}
            />
            <input
              class="url-input min-w-0 truncate rounded-sm px-2 text-xs font-semibold text-zinc-700 opacity-60 outline-none transition-all duration-200 ease-in-out focus:ring-1 focus:ring-rose-300 dark:text-zinc-300"
              type="text"
              placeholder={t('model-dialog-base-url')}
              bind:value={card.baseUrl}
            />
          {:else}
            <div class="cursor-default truncate text-xs font-semibold text-zinc-700 opacity-60 dark:text-zinc-300">{card.name}</div>
          {/if}
          {#each Object.keys(card.envValues) as key (key)}
            <input
              class="env-input min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2 py-1 text-sm outline-none transition-all duration-200 ease-in-out focus:ring-1 focus:ring-rose-300 dark:border-zinc-700 dark:bg-zinc-900"
              type="text"
              placeholder={key}
              bind:value={card.envValues[key]}
            />
          {/each}
        </div>
      {/if}
      <div class="flex shrink-0 items-center gap-1">
        {#if remove}
          <IconButton
            {icon}
            name="Delete"
            class="inline-flex items-center justify-center rounded-lg p-2 text-zinc-500 transition-colors duration-200 hover:bg-white/50 hover:text-red-600 dark:hover:bg-red-950"
            onclick={remove}
            label={t('model-dialog-remove-provider')}
          />
        {/if}
        <button
          class="provider-card-collapse inline-flex items-center justify-center rounded-lg p-2 text-zinc-500 transition-all duration-200 hover:bg-white/50 hover:text-black dark:hover:bg-zinc-800 dark:hover:text-white"
          type="button"
          aria-expanded={!card.collapsed}
          title={t(card.collapsed ? 'model-dialog-expand-cards' : 'model-dialog-collapse-cards')}
          onclick={() =>
            flushSync(() => {
              card.collapsed = !card.collapsed;
            })}
        >
          <span class="inline-flex transition-transform duration-300 ease-in-out" class:rotate-90={card.collapsed} use:icon={'Chevron'}></span>
        </button>
      </div>
    </div>
  </div>
  <div
    class={'grid transition-all duration-300 ease-in-out ' + (card.collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100')}
    inert={card.collapsed}
  >
    <div class="overflow-hidden">
      {#if 'key' in card}
        <div id={card.key + '-settings'} class="flex flex-col gap-3 px-4 py-3 text-sm">
          {#if card.key === 'codex'}
            <div id="codex-login-wait" class="flex flex-wrap items-center gap-2 text-zinc-600 dark:text-zinc-300" hidden={!card.pending}>
              <span role="status">{t('codex-login-waiting')}</span>
            </div>
          {/if}
          <section id={card.key + '-connected-settings'} class="flex flex-col gap-2" hidden={!card.connected}>
            <h3 class="text-xs font-semibold text-zinc-600 dark:text-zinc-300">{t('codex-models-label')}</h3>
            <ModelList {t} {icon} models={card.models} subscription={card} enableModel={bridge.enableModel} />
          </section>
          <RuntimeSettings {card} {t} />
        </div>
      {:else}
        <div class="m-4 px-1 text-[10px] font-bold uppercase tracking-widest text-zinc-400">{t('codex-models-label')}</div>
        <ModelList {t} {icon} models={card.models} {edit} />
      {/if}
    </div>
  </div>
</div>

<style>
  .provider-card {
    min-width: 0;
  }
  section[hidden] {
    display: none;
  }
  .env-input,
  .url-input,
  .custom-name-input {
    max-width: 100%;
  }
</style>
