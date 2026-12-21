<script lang="ts">
  import type { TranslationData } from './contract';
  import type { MarkdownRenderContext } from '../../types/chatUIMessage';
  import MarkdownBlock from './MarkdownBlock.svelte';

  const {
    data,
    isToolTranslation = false,
    final = false,
    itemId,
    renderContext,
    renderMarkdown,
    patchMarkdown,
    releaseMarkdownTree,
    onRendered,
    onElement,
  }: {
    data: TranslationData;
    isToolTranslation?: boolean;
    final?: boolean;
    itemId?: number;
    renderContext?: MarkdownRenderContext;
    renderMarkdown?: (text: string, itemId?: number, context?: MarkdownRenderContext) => Promise<string>;
    patchMarkdown?: (root: HTMLElement, html: string) => void;
    releaseMarkdownTree?: (root: HTMLElement) => void;
    onRendered?: () => void;
    onElement?: (el: HTMLElement) => void;
  } = $props();

  function report(el: HTMLElement) {
    onElement?.(el);
  }
</script>

{#snippet pos(value: string)}
  <span class="translation-pos mr-1 italic">{value}</span>
{/snippet}

<div
  use:report
  class={[
    'translate-result my-2 flex flex-col gap-1 rounded-skin-sm border border-l-4 border-skin-line border-l-skin-accent bg-skin-surface p-4 text-skin-base shadow-skin-card',
    isToolTranslation && 'chat-tool-translation',
  ]}
>
  {#if data.textType === 'word' || data.textType === 'abbreviation'}
    {@const abbr = data.textType === 'abbreviation'}
    <div class="text-2xl font-bold text-skin-base">{data.originalText ?? ''}</div>
    {#if abbr && data.fullForm}
      <div class="inline-block rounded-skin-sm bg-skin-accent-soft px-1.5 py-0.5 font-mono text-base font-medium text-skin-accent-soft-ink">
        {data.fullForm}
      </div>
    {:else if data.pronunciation}
      <div class="font-mono text-base text-skin-accent-soft-ink">{data.pronunciation}</div>
    {/if}
    {#if data.pos || data.translatedText}
      <div class="text-lg text-skin-base">
        {#if abbr}<span class="mr-1 text-sm text-skin-muted">abbr.</span>{:else if data.pos}{@render pos(data.pos)}{/if}
        <span class="font-bold">{data.translatedText ?? ''}</span>
      </div>
    {/if}
    {#if data.explanation}<div class="text-sm leading-relaxed text-skin-muted">{data.explanation}</div>{/if}
    {#if data.otherMeanings.length}<div class="my-1 border-t border-skin-line"></div>{/if}
    {#each data.otherMeanings as meaning}
      <div class="text-base text-skin-muted">{@render pos(meaning.pos)}{meaning.translatedText.join('；')}</div>
    {/each}
    {#each data.examples as example}<div class="translation-example text-sm">{example}</div>{/each}
  {:else if data.textType === 'text'}
    {#if final && renderMarkdown && patchMarkdown && releaseMarkdownTree && data.translatedText}
      <MarkdownBlock
        text={data.translatedText}
        streaming={false}
        extraClass="translation-markdown text-lg leading-relaxed text-skin-base"
        {itemId}
        {renderContext}
        {renderMarkdown}
        {patchMarkdown}
        {releaseMarkdownTree}
        {onRendered}
      />
    {:else}
      <div class="translation-markdown whitespace-pre-wrap text-lg leading-relaxed text-skin-base">{data.translatedText ?? ''}</div>
    {/if}
  {/if}
</div>

<style>
  .translation-pos {
    font-family: ui-serif, Georgia, 'Times New Roman', Cambria, 'Songti SC', 'SimSun', 'Noto Serif CJK SC', serif;
  }
</style>
