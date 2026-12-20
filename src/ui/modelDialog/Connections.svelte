<script lang="ts">
  import { flushSync } from 'svelte';
  import {
    SUBSCRIPTION_CONNECT_ORDER,
    resolveInitialExpandedSubscription,
    shouldIgnoreLayoutShiftHover,
    type HoverExpandSnapshot,
    type SubscriptionConnectKey,
  } from '../../utils/subscriptionConnectState';
  import type { DialogProps, Subscription } from './contract';
  import Icon from '../shared/Icon.svelte';

  let { cards, t, connect }: Pick<DialogProps, 't' | 'connect'> & { cards: Subscription[] } = $props();
  const meta = {
    codex: { slug: 'chatgpt', label: 'model-dialog-connect-chatgpt', name: 'ChatGPT', family: 'gpt' },
    agy: { slug: 'agy', label: 'model-dialog-connect-agy', name: 'Antigravity', family: 'antigravity' },
    'claude-code': { slug: 'claude-code', label: 'model-dialog-connect-claude-code', name: 'Claude Code', family: 'claude' },
  } as const;
  let selected = $state<SubscriptionConnectKey>();
  let last: HoverExpandSnapshot | undefined;
  let states = $derived(Object.fromEntries(cards.map((card) => [card.key, card])) as Record<SubscriptionConnectKey, Subscription>);
  let expanded = $derived(selected ?? resolveInitialExpandedSubscription(states));

  function hover(key: SubscriptionConnectKey, event: MouseEvent) {
    const now = performance.now();
    if (expanded === key || shouldIgnoreLayoutShiftHover(last, event, now)) return;
    last = { expandedAt: now, x: event.clientX, y: event.clientY };
    flushSync(() => {
      selected = key;
    });
  }

  function measure(el: HTMLElement, connected: boolean) {
    const labels = el.querySelectorAll('span');
    function resize() {
      const width = labels[Number(connected)].getBoundingClientRect().width;
      if (width) el.style.width = Math.ceil(width) + 'px';
    }
    const observer = new ResizeObserver(resize);
    labels.forEach((label) => observer.observe(label));
    resize();
    return {
      update(value: boolean) {
        connected = value;
        resize();
      },
      destroy() {
        observer.disconnect();
      },
    };
  }
</script>

<div id="subscription-connect" class="relative flex items-stretch gap-1.5">
  {#each SUBSCRIPTION_CONNECT_ORDER as key (key)}
    {@const info = meta[key]}
    {@const card = states[key]}
    {@const connected = card.connected}
    <button
      type="button"
      id={'connect-' + info.slug + '-button'}
      data-subscription-provider={key}
      data-connected={String(connected)}
      data-expanded={String(expanded === key)}
      aria-disabled={connected || card.busy}
      aria-busy={card.busy}
      aria-label={connected ? info.name + ' - ' + t('model-dialog-chatgpt-connected') : t(info.label)}
      class="subscription-connect-btn relative z-10 rounded-full bg-black text-sm font-semibold text-white shadow-lg hover:bg-zinc-700 dark:bg-zinc-100 dark:text-black dark:hover:bg-white"
      onmouseenter={(e) => hover(key, e)}
      onfocus={() => (selected = key)}
      onclick={() => {
        if (connected || card.busy) return;
        flushSync(() => {
          selected = key;
          card.visible = true;
          card.collapsed = false;
        });
        connect(key);
      }}
    >
      <span id={'connect-' + info.slug + '-icon'} class="subscription-connect-icon"><Icon name={info.family} /></span>
      <span
        id={'connect-' + info.slug + '-label'}
        class="subscription-connect-label"
        data-state={connected ? 'connected' : 'disconnected'}
        use:measure={connected}
      >
        <span data-connect-label="disconnected" aria-hidden={connected}>{t(info.label)}</span>
        <span data-connect-label="connected" aria-hidden={!connected}>{t('model-dialog-chatgpt-connected')}</span>
      </span>
    </button>
  {/each}
</div>
