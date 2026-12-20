<script module lang="ts">
  const ICON_MAP: Record<string, string> = {
    grep: 'Search',
    read: 'Book',
    get_selected_items: 'Book',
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
  import { flushSync } from 'svelte';
  let {
    name,
    summary,
    details,
    expanded = $bindable(false),
    isReasoning = false,
    reasoningNode,
    onElement,
  }: {
    name: string;
    summary: string;
    details: ToolDetails;
    expanded?: boolean;
    isReasoning?: boolean;
    reasoningNode?: Text;
    onElement?: (el: HTMLElement) => void;
  } = $props();

  function report(el: HTMLElement) {
    onElement?.(el);
  }

  function reasoning(target: HTMLElement, text: string) {
    const node = reasoningNode ?? target.ownerDocument.createTextNode(text);
    if (node.data !== text) node.data = text;
    target.replaceChildren(node);
    return {
      update(next: string) {
        if (next.length > node.length) {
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
    'tool-call-box my-2 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800',
    isReasoning && 'chat-reasoning',
  ]}
>
  <button
    type="button"
    class="tool-call-header flex w-full cursor-pointer select-none items-center gap-2 p-2 text-left"
    aria-expanded={expanded}
    onclick={() => flushSync(() => (expanded = !expanded))}
  >
    <span class="tool-call-icon flex shrink-0 items-center justify-center"><Icon name={ICON_MAP[name] || 'Wrench'} /></span>
    <span class="tool-call-name shrink-0 text-xs font-semibold leading-none text-slate-600 dark:text-zinc-300">{name}</span>
    <span class="tool-call-summary truncate text-xs leading-none text-slate-500 dark:text-zinc-400">{summary}</span>
    <span class="tool-call-chevron ml-auto flex shrink-0 items-center justify-center transition-transform duration-300" class:rotate-180={expanded}
      ><Icon name="Chevron" /></span
    >
  </button>
  <div
    class={[
      'tool-call-details transition-all duration-300',
      expanded ? 'max-h-[32rem] overflow-y-auto overflow-x-hidden' : 'max-h-0 overflow-hidden',
    ]}
  >
    <div
      class="tool-call-details-inner p-2 font-mono text-xs text-slate-700 dark:text-zinc-200"
      class:whitespace-pre-wrap={typeof details === 'string'}
    >
      {#if typeof details === 'string'}
        {details}
      {:else if details.kind === 'reasoning'}
        <div class="chat-reasoning-text whitespace-pre-wrap" use:reasoning={details.text}></div>
      {:else if details.kind === 'grep'}
        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap gap-x-3 gap-y-1.5 border-b border-slate-200 pb-2 dark:border-zinc-700">
            {#each details.params as param}<span
                class="inline-flex items-center rounded-md bg-slate-200/70 px-1.5 text-slate-600 dark:bg-zinc-700/70 dark:text-zinc-300">{param}</span
              >{/each}
          </div>
          <div class="whitespace-pre-wrap">{details.results}</div>
        </div>
      {:else if details.kind === 'image'}
        <button type="button" onclick={details.open}
          ><img src={details.src} alt={summary} class="max-h-96 max-w-full cursor-pointer rounded-lg object-contain" /></button
        >
      {:else if details.kind === 'error'}
        <span class="text-red-600 dark:text-red-400">{details.message}</span>
      {:else if details.kind === 'answers'}
        <div class="flex flex-col gap-3">
          {#each details.answers as answer}
            <div class="flex flex-col gap-2 border-b border-slate-200 pb-3 last:border-0 dark:border-zinc-700">
              <div class="flex items-center gap-2 font-medium">
                <span class="shrink-0 text-rose-500"><Icon name="CircleQuestion" /></span>{answer.question}
              </div>
              <div class="flex items-center gap-2">
                <span class="shrink-0 text-emerald-500"><Icon name="MessageSquare" /></span>{[...answer.selectedOptions, answer.customInput]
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
