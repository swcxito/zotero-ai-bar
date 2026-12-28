<script lang="ts">
  import { flushSync, untrack } from 'svelte';
  import ImageThumbnail from './ImageThumbnail.svelte';
  import ChatBlock from './ChatBlock.svelte';
  import { formatTokenCount } from '../../utils/tokenCount';
  import type { Answer, MessageProps, Question, ReplyUsage, ToolDetails, TranslationData } from './contract';
  import MessageAction from './MessageAction.svelte';
  import Icon from '../shared/Icon.svelte';
  import ToolActivity from './ToolActivity.svelte';
  import ToolCard from './ToolCard.svelte';
  import AskUser from './AskUser.svelte';
  import Translation from './Translation.svelte';

  interface TextBlock {
    id: string;
    kind: 'text';
    commentary: boolean;
    pending: boolean;
    markdown: string;
    inActivity: boolean;
  }
  interface ToolBlock {
    id: string;
    kind: 'tool';
    name: string;
    summary: string;
    details: ToolDetails;
    expanded: boolean;
    isReasoning: boolean;
    inActivity: boolean;
  }
  interface AskBlock {
    id: string;
    kind: 'ask';
    questions: Question[];
    submit: (answers: Answer[]) => void;
    onCleanup?: () => void;
    inActivity: boolean;
  }
  interface TranslationBlock {
    id: string;
    kind: 'translation';
    data: TranslationData;
    isToolTranslation: boolean;
    markdown?: string;
    inActivity: boolean;
  }
  type StreamBlock = TextBlock | ToolBlock | AskBlock | TranslationBlock;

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
    locate,
    savedUsage,
    openImage,
    copy,
    retry,
  }: MessageProps & { root?: HTMLElement; element?: HTMLElement } = $props();

  const layout = $derived(
    user
      ? 'items-end min-w-[160px] justify-end self-end ' + (text !== undefined || images ? 'max-w-[95%] sm:max-w-[85%]' : 'w-full')
      : 'items-start w-full'
  );
  const preview = $derived(user ? text?.trim() || (images?.length ? t('chat-turn-navigator-image-message') : reference?.trim() || '') : undefined);

  let messageEl = $state<HTMLElement>();
  let complete = $state(untrack(() => response === 'saved'));
  let usage = $state.raw<ReplyUsage | undefined>(untrack(() => savedUsage));
  let started = $state(false);
  let retryDisabled = $state(false);
  let failure = $state<string>();
  let stopped = $state(false);

  let nextBlockId = 0;
  let blocks = $state<StreamBlock[]>(
    untrack(() =>
      response === 'streaming' ? [{ id: 'blk-0', kind: 'text', commentary: false, pending: false, markdown: '', inActivity: false }] : []
    )
  );
  const blockEls = new Map<string, HTMLElement>();
  const reasoningNodes = new Map<string, Text>();
  const runningTools = new Map<string, string>();

  let activityActive = $state(false);
  let activityExpanded = $state(true);
  let activityCollapsedByUser = $state(false);
  let activityAwaitingAnswer = $state(false);
  let activityStatus = $state('');

  const activityBlocks = $derived(blocks.filter((b) => b.inActivity));
  const visibleBlocks = $derived(blocks.filter((b) => !b.inActivity));

  function attachSegment(el: HTMLDivElement, id: string) {
    const previous = blockEls.get(id);
    if (previous && previous !== el) {
      while (previous.firstChild) el.appendChild(previous.firstChild);
    }
    blockEls.set(id, el);
  }

  function findLastIndex<T>(list: T[], predicate: (item: T) => boolean): number {
    for (let i = list.length - 1; i >= 0; i--) {
      if (predicate(list[i])) return i;
    }
    return -1;
  }

  function collectActivity(answerBlockId?: string): boolean {
    const lastTool = findLastIndex(
      blocks,
      (b) => !b.inActivity && ((b.kind === 'tool' && !b.isReasoning) || b.kind === 'ask' || (b.kind === 'translation' && b.isToolTranslation))
    );
    if (!activityActive && lastTool < 0) return false;
    const lastReasoning = activityActive ? findLastIndex(blocks, (b) => !b.inActivity && b.kind === 'tool' && b.isReasoning) : -1;
    const answerIdx = answerBlockId ? blocks.findIndex((b) => b.id === answerBlockId) : -1;
    const pendingBoundary = Math.max(lastReasoning, answerIdx);

    let added = false;
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.inActivity) continue;
      const shouldCollect =
        b.kind === 'tool' ||
        b.kind === 'ask' ||
        (b.kind === 'text' && b.commentary) ||
        (i < pendingBoundary && b.kind === 'text' && b.pending) ||
        (i < lastTool && b.kind === 'text');
      if (shouldCollect) {
        b.inActivity = true;
        added = true;
      }
    }
    if (!activityActive && added) {
      activityActive = true;
      activityExpanded = true;
      activityCollapsedByUser = false;
      activityAwaitingAnswer = true;
    }
    return activityActive;
  }

  function showActivity() {
    if (collectActivity()) {
      activityAwaitingAnswer = true;
      if (!activityCollapsedByUser && !activityExpanded) activityExpanded = true;
    }
  }

  function toggleActivity() {
    flushSync(() => {
      activityCollapsedByUser = activityExpanded;
      activityExpanded = !activityExpanded;
    });
  }

  export function beginOutput() {
    flushSync(() => {
      started = true;
    });
  }

  export function disableRetry() {
    flushSync(() => {
      retryDisabled = true;
    });
  }

  export function finish(counts?: ReplyUsage, result?: { aborted?: boolean; error?: string }) {
    flushSync(() => {
      failure = result?.error;
      stopped = !!result?.aborted && !started && response === 'streaming';
      complete = true;
      usage = counts;
    });
  }

  export function ensureTextSegment(): HTMLDivElement {
    let id = '';
    flushSync(() => {
      const last = blocks.at(-1);
      if (last && last.kind === 'text' && !last.inActivity) {
        const existingEl = blockEls.get(last.id);
        if (!existingEl || !existingEl.innerHTML.trim()) {
          id = last.id;
          return;
        }
      }
      id = `blk-${++nextBlockId}`;
      blocks.push({ id, kind: 'text', commentary: false, pending: false, markdown: '', inActivity: false });
    });
    return blockEls.get(id) as HTMLDivElement;
  }

  export function dropEmptyTextSegments() {
    flushSync(() => {
      blocks = blocks.filter((b) => {
        if (b.kind !== 'text' || b.inActivity) return true;
        const el = blockEls.get(b.id);
        const keep = !!el && !!el.innerHTML.trim();
        if (!keep) blockEls.delete(b.id);
        return keep;
      });
    });
  }

  export function updateTextSegment(segment: HTMLElement, options: { commentary?: boolean; isFinal?: boolean; text: string }) {
    flushSync(() => {
      const block = blocks.find((b): b is TextBlock => b.kind === 'text' && blockEls.get(b.id) === segment);
      if (!block) return;
      block.markdown = options.text;
      block.commentary = !!options.commentary;
      const pending = activityActive && activityAwaitingAnswer && !options.isFinal;
      if (pending && !block.pending && options.text.trim() && !runningTools.size) {
        activityStatus = t('chat-tool-activity-commentary');
      }
      block.pending = pending;
      if (activityActive && activityAwaitingAnswer && options.isFinal && options.text.trim()) {
        collectActivity(block.id);
        activityAwaitingAnswer = false;
        activityStatus = '';
        activityExpanded = false;
      }
    });
  }

  export function addTool(opts: { name: string; summary: string; details: ToolDetails; expanded?: boolean; collect?: boolean }) {
    const id = `blk-${++nextBlockId}`;
    flushSync(() => {
      blocks.push({
        id,
        kind: 'tool',
        name: opts.name,
        summary: opts.summary,
        details: opts.details,
        expanded: !!opts.expanded,
        isReasoning: false,
        inActivity: false,
      });
      if (opts.collect !== false) showActivity();
    });
    return { id, element: blockEls.get(id)! };
  }

  export function updateTool(id: string, summary: string, details?: ToolDetails, expand?: boolean) {
    flushSync(() => {
      const block = blocks.find((b): b is ToolBlock => b.kind === 'tool' && b.id === id);
      if (!block) return;
      block.summary = summary;
      if (details !== undefined) block.details = details;
      if (expand !== undefined) block.expanded = expand;
    });
  }

  export function addReasoning(summary: string) {
    const id = `blk-${++nextBlockId}`;
    const doc = messageEl!.ownerDocument;
    reasoningNodes.set(id, doc.createTextNode(''));
    flushSync(() => {
      blocks = blocks.filter((b) => {
        if (b.kind !== 'text' || b.inActivity) return true;
        const el = blockEls.get(b.id);
        const keep = !!el && !!el.innerHTML.trim();
        if (!keep) blockEls.delete(b.id);
        return keep;
      });
      blocks.push({
        id,
        kind: 'tool',
        name: 'thinking',
        summary,
        details: { kind: 'reasoning', text: '' },
        expanded: true,
        isReasoning: true,
        inActivity: false,
      });
      if (activityActive) {
        showActivity();
        if (activityAwaitingAnswer) activityStatus = summary;
      }
    });
    const el = blockEls.get(id)!;
    const textElement = el.querySelector<HTMLElement>('.chat-reasoning-text')!;
    return { id, element: el, textElement };
  }

  export function addAsk(questions: Question[], submit: (answers: Answer[]) => void, onCleanup?: () => void) {
    const id = `blk-${++nextBlockId}`;
    flushSync(() => {
      blocks.push({ id, kind: 'ask', questions, submit, onCleanup, inActivity: false });
      showActivity();
    });
    return id;
  }

  export function resolveAsk(id: string, summary: string, answers: Answer[]) {
    flushSync(() => {
      const index = blocks.findIndex((b) => b.id === id);
      if (index < 0) return;
      const inActivity = blocks[index].inActivity;
      blocks[index] = {
        id,
        kind: 'tool',
        name: 'ask_user',
        summary,
        details: { kind: 'answers', answers },
        expanded: false,
        isReasoning: false,
        inActivity,
      };
    });
  }

  export function removeBlock(id: string) {
    flushSync(() => {
      blocks = blocks.filter((b) => b.id !== id);
      blockEls.delete(id);
      reasoningNodes.delete(id);
    });
  }

  export function upsertTranslation(data: TranslationData): HTMLElement {
    let id = '';
    flushSync(() => {
      blocks = blocks.filter((b) => {
        if (b.kind !== 'text') return true;
        blockEls.delete(b.id);
        return false;
      });
      const existing = blocks.find((b): b is TranslationBlock => b.kind === 'translation' && !b.isToolTranslation);
      if (existing) {
        existing.data = data;
        id = existing.id;
      } else {
        id = `blk-${++nextBlockId}`;
        blocks.push({ id, kind: 'translation', data, isToolTranslation: false, inActivity: false });
      }
    });
    return blockEls.get(id)!;
  }

  export function clearTranslation() {
    flushSync(() => {
      blocks = blocks.filter((b) => {
        if (b.kind === 'translation' && !b.isToolTranslation) {
          blockEls.delete(b.id);
          return false;
        }
        return true;
      });
    });
  }

  export function addToolTranslation(data: TranslationData, markdown?: string) {
    const id = `blk-${++nextBlockId}`;
    flushSync(() => {
      blocks.push({ id, kind: 'translation', data, isToolTranslation: true, markdown, inActivity: false });
      collectActivity();
    });
  }

  export function setActivityStatus(status: string, call?: { toolCallId: string; toolName: string }, running = false) {
    flushSync(() => {
      if (!activityActive || !activityAwaitingAnswer) return;
      if (!call) {
        activityStatus = status;
        return;
      }
      if (running) runningTools.set(call.toolCallId, call.toolName);
      else runningTools.delete(call.toolCallId);
      const active = [...runningTools.values()].at(-1);
      activityStatus = active ? `${active} · ${t('tool-call-status-running')}` : `${call.toolName} · ${status}`;
    });
  }

  export function foldActivity(): string | undefined {
    let markdown: string | undefined;
    flushSync(() => {
      // At stream end, only the reply after the last tool remains outside
      // activity. Codex can identify that reply earlier via its native phase.
      const hasGroup = collectActivity();
      if (hasGroup && activityAwaitingAnswer) {
        activityExpanded = false;
        activityStatus = '';
        activityAwaitingAnswer = false;
      }
      for (const block of blocks) {
        if (!block.inActivity && block.kind === 'text') block.pending = false;
      }
      const remaining = blocks.filter((b) => !b.inActivity);
      const translationIndex = findLastIndex(remaining, (b) => b.kind === 'translation' && b.isToolTranslation);
      const translation = translationIndex >= 0 ? (remaining[translationIndex] as TranslationBlock) : undefined;
      if (!hasGroup && !translation) return;
      const answer = remaining
        .filter((b): b is TextBlock => b.kind === 'text')
        .map((b) => b.markdown.trim())
        .filter(Boolean)
        .join('\n\n');
      markdown = answer || translation?.markdown || '';
    });
    return markdown;
  }

  const cacheLabel = $derived.by(() => {
    if (!usage?.promptTokens || usage.cachedTokens === undefined || usage.cachedTokens > usage.promptTokens) return '';
    const percent = Math.round((usage.cachedTokens / usage.promptTokens) * 100);
    return ' (' + t('token-usage-cached-short', { args: { percent } }) + ')';
  });
  const breakdown = $derived(
    usage
      ? [
          [t('token-usage-input'), usage.promptTokens],
          [t('token-usage-cache-read'), usage.cachedTokens],
          [t('token-usage-cache-write'), usage.cacheWriteTokens],
          [t('token-usage-output'), usage.completionTokens],
          [t('token-usage-total'), usage.totalTokens],
        ]
          .filter(([, value]) => value !== undefined)
          .map(([label, value]) => label + ': ' + value!.toLocaleString())
          .join(' · ')
      : ''
  );

  function bindLocation(node: HTMLElement) {
    if (!locate) return;
    const target = locate;
    node.setAttribute('role', 'link');
    node.tabIndex = 0;
    const win = node.ownerDocument.defaultView!;
    let timer: number | undefined;
    let clear: (() => void) | undefined;
    const leave = () => {
      win.clearInterval(timer);
      timer = undefined;
      clear?.();
      clear = undefined;
    };
    const enter = () => {
      leave();
      clear = target.highlight();
      // Zotero can detach or hide the entire host without a mouseleave event.
      timer = win.setInterval(() => {
        if (!node.isConnected || !node.getClientRects().length) leave();
      }, 500);
    };
    const open = () => {
      const root = node.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null };
      const selection = root.getSelection?.() ?? node.ownerDocument.getSelection();
      if (!selection || selection.isCollapsed) target.open();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') target.open();
    };
    node.addEventListener('mouseenter', enter);
    node.addEventListener('mouseleave', leave);
    node.addEventListener('click', open);
    node.addEventListener('keydown', keydown);
    return {
      destroy() {
        leave();
        node.removeEventListener('mouseenter', enter);
        node.removeEventListener('mouseleave', leave);
        node.removeEventListener('click', open);
        node.removeEventListener('keydown', keydown);
      },
    };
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

{#snippet renderBlock(block: StreamBlock)}
  {#if block.kind === 'text'}
    <div
      class={['chat-message-content', block.commentary && 'chat-tool-commentary', block.pending && 'chat-tool-pending-text']}
      use:attachSegment={block.id}
    ></div>
  {:else if block.kind === 'tool'}
    <ToolCard
      name={block.name}
      summary={block.summary}
      details={block.details}
      bind:expanded={block.expanded}
      isReasoning={block.isReasoning}
      reasoningNode={reasoningNodes.get(block.id)}
      onElement={(el) => blockEls.set(block.id, el)}
    />
  {:else if block.kind === 'ask'}
    <AskUser questions={block.questions} {t} submit={block.submit} onCleanup={block.onCleanup} />
  {:else if block.kind === 'translation'}
    <Translation data={block.data} isToolTranslation={block.isToolTranslation} onElement={(el) => blockEls.set(block.id, el)} />
  {/if}
{/snippet}

<ChatBlock target={root} bind:element classes={'flex min-w-0 flex-col duration-300 ' + layout} role={user ? 'user' : 'assistant'} {preview}>
  {#if reference}
    <div class="chat-reference-card w-full px-2.5 text-left text-xs text-skin-muted">
      <div class="flex items-start gap-1.5">
        <span class="mt-1 shrink-0 select-none opacity-70"><Icon name="Quote" /></span>
        <div class="min-w-0 flex-1">
          <div
            class="chat-reference-text overflow-hidden whitespace-pre-wrap break-words leading-5"
            style:max-height={expanded ? 'none' : '2.5rem'}
            use:measure
            use:bindLocation
            title={locate?.title}
            class:cursor-pointer={!!locate}
          >
            “{reference}”
          </div>
          <button
            type="button"
            class="chat-reference-toggle mt-1 select-none text-xs font-medium text-skin-faint hover:text-skin-accent-soft-ink"
            style:display={clipped ? '' : 'none'}
            aria-expanded={expanded}
            onclick={() => flushSync(() => (expanded = !expanded))}
          >
            {t(expanded ? 'chat-reference-collapse' : 'chat-reference-expand')}
          </button>
        </div>
      </div>
    </div>
  {/if}
  {#if images?.length}
    <div class={['message-images flex max-w-full flex-wrap justify-end pb-2 pr-1 pt-1', text ? 'mb-2' : 'mb-1 border-b-2 border-skin-accent']}>
      {#each images as image, index}
        <ImageThumbnail {image} compact open={() => openImage?.(index)} alt={t('chat-turn-navigator-image-message')} />
      {/each}
    </div>
  {/if}

  {#if !user || text || images === undefined}
    {#if user}
      <div
        class="chat-message w-full min-w-0 break-words rounded-skin rounded-tr-none bg-skin-user px-5 py-3.5 text-justify text-sm leading-relaxed text-skin-user-ink shadow-skin-card transition-all duration-300"
      >
        {text}
      </div>
    {:else}
      <div
        bind:this={messageEl}
        class="chat-message w-full min-w-0 break-words py-1 pr-4 text-justify text-[15px] leading-relaxed text-skin-base transition-all duration-300"
      >
        {#if source}
          <div class="chat-source-label mb-1 select-none text-xs font-semibold tracking-wider text-skin-faint">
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
        {#if activityActive}
          <ToolActivity
            title={t('chat-tool-activity')}
            expanded={activityExpanded}
            collapsedByUser={activityCollapsedByUser}
            status={activityStatus}
            onToggle={toggleActivity}
          >
            {#each activityBlocks as block (block.id)}
              {@render renderBlock(block)}
            {/each}
          </ToolActivity>
        {/if}
        {#if response === 'saved'}
          <div class="chat-message-content"></div>
        {:else}
          {#each visibleBlocks as block (block.id)}
            {@render renderBlock(block)}
          {/each}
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
      {#if !user && retry}
        <MessageAction name="Redo" disabled={retryDisabled} label="Retry" title={t('chat-regenerate-response')} run={retry} />
      {/if}
      {#if usage && breakdown}
        <span
          class="chat-token-usage ml-auto select-none whitespace-nowrap rounded-skin-sm bg-skin-soft px-2 py-0.5 text-xs font-medium text-skin-muted"
          title={breakdown}>↑{formatTokenCount(usage.promptTokens)}{cacheLabel} ↓{formatTokenCount(usage.completionTokens)}</span
        >
      {/if}
    </div>
  {/if}
</ChatBlock>

<style>
  .message-images {
    --image-gap: 0.375rem;
    gap: var(--image-gap);
    align-items: center;
  }
  .message-images > :global(.chat-image-thumbnail:not(:only-child)) {
    max-width: calc((100% - var(--image-gap)) / 2);
  }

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
