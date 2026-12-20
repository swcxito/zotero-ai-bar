<script lang="ts">
  import type { TranslationData } from './contract';
  const {
    data,
    isToolTranslation = false,
    onElement,
  }: {
    data: TranslationData;
    isToolTranslation?: boolean;
    onElement?: (el: HTMLElement) => void;
  } = $props();

  function report(el: HTMLElement) {
    onElement?.(el);
  }
</script>

{#snippet pos(value: string)}
  <span class="mr-1 italic" style="font-family:ui-serif,Georgia,'Times New Roman',Cambria,'Songti SC','SimSun','Noto Serif CJK SC',serif"
    >{value}</span
  >
{/snippet}

<div
  use:report
  class={[
    'translate-result my-2 flex flex-col gap-1 rounded-xl border border-l-4 border-slate-200 border-l-rose-500 bg-white p-4 shadow-lg dark:border-zinc-700 dark:bg-zinc-900',
    isToolTranslation && 'chat-tool-translation',
  ]}
>
  {#if data.textType === 'word' || data.textType === 'abbreviation'}
    {@const abbr = data.textType === 'abbreviation'}
    <div class="text-2xl font-bold text-slate-800 dark:text-zinc-100">{data.originalText ?? ''}</div>
    {#if abbr && data.fullForm}
      <div
        class="inline-block rounded-md bg-rose-100 px-1.5 py-0.5 font-mono text-base font-medium text-rose-700 dark:bg-rose-900/40 dark:text-rose-300"
      >
        {data.fullForm}
      </div>
    {:else if data.pronunciation}
      <div class="font-mono text-base text-rose-600 dark:text-rose-400">{data.pronunciation}</div>
    {/if}
    {#if data.pos || data.translatedText}
      <div class="text-lg text-slate-700 dark:text-zinc-200">
        {#if abbr}<span class="mr-1 text-sm text-slate-500 dark:text-zinc-400">abbr.</span>{:else if data.pos}{@render pos(data.pos)}{/if}
        <span class="font-bold">{data.translatedText ?? ''}</span>
      </div>
    {/if}
    {#if data.explanation}<div class="text-sm leading-relaxed text-slate-500 dark:text-zinc-400">{data.explanation}</div>{/if}
    {#if data.otherMeanings.length}<div class="my-1 border-t border-slate-200 dark:border-zinc-600"></div>{/if}
    {#each data.otherMeanings as meaning}
      <div class="text-base text-slate-500 dark:text-zinc-400">{@render pos(meaning.pos)}{meaning.translatedText.join('；')}</div>
    {/each}
    {#each data.examples as example}<div class="translation-example text-sm">{example}</div>{/each}
  {:else if data.textType === 'text'}
    <div class="translation-markdown whitespace-pre-wrap text-lg leading-relaxed text-slate-700 dark:text-zinc-200">{data.translatedText ?? ''}</div>
  {/if}
</div>
