<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import PlanBadge from './PlanBadge.svelte';
  import RuntimeSettings from './RuntimeSettings.svelte';
  import ModelList from './ModelList.svelte';
  import IconButton from '../shared/IconButton.svelte';
  import Icon from '../shared/Icon.svelte';
  import { syncInert } from '../shared/syncInert';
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
  const { t } = untrack(() => bridge);
</script>

<div
  class="provider-card relative h-fit break-inside-avoid overflow-clip rounded-skin border border-skin-line bg-skin-surface text-skin-base shadow-skin-card transition-all duration-300"
  id={'key' in card ? card.key + '-provider-card' : undefined}
  data-subscription={'key' in card ? card.providerId : undefined}
  data-provider-id={card.providerId}
  data-collapsed={String(card.collapsed)}
  data-refreshing={'key' in card ? String(!!card.refreshing) : undefined}
  hidden={'key' in card && !card.visible}
>
  <div class="flex items-center justify-between gap-4 border-b border-skin-line bg-skin-raised p-4 transition-all duration-300">
    <div class="flex min-w-0 flex-1 items-center gap-4">
      <img
        alt=""
        src={card.iconUrl}
        class="h-6 w-6 shrink-0"
        class:provider-icon-img={!card.iconUrl.startsWith('chrome://')}
        class:provider-icon-local={card.iconUrl.startsWith('chrome://')}
      />
      {#if 'key' in card}
        {@const details = card.details}
        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <div class="text-sm font-semibold text-skin-base">{card.name}</div>
          <div class={[card.key + '-head-details', 'flex min-w-0 flex-col gap-1 text-xs text-skin-muted']}>
            {#if details.message}{details.message}
            {:else}
              {#if details.email || details.plan}
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                  {#if details.email}<span class="break-all">{details.email}</span>{/if}
                  {#if details.plan}<PlanBadge provider={card.key} plan={details.plan} {t} />{/if}
                </div>
              {/if}
              <div class="break-words text-xs text-skin-faint">{details.runtime}</div>
            {/if}
          </div>
        </div>
      {:else}
        <div class="flex min-w-0 flex-1 flex-col gap-2 xl:flex-row xl:items-center">
          {#if card.isCustom}
            <input
              class="custom-name-input w-32 min-w-0 truncate rounded-skin-sm border border-skin-control bg-skin-surface px-2 py-1 text-xs font-semibold text-skin-base outline-none transition-all duration-200 ease-in-out"
              type="text"
              placeholder={t('model-dialog-provider-name')}
              bind:value={card.name}
            />
            <input
              class="url-input min-w-0 truncate rounded-skin-sm border border-transparent bg-transparent px-2 py-1 text-xs font-semibold text-skin-muted outline-none transition-all duration-200 ease-in-out"
              type="text"
              placeholder={t('model-dialog-base-url')}
              bind:value={card.baseUrl}
            />
          {:else}
            <div class="cursor-default truncate text-xs font-semibold text-skin-muted">{card.name}</div>
          {/if}
          {#each Object.keys(card.envValues) as key (key)}
            <input
              class="env-input min-w-0 flex-1 rounded-skin-sm border border-skin-control bg-skin-surface px-2 py-1 text-sm text-skin-base outline-none transition-all duration-200 ease-in-out"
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
            name="Delete"
            class="inline-flex items-center justify-center rounded-skin-sm p-2 text-skin-muted transition-colors duration-200 hover:bg-skin-danger-soft hover:text-skin-danger"
            onclick={remove}
            label={t('model-dialog-remove-provider')}
          />
        {/if}
        <button
          class="provider-card-collapse inline-flex items-center justify-center rounded-skin-sm p-2 text-skin-muted transition-all duration-200 hover:bg-skin-soft hover:text-skin-base"
          type="button"
          aria-expanded={!card.collapsed}
          title={t(card.collapsed ? 'model-dialog-expand-cards' : 'model-dialog-collapse-cards')}
          onclick={() =>
            flushSync(() => {
              card.collapsed = !card.collapsed;
            })}
        >
          <span class="inline-flex transition-transform duration-300 ease-in-out" class:rotate-90={card.collapsed}><Icon name="Chevron" /></span>
        </button>
      </div>
    </div>
  </div>
  <div
    class={'grid transition-all duration-300 ease-in-out ' + (card.collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100')}
    use:syncInert={card.collapsed}
  >
    <div class="overflow-hidden">
      {#if 'key' in card}
        <div id={card.key + '-settings'} class="flex flex-col gap-3 px-4 py-3 text-sm">
          {#if card.key === 'codex'}
            <div id="codex-login-wait" class="flex flex-wrap items-center gap-2 text-skin-muted" hidden={!card.pending}>
              <span role="status">{t('codex-login-waiting')}</span>
            </div>
          {/if}
          <section id={card.key + '-connected-settings'} class="flex flex-col gap-2" hidden={!card.connected}>
            <h3 class="text-xs font-semibold text-skin-muted">{t('codex-models-label')}</h3>
            <ModelList {t} models={card.models} subscription={card} enableModel={bridge.enableModel} />
          </section>
          <RuntimeSettings {card} {t} />
        </div>
      {:else}
        <div class="m-4 px-1 text-[10px] font-bold uppercase tracking-widest text-skin-faint">{t('codex-models-label')}</div>
        <ModelList {t} models={card.models} {edit} />
      {/if}
    </div>
  </div>
</div>

<style>
  .provider-card {
    min-width: 0;
  }
  #codex-login-wait[hidden],
  section[hidden] {
    display: none;
  }
  .env-input,
  .url-input,
  .custom-name-input {
    max-width: 100%;
  }
  .provider-card[data-refreshing='true'] :global([id$='-refresh-models'] > span:first-child) {
    animation: zaibar-refresh-spin 1s linear infinite;
  }
  @keyframes zaibar-refresh-spin {
    to {
      transform: rotate(360deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .provider-card[data-refreshing='true'] :global([id$='-refresh-models'] > span:first-child) {
      animation: none;
    }
  }
</style>
