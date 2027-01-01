<script lang="ts">
  import type { DialogProps, Subscription } from './contract';
  import ChoiceControl from '../shared/ChoiceControl.svelte';
  let { card, t }: { card: Subscription; t: DialogProps['t'] } = $props();
  const options = $derived(card.settings);
  const button =
    'rounded-skin-sm border border-skin-control bg-skin-surface px-3 py-1 text-skin-base transition-colors hover:bg-skin-soft hover:text-skin-accent-soft-ink disabled:opacity-60';
  async function choose() {
    try {
      const path = await options.choose();
      if (path) options.path = path;
    } catch (error) {
      card.status = String((error as Error).message || error);
    }
  }
</script>

<div class="relative border-t border-skin-line pt-3">
  <details id={card.key + '-connection-panel'} bind:open={card.panelOpen}>
    <summary class="cursor-pointer pr-28 font-medium leading-8 text-skin-base">{t('subscription-runtime-settings')}</summary>
    <p class="my-2 text-skin-muted">{options.description}</p>
    <p id={card.key + '-connection-status'} class="my-2 whitespace-pre-wrap break-words text-skin-muted empty:hidden" role="status">
      {card.status}
    </p>
    <input
      type="text"
      id={card.key + '-runtime-path'}
      bind:value={options.path}
      disabled={card.busy}
      placeholder={t('subscription-runtime-path')}
      aria-label={t('subscription-runtime-path')}
      class="my-2 w-full rounded-skin-sm border border-skin-control bg-skin-raised px-3 py-2 text-skin-base"
    />
    {#if options.onAllowCustom}
      <label class="my-2 flex cursor-pointer items-center gap-2 text-skin-base">
        <ChoiceControl
          kind="checkbox"
          id="claude-code-allow-custom-settings"
          disabled={card.busy}
          checked={options.allowCustom}
          onchange={(next) => {
            options.allowCustom = next;
            options.onAllowCustom?.(options.allowCustom, options.path.trim());
          }}
        />
        <span>{t('subscription-claude-allow-custom-settings')}</span></label
      >
    {/if}
    <div class="mt-1 flex flex-wrap items-center gap-2">
      <button type="button" class={button} disabled={card.busy} id={card.key + '-check-login'} onclick={() => options.checkLogin(options.path.trim())}
        >{t('subscription-check-login')}</button
      >
      <button type="button" class={button} disabled={card.busy} id={card.key + '-choose-program'} onclick={choose}
        >{t('subscription-choose-program')}</button
      >
      {#if options.install}<button type="button" class={button} disabled={card.busy} id={card.key + '-install-cli-button'} onclick={options.install}
          >{t('subscription-install-cli')}</button
        >{/if}
      <a
        href={options.helpUrl}
        class="text-skin-accent-soft-ink underline underline-offset-2 hover:text-skin-accent"
        onclick={(e) => {
          e.preventDefault();
          options.launchHelp();
        }}>{t('subscription-install-help')}</a
      >
    </div>
  </details>
  <button
    type="button"
    class={[button, 'absolute right-0 top-3 h-8']}
    id={card.key + '-connection-action'}
    disabled={card.connected && card.busy}
    onclick={options.disconnectOrCancel}
  >
    {t(card.connected ? 'subscription-disconnect' : 'subscription-cancel-connect')}</button
  >
</div>
