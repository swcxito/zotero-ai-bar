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
  import type { ToolData, ToolDetails } from './contract';
  import ChatBlock from './ChatBlock.svelte';
  import Icon from '../shared/Icon.svelte';
  import { flushSync, untrack } from 'svelte';
  const { root, initial }: { root?: HTMLElement; initial: ToolData } = $props();
  let data = $state.raw(untrack(() => initial));
  let expanded = $state(untrack(() => initial.expanded));
  export function update(summary: string, details: ToolDetails = data.details, expand?: boolean) {
    data = { ...data, summary, details };
    if (expand !== undefined) expanded = expand;
  }
  function reasoning(target: HTMLElement, text: string) {
    const node = target.ownerDocument.createTextNode(text);
    target.append(node);
    return {
      update(next: string) {
        node.appendData(next.slice(node.length));
        const panel = target.closest('.tool-call-details');
        if (panel) panel.scrollTop = panel.scrollHeight;
      },
    };
  }
</script>

<ChatBlock
  target={root}
  classes="tool-call-box my-2 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800"
>
  <button
    type="button"
    class="tool-call-header flex w-full cursor-pointer select-none items-center gap-2 p-2 text-left"
    aria-expanded={expanded}
    onclick={() => flushSync(() => (expanded = !expanded))}
  >
    <span class="tool-call-icon flex shrink-0 items-center justify-center"><Icon name={ICON_MAP[data.name] || 'Wrench'} /></span>
    <span class="tool-call-name shrink-0 text-xs font-semibold leading-none text-slate-600 dark:text-zinc-300">{data.name}</span>
    <span class="tool-call-summary truncate text-xs leading-none text-slate-500 dark:text-zinc-400">{data.summary}</span>
    <span
      class="tool-call-chevron ml-auto flex shrink-0 items-center justify-center transition-transform duration-300"
      class:rotate-180={expanded}><Icon name="Chevron" /></span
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
      class:whitespace-pre-wrap={typeof data.details === 'string'}
    >
      {#if typeof data.details === 'string'}
        {data.details}
      {:else if data.details.kind === 'reasoning'}
        <div class="chat-reasoning-text whitespace-pre-wrap" use:reasoning={data.details.text}></div>
      {:else if data.details.kind === 'grep'}
        <div class="flex flex-col gap-2">
          <div class="flex flex-wrap gap-x-3 gap-y-1.5 border-b border-slate-200 pb-2 dark:border-zinc-700">
            {#each data.details.params as param}<span
                class="inline-flex items-center rounded-md bg-slate-200/70 px-1.5 text-slate-600 dark:bg-zinc-700/70 dark:text-zinc-300">{param}</span
              >{/each}
          </div>
          <div class="whitespace-pre-wrap">{data.details.results}</div>
        </div>
      {:else if data.details.kind === 'image'}
        <button type="button" onclick={data.details.open}
          ><img src={data.details.src} alt={data.summary} class="max-h-96 max-w-full cursor-pointer rounded-lg object-contain" /></button
        >
      {:else if data.details.kind === 'error'}
        <span class="text-red-600 dark:text-red-400">{data.details.message}</span>
      {:else if data.details.kind === 'answers'}
        <div class="flex flex-col gap-3">
          {#each data.details.answers as answer}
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
</ChatBlock>
