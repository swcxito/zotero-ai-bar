<script lang="ts">
  import type { DialogProps, Subscription } from './contract';
  let { card, t }: { card: Subscription; t: DialogProps['t'] } = $props();
  const options = $derived(card.settings);
  const button =
    'rounded-lg border border-gray-300 px-3 py-1 transition-colors hover:bg-gray-100 disabled:opacity-60 dark:border-zinc-600 dark:hover:bg-zinc-800';
  async function choose() {
    try {
      const path = await options.choose();
      if (path) options.path = path;
    } catch (error) {
      card.status = String((error as Error).message || error);
    }
  }
</script>

<div class="relative border-t border-gray-200 pt-3 dark:border-zinc-700">
  <details id={card.key + '-connection-panel'} bind:open={card.panelOpen}>
    <summary class="cursor-pointer pr-28 font-medium leading-8">{t('subscription-runtime-settings')}</summary>
    <p class="my-2 text-zinc-600 dark:text-zinc-300">{options.description}</p>
    <p id={card.key + '-connection-status'} class="my-2 whitespace-pre-wrap break-words text-zinc-600 empty:hidden dark:text-zinc-300" role="status">
      {card.status}
    </p>
    <input
      type="text"
      id={card.key + '-runtime-path'}
      bind:value={options.path}
      disabled={card.busy}
      placeholder={t('subscription-runtime-path')}
      aria-label={t('subscription-runtime-path')}
      class="my-2 w-full rounded-lg border border-gray-300 bg-transparent px-3 py-2 dark:border-zinc-600"
    />
    {#if options.onAllowCustom}
      <label class="my-2 flex cursor-pointer items-start gap-2 text-zinc-700 dark:text-zinc-200">
        <input
          type="checkbox"
          id="claude-code-allow-custom-settings"
          class="mt-0.5 shrink-0"
          disabled={card.busy}
          checked={options.allowCustom}
          onchange={(e) => {
            options.allowCustom = e.currentTarget.checked;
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
        class="text-rose-600 underline underline-offset-2 hover:text-rose-500 dark:text-rose-400 dark:hover:text-rose-300"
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
