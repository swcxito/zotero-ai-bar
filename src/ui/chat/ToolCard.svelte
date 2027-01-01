<script module lang="ts">
  const ICON_MAP: Record<string, string> = {
    grep: 'Search',
    read: 'Book',
    get_selected_items: 'Book',
    get_items: 'Book',
    get_figure: 'Screenshot',
    glob: 'FolderOpen',
    tree: 'Tree',
    search_papers: 'Search',
    web_search: 'Search',
    google_search: 'Search',
    add_paper: 'Add',
    ask_user: 'CircleQuestion',
    translate: 'Translate',
    capture_page: 'Screenshot',
    thinking: 'Brain',
  };
</script>

<script lang="ts">
  import type { ToolDetails } from './contract';
  import Icon from '../shared/Icon.svelte';
  import { syncInert } from '../shared/syncInert';
  import { flushSync } from 'svelte';

  let {
    name,
    label,
    running = false,
    openPage,
    summary,
    details,
    expanded = $bindable(false),
    isReasoning = false,
    onToggle,
    resolvePayload,
    openImage,
    onElement,
  }: {
    name: string;
    label?: string;
    running?: boolean;
    openPage?: (id: number, page: number) => void;
    summary: string;
    details: ToolDetails;
    expanded?: boolean;
    isReasoning?: boolean;
    onToggle?: (next: boolean) => void;
    resolvePayload?: (payloadRef: string) => string | undefined;
    openImage?: (anchor: HTMLElement, images: string[], index: number) => void;
    onElement?: (el: HTMLElement) => void;
  } = $props();

  let rootEl = $state<HTMLElement>();

  function report(el: HTMLElement) {
    rootEl = el;
    onElement?.(el);
  }

  function handleToggle() {
    const next = !expanded;
    if (onToggle) {
      onToggle(next);
    } else {
      flushSync(() => (expanded = next));
    }
  }

  // Lazy-resolve deferred heavy tool payloads only when expanded (or for images).
  const resolvedDeferredText = $derived(
    typeof details === 'object' && details.kind === 'deferred-text' ? (expanded ? (resolvePayload?.(details.payloadRef) ?? details.preview) : '') : ''
  );

  const resolvedGrepResults = $derived(
    typeof details === 'object' && details.kind === 'grep'
      ? details.results !== undefined
        ? details.results
        : expanded && details.payloadRef
          ? (resolvePayload?.(details.payloadRef) ?? '')
          : ''
      : ''
  );

  const resolvedImageSrc = $derived(
    typeof details === 'object' && details.kind === 'image'
      ? details.src || (details.payloadRef ? resolvePayload?.(details.payloadRef) : undefined)
      : undefined
  );

  function reasoning(target: HTMLElement, text: string) {
    const node = target.ownerDocument.createTextNode(text);
    target.replaceChildren(node);
    return {
      update(next: string) {
        if (next.length > node.length && next.startsWith(node.data)) {
          node.appendData(next.slice(node.length));
        } else if (next !== node.data) {
          node.data = next;
        }
        const panel = target.closest('.tool-call-details');
        if (panel) panel.scrollTop = panel.scrollHeight;
      },
    };
  }
</script>

<div
  use:report
  class={[
    'tool-call-box my-2 w-full overflow-hidden rounded-skin-sm border border-skin-control bg-skin-surface text-skin-base',
    isReasoning && 'chat-reasoning',
  ]}
>
  <button
    type="button"
    class="tool-call-header flex w-full cursor-pointer select-none items-center gap-2 p-2 text-left"
    aria-expanded={expanded}
    onclick={handleToggle}
  >
    <span class="tool-call-icon flex shrink-0 items-center justify-center" aria-busy={running}>
      {#if running}<span class="size-3 animate-spin rounded-full border-2 border-current border-r-transparent motion-reduce:animate-none"
        ></span>{:else}<Icon name={ICON_MAP[name] || 'Wrench'} />{/if}
    </span>
    <span class="tool-call-name shrink-0 text-xs font-semibold leading-none text-skin-base">{label || name}</span>
    <span class="tool-call-summary truncate text-xs leading-none text-skin-muted">{summary}</span>
    <span
      class="tool-call-chevron ml-auto flex shrink-0 items-center justify-center text-skin-muted transition-transform duration-300"
      class:rotate-180={expanded}><Icon name="Chevron" /></span
    >
  </button>
  <div
    use:syncInert={!expanded}
    class={[
      'tool-call-details transition-all duration-300',
      expanded ? 'max-h-[32rem] overflow-y-auto overflow-x-hidden' : 'max-h-0 overflow-hidden',
    ]}
  >
    <div
      class="tool-call-details-inner p-2 font-mono text-xs text-skin-base"
      class:whitespace-pre-wrap={typeof details === 'string' || (typeof details === 'object' && details.kind === 'deferred-text')}
    >
      {#if typeof details === 'string'}
        {details}
      {:else if details.kind === 'deferred-text'}
        {resolvedDeferredText}
      {:else if details.kind === 'reasoning'}
        <div class="chat-reasoning-text whitespace-pre-wrap" use:reasoning={details.text}></div>
      {:else if details.kind === 'grep'}
        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap gap-x-3 gap-y-1.5 border-b border-skin-line pb-2">
            {#each details.params as param}<span class="inline-flex items-center rounded-skin-sm bg-skin-soft px-1.5 text-skin-muted">{param}</span
              >{/each}
          </div>
          <div class="whitespace-pre-wrap">{resolvedGrepResults}</div>
        </div>
      {:else if details.kind === 'figures'}
        {@const figure = details}
        {#if figure.title}<div class="mb-2">{figure.title}</div>{/if}
        {#each figure.pages as page}
          {@const src = resolvePayload?.(page.payloadRef)}
          {#if src}
            <button type="button" onclick={(event) => openImage?.(rootEl ?? event.currentTarget, [src], 0)}>
              <img {src} alt={summary} class="max-h-96 max-w-full cursor-pointer rounded-skin-sm object-contain" />
            </button>
          {/if}
          <button class="block cursor-pointer underline" type="button" onclick={() => openPage?.(figure.attachmentId, page.pageNumber)}
            >p. {page.pageNumber}</button
          >
        {/each}
        <div class="mt-1 whitespace-pre-wrap">{figure.caption}</div>
      {:else if details.kind === 'image'}
        {#if resolvedImageSrc}
          <button
            type="button"
            onclick={(event) => {
              if (details.open) details.open();
              else if (openImage && resolvedImageSrc) openImage(rootEl ?? event.currentTarget, [resolvedImageSrc], 0);
            }}
          >
            <img src={resolvedImageSrc} alt={summary} class="max-h-96 max-w-full cursor-pointer rounded-skin-sm object-contain" />
          </button>
        {/if}
      {:else if details.kind === 'error'}
        <span class="text-skin-danger">{details.message}</span>
      {:else if details.kind === 'answers'}
        <div class="flex flex-col gap-3">
          {#each details.answers as answer}
            <div class="flex flex-col gap-2 border-b border-skin-line pb-3 last:border-0">
              <div class="flex items-center gap-2 font-medium">
                <span class="shrink-0 text-skin-accent"><Icon name="CircleQuestion" /></span>{answer.question}
              </div>
              <div class="flex items-center gap-2">
                <span class="shrink-0 text-skin-success"><Icon name="MessageSquare" /></span>{[...answer.selectedOptions, answer.customInput]
                  .filter(Boolean)
                  .join(', ') || '—'}
              </div>
            </div>
          {/each}
        </div>
      {/if}
    </div>
  </div>
</div>
