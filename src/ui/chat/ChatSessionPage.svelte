<script lang="ts">
  import { flushSync } from 'svelte';
  import EmptyState from './EmptyState.svelte';
  import Message from './Message.svelte';
  import TurnNavigator from './TurnNavigator.svelte';
  import type { ChatViewCommands, SessionTranscriptEntry } from '../../types/chatUIMessage';
  import type { SessionPageProps } from './contract';

  const { sidebar, t, turnLabel, translationLabel, empty, commands, itemId, renderUserMarkdown, copyEntry }: SessionPageProps = $props();
  let shell = $state<HTMLElement>();
  let messageContainer = $state<HTMLElement>();
  let emptyView = $state<EmptyState>();
  let entries = $state.raw<readonly SessionTranscriptEntry[]>([]);
  let overrideItemId = $state<number | undefined>(undefined);
  const currentItemId = $derived(overrideItemId ?? itemId);
  const itemElements = new Map<string, HTMLElement>();

  export function elements() {
    return { shell: shell!, messageContainer: messageContainer! };
  }
  export function refreshEmpty() {
    emptyView?.refresh();
  }
  export function setEntries(next: readonly SessionTranscriptEntry[], nextItemId?: number) {
    flushSync(() => {
      entries = next;
      if (nextItemId !== undefined) overrideItemId = nextItemId;
    });
  }
  export function getEntryElement(id: string): HTMLElement | undefined {
    return itemElements.get(id);
  }
  export function clearMessages() {
    flushSync(() => {
      entries = [];
      itemElements.clear();
    });
  }

  function handleCopy(entry: SessionTranscriptEntry, markdown: boolean): boolean {
    const el = itemElements.get(entry.id);
    if (copyEntry) return copyEntry(entry, el, markdown);
    if (!commands) return false;
    if (entry.kind === 'user') return commands.copyText(entry.text ?? '');
    if (markdown) return commands.copyText(entry.snapshot.answerMarkdown);
    return commands.copyText(entry.snapshot.answerMarkdown);
  }

  function handleOpenUserImage(entry: Extract<SessionTranscriptEntry, { kind: 'user' }>, index: number) {
    if (!entry.images?.length || !commands) return;
    const anchor = itemElements.get(entry.id) ?? messageContainer;
    if (anchor) commands.openImage(anchor, entry.images, index);
  }
</script>

<div bind:this={shell} class="chat-turn-navigator-shell">
  <div
    bind:this={messageContainer}
    tabindex="-1"
    class={['message-container flex select-text flex-col overflow-y-auto pb-7 outline-none', sidebar ? 'overflow-x-auto' : 'overflow-x-hidden px-1']}
  >
    {#each entries as entry (entry.id)}
      {#if entry.kind === 'user'}
        <Message
          bind:element={() => itemElements.get(entry.id), (el) => (el ? itemElements.set(entry.id, el) : itemElements.delete(entry.id))}
          {t}
          user={true}
          text={entry.text}
          images={entry.images}
          reference={entry.reference}
          locate={commands?.locateReference?.(entry.referenceLocation)}
          references={entry.references?.map((r) => ({ ...r, locate: commands?.locateReference?.(r.location) }))}
          {renderUserMarkdown}
          openImage={(index) => handleOpenUserImage(entry, index)}
          copy={(markdown) => handleCopy(entry, markdown)}
        />
      {:else}
        <Message
          bind:element={() => itemElements.get(entry.id), (el) => (el ? itemElements.set(entry.id, el) : itemElements.delete(entry.id))}
          {t}
          user={false}
          response={entry.saved ? 'saved' : 'streaming'}
          snapshot={entry.snapshot}
          itemId={currentItemId}
          {commands}
          copy={(markdown) => handleCopy(entry, markdown)}
        />
      {/if}
    {/each}
  </div>
  {#if shell && messageContainer}
    <TurnNavigator {shell} {messageContainer} {t} {turnLabel} {translationLabel} />
    {#if empty}
      <EmptyState bind:this={emptyView} {t} container={messageContainer} {...empty} />
    {/if}
  {/if}
</div>

<style>
  .chat-turn-navigator-shell {
    position: relative;
    /* The transcript and navigator share the first row. Reserving a second
       row leaves the absolute background stable even in a very short pane. */
    display: grid;
    grid-template: minmax(0, 1fr) var(--chat-composer-height, 0px) / minmax(0, 1fr);
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .message-container {
    grid-area: 1 / 1;
    min-width: 0;
    min-height: 0;
  }

  .message-container :global(::highlight(zaibar-find)) {
    background-color: #ffe066;
    color: #1f1f1f;
  }
  .message-container :global(::highlight(zaibar-find-current)) {
    background-color: #ff8c1a;
    color: #1f1f1f;
  }

  .message-container :global(::selection) {
    background: var(--za-accent-soft, rgba(244, 63, 94, 0.22));
    color: var(--za-accent-soft-ink, inherit);
  }
</style>
