<script lang="ts">
  import ChatBlock from './ChatBlock.svelte';
  import { formatTokenCount } from '../../utils/tokenCount';
  import type { MessageProps, ReplyUsage } from './contract';
  import MessageAction from './MessageAction.svelte';
  import Icon from '../shared/Icon.svelte';
  const { root, user, source, response, t, text, images, reference, openImage, copy, retry }: MessageProps & { root?: HTMLElement } = $props();
  const layout = $derived(
    user
      ? 'items-end min-w-[160px] justify-end self-end ' + (text !== undefined || images ? 'max-w-[95%] sm:max-w-[85%]' : 'w-full')
      : 'items-start w-full'
  );
  const preview = $derived(user ? text?.trim() || (images?.length ? t('chat-turn-navigator-image-message') : reference?.trim() || '') : undefined);
  let complete = $state(false);
  let usage = $state.raw<ReplyUsage>();
  let started = $state(false);
  let retryDisabled = $state(false);
  let failure = $state<string>();
  let stopped = $state(false);
  export function beginOutput() {
    started = true;
  }
  export function disableRetry() {
    retryDisabled = true;
  }
  export function finish(counts?: ReplyUsage, result?: { aborted?: boolean; error?: string }) {
    failure = result?.error;
    stopped = !!result?.aborted && !started && response === 'streaming';
    complete = true;
    usage = counts;
  }
  const breakdown = $derived(
    usage
      ? [
          [t('token-usage-input'), usage.promptTokens],
          [t('token-usage-output'), usage.completionTokens],
          [t('token-usage-total'), usage.totalTokens],
        ]
          .filter(([, value]) => value !== undefined)
          .map(([label, value]) => label + ': ' + value!.toLocaleString())
          .join(' · ')
      : ''
  );
  // Streamed segments and tool cards can be appended after the template's anchor.
  function afterStream(node: HTMLElement) {
    node.parentElement?.append(node);
  }
  let expanded = $state(false);
  let clipped = $state(false);
  function measure(body: HTMLElement) {
    const observer = new ResizeObserver(() => {
      if (!expanded && body.clientHeight) clipped = body.scrollHeight > body.clientHeight + 1;
    });
    observer.observe(body);
    return { destroy: () => observer.disconnect() };
  }
</script>

<ChatBlock
  target={root}
  classes={'flex min-w-0 flex-col duration-300 animate-in fade-in slide-in-from-bottom-3 ' + layout}
  role={user ? 'user' : 'assistant'}
  {preview}
>
  {#if reference}
    <div class="chat-reference-card w-full px-2.5 text-left text-xs text-slate-500 dark:text-neutral-400">
      <div class="flex items-start gap-1.5">
        <span class="mt-1 shrink-0 select-none opacity-70"><Icon name="Quote" /></span>
        <div class="min-w-0 flex-1">
          <div
            class="chat-reference-text overflow-hidden whitespace-pre-wrap break-words leading-5"
            style:max-height={expanded ? 'none' : '2.5rem'}
            use:measure
          >
            “{reference}”
          </div>
          <button
            type="button"
            class="chat-reference-toggle mt-1 select-none text-xs font-medium text-slate-400 hover:text-rose-600 dark:text-neutral-500 dark:hover:text-rose-300"
            style:display={clipped ? '' : 'none'}
            aria-expanded={expanded}
            onclick={() => (expanded = !expanded)}
          >
            {t(expanded ? 'chat-reference-collapse' : 'chat-reference-expand')}
          </button>
        </div>
      </div>
    </div>
  {/if}
  {#if images?.length}
    <div class={['flex flex-wrap justify-end gap-1.5 pb-2 pr-1 pt-1', text ? 'mb-2' : 'mb-1 border-b-2 border-rose-500 dark:border-rose-600']}>
      {#each images as url, index}
        <button type="button" onclick={() => openImage?.(index)}>
          <img
            src={url}
            alt={t('chat-turn-navigator-image-message')}
            class="h-14 w-14 shrink-0 cursor-pointer rounded-lg object-cover shadow-sm transition-shadow hover:shadow-md hover:ring-2 hover:ring-rose-400 dark:hover:ring-rose-600"
          />
        </button>
      {/each}
    </div>
  {/if}

  {#if !user || text || images === undefined}
    {#if user}
      <div
        class="chat-message w-full min-w-0 break-words rounded-2xl rounded-tr-none bg-rose-500 px-5 py-3.5 text-justify text-sm leading-relaxed text-white shadow-md shadow-rose-200/50 transition-all duration-300 dark:bg-rose-600 dark:shadow-none"
      >
        {text}
      </div>
    {:else}
      <!-- The renderer takes over the initial content node when streaming starts. -->
      <div
        class="chat-message w-full min-w-0 break-words py-1 pr-4 text-justify text-[15px] leading-relaxed text-slate-800 transition-all duration-300 dark:text-rose-50/90"
      >
        {#if source}
          <div class="chat-source-label mb-1 select-none text-xs font-semibold tracking-wider text-slate-400 dark:text-neutral-500">
            Source: {source}
          </div>
        {/if}
        {#if response === 'streaming' && !started && !complete}
          <div class="zaibar-thinking-placeholder" role="status" aria-live="polite">
            <span class="zaibar-thinking-placeholder-label">{t('thinking-card-title')}</span>
            <span class="zaibar-thinking-placeholder-dots" aria-hidden="true">
              {#each [1, 2, 3] as dot (dot)}<span class="zaibar-thinking-placeholder-dot">•</span>{/each}
            </span>
          </div>
        {/if}
        {#if response}<div class="chat-message-content"></div>{/if}
        {#if stopped || failure !== undefined}
          <div class="chat-message-content" class:ai-bar-error-text={failure !== undefined} role="status" use:afterStream>
            {failure ?? t('thinking-card-stopped')}
          </div>
        {/if}
      </div>
    {/if}
    <div
      class={[
        'chat-actions mt-4 flex items-center gap-1.5 text-justify',
        user ? 'justify-end' : 'justify-start opacity-60 transition-opacity duration-300 hover:opacity-100',
        !user && !complete && 'hidden',
      ]}
    >
      <MessageAction name="Copy" label="Copy" title={t('chat-copy-text')} run={() => copy(false)} />
      <MessageAction name="Markdown" label="COPY MD" title={t('chat-copy-markdown')} run={() => copy(true)} />
      {#if !user && retry}
        <MessageAction name="Redo" disabled={retryDisabled} label="Retry" title={t('chat-regenerate-response')} run={retry} />
      {/if}
      {#if usage && breakdown}
        <span
          class="chat-token-usage ml-auto select-none whitespace-nowrap rounded-md bg-slate-200/80 px-2 py-0.5 text-xs font-medium text-slate-700 dark:bg-zinc-700/80 dark:text-zinc-200"
          title={breakdown}>↑{formatTokenCount(usage.promptTokens)} ↓{formatTokenCount(usage.completionTokens)}</span
        >
      {/if}
    </div>
  {/if}
</ChatBlock>
