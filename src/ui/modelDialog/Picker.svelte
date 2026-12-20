<script lang="ts">
  import { onMount } from 'svelte';
  import { BUTTON_VARIANTS } from '../shared/buttonVariants';
  import Icon from '../shared/Icon.svelte';
  import type { Choice, DialogProps } from './contract';
  let {
    kind,
    choices,
    t,
    fallbackIcon,
    choose,
    close,
  }: Pick<DialogProps, 't' | 'fallbackIcon'> & {
    kind: 'provider' | 'model';
    choices: Choice[];
    choose: (item?: Choice) => void;
    close: () => void;
  } = $props();
  const pinned = ['openai', 'google', 'anthropic', 'alibaba-cn', 'deepseek', 'moonshotai-cn', 'xai', 'zhipuai'];
  let input: HTMLInputElement;
  let query = $state('');
  let provider = $derived(kind === 'provider');
  let search = $derived(query.trim().toLowerCase());
  let top = $derived(provider && !search ? pinned.flatMap((id) => choices.filter((c) => c.id === id)) : []);
  let rest = $derived(
    choices.filter((c) => !top.includes(c) && (c.name.toLowerCase().includes(search) || (!provider && c.id.toLowerCase().includes(search))))
  );
  let placeholder = $derived(t(provider ? 'model-dialog-search-providers' : 'model-dialog-search-models'));

  onMount(() => {
    const previous = document.activeElement;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    input.focus();
    return () => {
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement) previous.focus();
    };
  });
  function keydown(e: KeyboardEvent) {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'Enter' && !provider && search && e.target === input) {
      e.preventDefault();
      const id = query.trim();
      choose(choices.find((c) => c.id === id) ?? choices.find((c) => c.name.toLowerCase() === search) ?? { id, name: id });
    }
  }
</script>

<svelte:window onkeydown={keydown} />
<div
  id={provider ? 'add-provider-overlay' : 'model-select-overlay'}
  role="dialog"
  aria-modal="true"
  aria-label={placeholder}
  class="fixed inset-0 z-50 flex items-center justify-center bg-black/40 opacity-100 backdrop-blur-sm"
>
  <button type="button" class="absolute inset-0" aria-label={t('model-dialog-close-picker')} tabindex="-1" onclick={close}></button>
  <div
    id={provider ? 'add-provider-popup' : undefined}
    class="relative flex max-h-[520px] w-[420px] flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-2xl dark:border-zinc-700 dark:bg-zinc-800"
  >
    <div class="border-b border-gray-100 p-4 dark:border-zinc-700">
      <input
        id={kind + '-search-input'}
        type="text"
        bind:this={input}
        bind:value={query}
        {placeholder}
        aria-label={placeholder}
        class="w-full rounded-lg border border-gray-200 bg-gray-50 px-4 py-2.5 text-sm outline-none transition-all focus:border-rose-300 focus:ring-2 focus:ring-rose-100 dark:border-zinc-600 dark:bg-zinc-700 dark:text-zinc-100 dark:focus:border-rose-500 dark:focus:ring-rose-900/30"
      />
    </div>
    <div id={provider ? 'add-provider-list' : 'model-select-list'} class="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
      {#each [...top, ...rest] as item, i (item.id)}
        {#if i === top.length && i > 0}<div class="mx-3 my-1 border-t border-gray-100 dark:border-zinc-700"></div>{/if}
        <button
          type="button"
          class="flex w-full items-center gap-3 px-4 py-1.5 text-left text-sm text-zinc-700 transition-colors duration-300 ease-in hover:bg-rose-400 hover:text-white hover:duration-150 hover:ease-out motion-reduce:duration-0 dark:text-zinc-200"
          onclick={() => choose(item)}
        >
          {#if provider}
            <img
              alt=""
              class="provider-icon-img h-4 w-4 shrink-0"
              src={item.iconUrl}
              onerror={(e) => {
                const img = e.currentTarget as HTMLImageElement;
                if (img.dataset.fallback) return;
                img.dataset.fallback = 'true';
                img.src = fallbackIcon(item.id);
                if (img.src.startsWith('chrome://')) img.classList.remove('provider-icon-img');
              }}
            />
          {:else}
            <span class="inline-flex h-4 w-4 shrink-0 items-center justify-center"><Icon name={item.family ?? 'unknown'} /></span>
          {/if}
          <span>{item.name}</span>
        </button>
      {/each}
    </div>
    {#if provider}
      <div id="add-provider-custom" class="border-t border-gray-100 p-2 dark:border-zinc-700">
        <button type="button" class={BUTTON_VARIANTS.providerLogo.join(' ')} onclick={() => choose()}
          ><img alt="" class="h-4 w-4" src={fallbackIcon('custom')} />{t('model-dialog-custom-provider')}</button
        >
      </div>
    {/if}
  </div>
</div>
