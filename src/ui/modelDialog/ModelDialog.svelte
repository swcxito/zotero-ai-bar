<script lang="ts">
  import { flushSync, onDestroy, untrack } from 'svelte';
  import Connections from './Connections.svelte';
  import Card from './Card.svelte';
  import Picker from './Picker.svelte';
  import Icon from '../shared/Icon.svelte';
  import { syncInert } from '../shared/syncInert';
  import type { Choice, DialogProps, ModelRow, ProviderDraft, Subscription, SubscriptionState } from './contract';

  const bridge: DialogProps = $props();
  const { t, fallbackIcon } = untrack(() => bridge);
  // Copy plain values into the window's realm.
  function draft(data: ProviderDraft) {
    return { ...data, envValues: { ...data.envValues }, models: Array.from(data.models, (m) => ({ ...m })), collapsed: false };
  }
  let cards = $state(untrack(() => Array.from(bridge.initial, draft)));
  let subscriptions = $state(
    untrack(() => Array.from(bridge.subscriptions, (s) => ({ ...s, settings: { ...s.settings }, models: Array.from(s.models, (m) => ({ ...m })) })))
  );
  let visible = $derived([...subscriptions.filter((c) => c.visible), ...cards]);
  let collapsed = $derived(visible.length > 0 && visible.every((c) => c.collapsed));
  let toggleLabel = $derived(t(collapsed ? 'model-dialog-expand-cards' : 'model-dialog-collapse-cards'));
  let pending = $state(false);
  let closed = false;
  onDestroy(() => {
    closed = true;
  });

  type PickerState = { kind: 'provider'; choices: Choice[] } | { kind: 'model'; choices: Choice[]; card: ProviderDraft; row?: ModelRow };
  let picker = $state.raw<PickerState>();

  export function read(): ProviderDraft[] {
    return cards.map(({ providerId, name, iconUrl, isCustom, baseUrl, envValues, models }) => ({
      providerId,
      name,
      iconUrl,
      isCustom,
      baseUrl,
      envValues: { ...envValues },
      models: models.map((m) => ({ ...m })),
    }));
  }
  export function updateSubscription(key: Subscription['key'], patch: Partial<SubscriptionState>) {
    const card = subscriptions.find((s) => s.key === key);
    if (!card) return;
    const { models, ...status } = patch;
    Object.assign(card, status);
    if (models) card.models = Array.from(models, (m) => ({ ...m }));
  }
  function toggle() {
    const next = !collapsed;
    flushSync(() => {
      for (const card of visible) card.collapsed = next;
    });
  }
  function showProviders() {
    const ids = new Set([...cards, ...subscriptions].map((c) => c.providerId));
    picker = { kind: 'provider', choices: bridge.providers().filter((c) => !ids.has(c.id)) };
  }
  async function edit(card: ProviderDraft, row?: ModelRow) {
    if (pending) return;
    pending = true;
    try {
      const choices = await bridge.models(card.providerId);
      if (!closed && cards.some((c) => c === card)) picker = { kind: 'model', choices, card, row };
    } finally {
      pending = false;
    }
  }
  async function choose(item?: Choice) {
    const current = picker;
    picker = undefined;
    if (!current) return;
    if (current.kind === 'provider') {
      pending = true;
      try {
        const next = await bridge.create(item?.id);
        if (!closed) cards.push(draft(next));
      } finally {
        pending = false;
      }
    } else if (item) {
      const { card, row } = current;
      if (card.models.some((m) => m !== row && m.name.toLowerCase() === item.name.toLowerCase())) return;
      if (row) {
        row.id = item.id;
        row.name = item.name;
      } else card.models.push({ id: item.id, name: item.name, enabled: true });
    }
  }
</script>

<div class="mx-auto min-h-screen max-w-7xl px-8 py-8" use:syncInert={!!picker}>
  <header id="provider-head" class="mb-10 flex flex-wrap items-center justify-between gap-3">
    <h2 class="font-skin-title text-xl font-semibold text-skin-base">{t('model-dialog-title')}</h2>
    <div id="add-provider-container" class="flex flex-wrap items-center gap-3">
      <button
        id="toggle-provider-cards"
        type="button"
        class="relative z-10 rounded-full border border-skin-line bg-skin-soft px-4 py-2.5 text-sm font-semibold text-skin-base shadow-sm transition-all hover:bg-skin-accent-soft hover:text-skin-accent-soft-ink active:scale-95 disabled:opacity-50"
        title={toggleLabel}
        disabled={!visible.length}
        onclick={toggle}>{toggleLabel}</button
      >
      <Connections cards={subscriptions} {t} connect={bridge.connect} />
      <button
        id="add-provider-button"
        type="button"
        disabled={pending}
        onclick={showProviders}
        class="relative z-10 flex items-center gap-2 rounded-full bg-skin-accent px-5 py-2.5 text-sm font-semibold text-skin-accent-ink shadow-skin-card transition-all hover:bg-skin-accent-hover active:scale-95"
      >
        <span class="inline-flex"><Icon name="Add" /></span>
        <span>{t('model-dialog-add-provider')}</span>
      </button>
    </div>
  </header>
  <div id="provider-block" class="relative grid min-h-[200px] grid-cols-1 gap-4 md:grid-cols-2">
    {#each subscriptions as card (card.key)}
      <Card {card} {bridge} />
    {/each}
    {#each cards as card (card.providerId)}
      <Card
        {card}
        {bridge}
        edit={(row) => edit(card, row)}
        remove={() => {
          cards = cards.filter((entry) => entry !== card);
        }}
      />
    {/each}
  </div>
</div>
{#if picker}
  <Picker kind={picker.kind} choices={picker.choices} {t} {fallbackIcon} {choose} close={() => (picker = undefined)} />
{/if}
