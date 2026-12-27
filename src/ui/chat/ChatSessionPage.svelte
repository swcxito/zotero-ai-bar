<script lang="ts">
  import { flushSync } from 'svelte';
  import EmptyState from './EmptyState.svelte';
  import Message from './Message.svelte';
  import TurnNavigator from './TurnNavigator.svelte';
  import type { MessageProps, MessageView, SessionPageProps } from './contract';

  interface PageMessage {
    id: string;
    props: MessageProps;
  }

  const { sidebar, t, turnLabel, translationLabel, empty }: SessionPageProps = $props();
  let shell = $state<HTMLElement>();
  let messageContainer = $state<HTMLElement>();
  let emptyView = $state<EmptyState>();
  let items = $state.raw<PageMessage[]>([]);
  const views = new Map<string, ReturnType<typeof Message>>();
  const itemElements = new Map<string, HTMLElement>();
  let nextId = 0;

  function toView(id: string): MessageView {
    const get = () => views.get(id)!;
    return {
      beginOutput: () => get().beginOutput(),
      disableRetry: () => get().disableRetry(),
      finish: (...args) => get().finish(...args),
      ensureTextSegment: () => get().ensureTextSegment(),
      dropEmptyTextSegments: () => get().dropEmptyTextSegments(),
      updateTextSegment: (...args) => get().updateTextSegment(...args),
      addTool: (...args) => get().addTool(...args),
      updateTool: (...args) => get().updateTool(...args),
      addReasoning: (...args) => get().addReasoning(...args),
      addAsk: (...args) => get().addAsk(...args),
      resolveAsk: (...args) => get().resolveAsk(...args),
      removeBlock: (...args) => get().removeBlock(...args),
      upsertTranslation: (...args) => get().upsertTranslation(...args),
      clearTranslation: () => get().clearTranslation(),
      addToolTranslation: (...args) => get().addToolTranslation(...args),
      setActivityStatus: (...args) => get().setActivityStatus(...args),
      foldActivity: () => get().foldActivity(),
      destroy: () => removeMessage(id),
    };
  }

  export function elements() {
    return { shell: shell!, messageContainer: messageContainer! };
  }
  export function refreshEmpty() {
    emptyView?.refresh();
  }
  export function insertMessages(batch: MessageProps[], position: 'start' | 'end') {
    const added = Array.from(batch, (props) => ({ id: `msg-${++nextId}`, props }));
    flushSync(() => {
      items = position === 'start' ? [...added, ...items] : [...items, ...added];
    });
    return added.map(({ id }) => ({ id, element: itemElements.get(id)!, view: toView(id) }));
  }
  export function removeMessage(id: string) {
    flushSync(() => {
      items = items.filter((item) => item.id !== id);
      views.delete(id);
      itemElements.delete(id);
    });
  }
  export function clearMessages() {
    flushSync(() => {
      items = [];
      views.clear();
      itemElements.clear();
    });
  }
</script>

<div bind:this={shell} class="chat-turn-navigator-shell">
  <div
    bind:this={messageContainer}
    tabindex="-1"
    class={[
      'message-container flex min-h-0 min-w-0 flex-1 select-text flex-col overflow-y-auto pb-7 outline-none',
      sidebar ? 'overflow-x-auto' : 'overflow-x-hidden px-1',
    ]}
  >
    {#each items as item (item.id)}
      <Message
        bind:this={() => views.get(item.id), (instance) => (instance ? views.set(item.id, instance) : views.delete(item.id))}
        bind:element={() => itemElements.get(item.id), (el) => (el ? itemElements.set(item.id, el) : itemElements.delete(item.id))}
        {...item.props}
      />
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
    display: flex;
    flex: 1 1 auto;
    width: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .message-container {
    flex: 1 1 0%;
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
