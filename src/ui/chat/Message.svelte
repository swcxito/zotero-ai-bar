<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import ChatBlock from './ChatBlock.svelte';
  import { formatTokenCount } from '../../utils/tokenCount';
  import type { ChatMessageSnapshot, MarkdownRenderContext } from '../../types/chatUIMessage';
  import type { MessageProps } from './contract';
  import { textPresentationItem, type PresentationItem } from '../../utils/chatMessagePresentation';
  import MessageAction from './MessageAction.svelte';
  import Icon from '../shared/Icon.svelte';
  import ToolActivity from './ToolActivity.svelte';
  import ToolCard from './ToolCard.svelte';
  import AskUser from './AskUser.svelte';
  import Translation from './Translation.svelte';
  import MarkdownBlock from './MarkdownBlock.svelte';

  let {
    root,
    element = $bindable<HTMLElement | undefined>(),
    user,
    source,
    response,
    t,
    text,
    images,
    reference,
    snapshot,
    itemId,
    commands,
    renderUserMarkdown,
    openImage,
    copy,
    retry,
  }: MessageProps & { root?: HTMLElement; element?: HTMLElement } = $props();

  let imperativeSnapshot = $state.raw<ChatMessageSnapshot | undefined>(untrack(() => snapshot));
  const currentSnapshot = $derived(snapshot ?? imperativeSnapshot);

  export function setSnapshot(next: ChatMessageSnapshot) {
    flushSync(() => {
      imperativeSnapshot = next;
    });
  }

  // Per-message Markdown citation & highlight/math render cache.
  const renderContext: MarkdownRenderContext = new Map();

  const layout = $derived(
    user
      ? 'items-end min-w-[160px] justify-end self-end ' + (text !== undefined || images ? 'max-w-[95%] sm:max-w-[85%]' : 'w-full')
      : 'items-start w-full'
  );

  const userPreview = $derived(
    user ? text?.trim() || (images?.length ? t('chat-turn-navigator-image-message') : reference?.trim() || '') : undefined
  );

  const presentation = $derived(currentSnapshot?.presentation);
  // Restored transcripts and skin preview are text-only. Live snapshots include all cards.
  const savedText = $derived.by(() => {
    if (presentation || !currentSnapshot) return;
    const part = currentSnapshot.message.parts[0];
    if (part?.type === 'text') return textPresentationItem(part.text, part.state, undefined, 0);
  });

  const effectiveSource = $derived(source ?? currentSnapshot?.message.metadata?.sourceLabel);
  const translationPreview = $derived(currentSnapshot?.message.metadata?.translationPreview);
  const started = $derived(Boolean(currentSnapshot?.started));
  const complete = $derived(Boolean(currentSnapshot?.complete));
  const usage = $derived(currentSnapshot?.usage ?? currentSnapshot?.message.metadata?.usage);
  const failure = $derived(currentSnapshot?.error);
  const stopped = $derived(
    Boolean(currentSnapshot?.aborted) && !started && (response === 'streaming' || currentSnapshot?.message.metadata?.backend !== 'saved')
  );
  const retryDisabled = $derived(Boolean(currentSnapshot?.retryDisabled));
  const answerMarkdown = $derived(currentSnapshot?.answerMarkdown ?? presentation?.answerMarkdown ?? '');
  const assistantPreview = $derived(complete ? (currentSnapshot?.previewText ?? answerMarkdown.replace(/\s+/g, ' ').trim()) : undefined);

  // Minimal local view state: never duplicates message content.
  let activityExpanded = $state(true);
  let activityCollapsedByUser = $state(false);
  let autoFolded = false;
  let toolExpanded = $state<Record<string, boolean>>({});

  // Auto-fold ToolActivity once when final answer arrives or turn finishes;
  // never overrides a user's manual toggle afterwards.
  $effect(() => {
    const active = Boolean(presentation?.hasActivity);
    const ready = Boolean(presentation?.hasFinalAnswer || complete);
    if (active && ready && !autoFolded) {
      autoFolded = true;
      activityExpanded = false;
    }
  });

  function toggleActivity() {
    flushSync(() => {
      const next = !activityExpanded;
      activityCollapsedByUser = !next;
      activityExpanded = next;
      if (presentation?.hasFinalAnswer || complete) autoFolded = true;
    });
  }

  function isCardExpanded(key: string, defaultExpanded: boolean): boolean {
    return Object.prototype.hasOwnProperty.call(toolExpanded, key) ? toolExpanded[key] : defaultExpanded;
  }

  function setCardExpanded(key: string, next: boolean) {
    flushSync(() => {
      toolExpanded = { ...toolExpanded, [key]: next };
    });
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

  let expanded = $state(false);
  let clipped = $state(false);
  function measure(body: HTMLElement) {
    const observer = new ResizeObserver(() => {
      if (!expanded && body.clientHeight) clipped = body.scrollHeight > body.clientHeight + 1;
    });
    observer.observe(body);
    return { destroy: () => observer.disconnect() };
  }

  function hydrateUserBubble(node: HTMLElement) {
    if (renderUserMarkdown && text) {
      void renderUserMarkdown(node, text);
    }
  }
</script>

{#snippet renderItem(item: PresentationItem)}
  {#if item.kind === 'text'}
    {#if commands}
      <MarkdownBlock
        text={item.text}
        streaming={item.streaming && !complete}
        commentary={item.commentary}
        pending={item.pending}
        {itemId}
        {renderContext}
        renderMarkdown={commands.renderMarkdown}
        patchMarkdown={commands.patchMarkdown}
        releaseMarkdownTree={commands.releaseMarkdownTree}
        onRendered={commands.onContentChange}
      />
    {:else}
      <div class={['chat-message-content', item.commentary && 'chat-tool-commentary', item.pending && 'chat-tool-pending-text']}>{item.text}</div>
    {/if}
  {:else if item.kind === 'reasoning'}
    <ToolCard
      name="thinking"
      summary={item.summary}
      details={{ kind: 'reasoning', text: item.text }}
      expanded={isCardExpanded(item.key, item.streaming)}
      onToggle={(next) => setCardExpanded(item.key, next)}
      isReasoning={true}
    />
  {:else if item.kind === 'tool'}
    <ToolCard
      name={item.toolName}
      summary={item.summary}
      details={item.details}
      expanded={isCardExpanded(item.key, item.defaultExpanded)}
      onToggle={(next) => setCardExpanded(item.key, next)}
      resolvePayload={commands?.resolvePayload}
      openImage={commands?.openImage}
    />
  {:else if item.kind === 'ask'}
    <AskUser questions={item.questions} {t} submit={(answers) => commands?.submitAsk(item.requestId, answers)} />
  {:else if item.kind === 'resolved-ask'}
    <ToolCard
      name="ask_user"
      summary={item.summary}
      details={{ kind: 'answers', answers: item.answers }}
      expanded={isCardExpanded(item.key, false)}
      onToggle={(next) => setCardExpanded(item.key, next)}
    />
  {:else if item.kind === 'translation'}
    <Translation
      data={item.data}
      isToolTranslation={item.isToolTranslation}
      final={item.final}
      {itemId}
      {renderContext}
      renderMarkdown={commands?.renderMarkdown}
      patchMarkdown={commands?.patchMarkdown}
      releaseMarkdownTree={commands?.releaseMarkdownTree}
      onRendered={commands?.onContentChange}
    />
  {:else if item.kind === 'file'}
    <div class="my-2">
      <button type="button" onclick={(event) => commands?.openImage(event.currentTarget, [item.url], 0)}>
        <img
          src={item.url}
          alt={item.filename || t('chat-turn-navigator-image-message')}
          class="max-h-96 max-w-full cursor-pointer rounded-skin-sm object-contain"
        />
      </button>
    </div>
  {/if}
{/snippet}

<ChatBlock
  target={root}
  bind:element
  classes={'flex min-w-0 flex-col duration-300 ' + layout}
  role={user ? 'user' : 'assistant'}
  preview={user ? userPreview : assistantPreview}
  markdown={user ? undefined : answerMarkdown}
  {translationPreview}
  sourceLabel={effectiveSource}
>
  {#if reference}
    <div class="chat-reference-card w-full px-2.5 text-left text-xs text-skin-muted">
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
            class="chat-reference-toggle mt-1 select-none text-xs font-medium text-skin-faint hover:text-skin-accent-soft-ink"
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
    <div class={['flex flex-wrap justify-end gap-1.5 pb-2 pr-1 pt-1', text ? 'mb-2' : 'mb-1 border-b-2 border-skin-accent']}>
      {#each images as url, index}
        <button type="button" onclick={() => openImage?.(index)}>
          <img
            src={url}
            alt={t('chat-turn-navigator-image-message')}
            class="h-14 w-14 shrink-0 cursor-pointer rounded-skin-sm object-cover shadow-sm transition-shadow hover:shadow-md hover:ring-2 hover:ring-skin-accent"
          />
        </button>
      {/each}
    </div>
  {/if}

  {#if !user || text || images === undefined}
    {#if user}
      <div
        use:hydrateUserBubble
        class="chat-message w-full min-w-0 break-words rounded-skin rounded-tr-none bg-skin-user px-5 py-3.5 text-justify text-sm leading-relaxed text-skin-user-ink shadow-skin-card transition-all duration-300"
      >
        {text}
      </div>
    {:else}
      <div
        class="chat-message w-full min-w-0 break-words py-1 pr-4 text-justify text-[15px] leading-relaxed text-skin-base transition-all duration-300"
      >
        {#if effectiveSource}
          <div class="chat-source-label mb-1 select-none text-xs font-semibold tracking-wider text-skin-faint">
            Source: {effectiveSource}
          </div>
        {/if}
        {#if (response === 'streaming' || currentSnapshot?.message.metadata?.backend !== 'saved') && !started && !complete}
          <div class="zaibar-thinking-placeholder" role="status" aria-live="polite">
            <span class="zaibar-thinking-placeholder-label">{t('thinking-card-title')}</span>
            <span class="zaibar-thinking-placeholder-dots" aria-hidden="true">
              {#each [1, 2, 3] as dot (dot)}<span class="zaibar-thinking-placeholder-dot">•</span>{/each}
            </span>
          </div>
        {/if}
        {#if presentation?.hasActivity}
          <ToolActivity
            title={t('chat-tool-activity')}
            expanded={activityExpanded}
            collapsedByUser={activityCollapsedByUser}
            status={presentation.activityStatus}
            onToggle={toggleActivity}
          >
            {#each presentation.activityItems as item (item.key)}
              {@render renderItem(item)}
            {/each}
          </ToolActivity>
        {/if}
        {#if presentation}
          {#each presentation.visibleItems as item (item.key)}
            {@render renderItem(item)}
          {/each}
          {#if presentation.sources.length > 0}
            <div class="chat-sources mt-2 flex flex-wrap items-center gap-1.5" data-zaibar-copy-ignore="">
              {#each presentation.sources as src (src.key)}
                {#if src.kind === 'url' && src.url}
                  <button
                    type="button"
                    class="chat-source-chip inline-flex max-w-full items-center gap-1 truncate rounded-skin-sm border border-skin-line bg-skin-soft px-2 py-0.5 text-xs text-skin-muted transition-colors hover:text-skin-accent-soft-ink"
                    title={src.url}
                    onclick={() => commands?.openUrl(src.url!)}
                  >
                    <span class="truncate">{src.title}</span>
                  </button>
                {:else}
                  <span
                    class="chat-source-chip inline-flex max-w-full items-center gap-1 truncate rounded-skin-sm border border-skin-line bg-skin-soft px-2 py-0.5 text-xs text-skin-muted"
                    title={src.filename || src.title}
                  >
                    <span class="truncate">{src.title}</span>
                  </span>
                {/if}
              {/each}
            </div>
          {/if}
        {:else if savedText}
          {@render renderItem(savedText)}
        {/if}
        {#if stopped || failure !== undefined}
          <div class="chat-message-content" class:ai-bar-error-text={failure !== undefined} role="status">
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
      {#if !user && (retry || (commands?.retryMessage && currentSnapshot && !currentSnapshot.message.id.startsWith('saved:')))}
        <MessageAction
          name="Redo"
          disabled={retryDisabled}
          label="Retry"
          title={t('chat-regenerate-response')}
          run={() => (retry ? retry() : currentSnapshot && commands?.retryMessage?.(currentSnapshot.message.id))}
        />
      {/if}
      {#if usage && breakdown}
        <span
          class="chat-token-usage ml-auto select-none whitespace-nowrap rounded-skin-sm bg-skin-soft px-2 py-0.5 text-xs font-medium text-skin-muted"
          title={breakdown}>↑{formatTokenCount(usage.promptTokens)} ↓{formatTokenCount(usage.completionTokens)}</span
        >
      {/if}
    </div>
  {/if}
</ChatBlock>

<style>
  .zaibar-thinking-placeholder {
    display: inline-flex;
    align-items: baseline;
    min-height: 1.5em;
    color: var(--za-muted, #64748b);
    font-size: 0.9em;
    line-height: 1.5;
  }

  .zaibar-thinking-placeholder-label {
    white-space: nowrap;
  }

  .zaibar-thinking-placeholder-dots {
    display: inline-flex;
    width: 1.25em;
    margin-left: 0.15em;
  }

  .zaibar-thinking-placeholder-dot {
    display: inline-block;
    opacity: 0.3;
    animation: zaibar-thinking-dot 1.2s ease-in-out infinite;
  }

  .zaibar-thinking-placeholder-dot:nth-child(2) {
    animation-delay: 0.16s;
  }

  .zaibar-thinking-placeholder-dot:nth-child(3) {
    animation-delay: 0.32s;
  }

  @keyframes zaibar-thinking-dot {
    0%,
    60%,
    100% {
      opacity: 0.3;
      transform: translateY(0);
    }

    30% {
      opacity: 1;
      transform: translateY(-0.16em);
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .zaibar-thinking-placeholder-dot {
      animation: none;
      opacity: 0.65;
    }
  }
</style>
