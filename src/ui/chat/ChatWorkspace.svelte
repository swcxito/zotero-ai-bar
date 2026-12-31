<script lang="ts">
  import { flushSync, onDestroy, untrack } from 'svelte';
  import ShadowHost from '../shared/ShadowHost.svelte';
  import ChatSessionPage from './ChatSessionPage.svelte';
  import Composer from './Composer.svelte';
  import Header from './Header.svelte';
  import HistoryPanel from './HistoryPanel.svelte';
  import type { ComposerView, HeaderData, SessionPageProps, SessionPageView, WorkspaceHistoryEntry, WorkspaceMode, WorkspaceProps } from './contract';

  const {
    sidebar,
    styleUrl,
    stylesheets = [],
    composerStylesheets,
    skin,
    header: initialHeader,
    composer: composerProps,
    createPage,
  }: WorkspaceProps = $props();
  let header: HTMLElement;
  let deck: HTMLElement;
  let historyHost: HTMLElement;
  let inputHost = $state<HTMLElement>();
  let headerData = $state.raw<HeaderData | undefined>(untrack(() => initialHeader));
  let historyEntry = $state.raw<WorkspaceHistoryEntry | undefined>();
  let composerInstance = $state<ReturnType<typeof Composer>>();
  let pages = $state.raw<string[]>([]);
  const pageConfigs = new Map<string, SessionPageProps>();
  const pageInstances = new Map<string, ReturnType<typeof ChatSessionPage>>();
  let active = $state('');
  let mode = $state<WorkspaceMode>('chat');
  let target: WorkspaceMode | undefined;
  let switching = $state(false);
  let sequence = 0;
  let animations: Animation[] = [];
  let entrance: Animation | undefined;
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // The composer overlays the full page. Only the scrollable conversation
  // and its navigator need to stop at the composer's top edge.
  $effect(() => {
    if (!inputHost) return;
    const observer = new inputHost.ownerDocument.defaultView!.ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize[0].blockSize + 'px';
      if (deck.style.getPropertyValue('--chat-composer-height') === height) return;
      const messages = pageInstances.get(active)?.elements().messageContainer;
      const pinned = messages && messages.scrollHeight - messages.clientHeight - messages.scrollTop <= 1;
      deck.style.setProperty('--chat-composer-height', height);
      if (messages && pinned) messages.scrollTop = messages.scrollHeight;
    });
    observer.observe(inputHost, { box: 'border-box' });
    return () => observer.disconnect();
  });

  export function hosts() {
    return { header, deck, historyHost, inputHost: inputHost! };
  }

  export function composer(): ComposerView | undefined {
    const app = composerInstance;
    if (!app) return undefined;
    return {
      element: app.element,
      setHint: (...args) => flushSync(() => app.setHint(...args)),
      setContext: (context) => flushSync(() => app.setContext(context)),
      setImages: (images) => flushSync(() => app.setImages(images)),
      setTokens: (...args) => flushSync(() => app.setTokens(...args)),
      setStreaming: (running) => flushSync(() => app.setStreaming(running)),
      clearDraft: () => flushSync(() => app.clearDraft()),
      destroy() {},
    };
  }

  export function pageView(id: string): SessionPageView | undefined {
    const app = pageInstances.get(id);
    if (!app) return undefined;
    return {
      ...app.elements(),
      refreshEmpty: app.refreshEmpty,
      setEntries: app.setEntries,
      getEntryElement: app.getEntryElement,
      clearMessages: app.clearMessages,
      destroy() {},
    };
  }

  export function setHeader(data: HeaderData) {
    flushSync(() => {
      headerData = data;
    });
  }

  export function setHistory(entry: WorkspaceHistoryEntry | undefined) {
    flushSync(() => {
      historyEntry = entry;
    });
  }

  export function select(id: string) {
    const previous = active;
    flushSync(() => {
      if (!pages.includes(id)) {
        if (createPage) pageConfigs.set(id, createPage(id));
        pages = [...pages, id];
      }
      active = id;
    });
    const page = deck.querySelector<HTMLElement>(':scope > [data-active="true"]')!;
    if (previous !== id) {
      entrance?.cancel();
      const source = (key: string) => (key.includes(':') ? key.slice(key.indexOf(':') + 1) : '');
      const article = sidebar && source(previous) && source(id) && source(previous) !== source(id);
      if (!reduced())
        entrance = page.animate(
          [
            { opacity: 0, transform: article ? 'translateX(10px)' : 'translateX(4px)' },
            { opacity: 1, transform: 'translateX(0)' },
          ],
          { duration: article ? 210 : 140, easing: 'cubic-bezier(0.22,1,0.36,1)' }
        );
    }
    return page;
  }

  export function remove(id: string) {
    flushSync(() => {
      pages = pages.filter((key) => key !== id);
      pageConfigs.delete(id);
      pageInstances.delete(id);
    });
  }

  function stop() {
    sequence++;
    animations.forEach((animation) => animation.cancel());
    animations = [];
  }
  onDestroy(() => {
    stop();
    entrance?.cancel();
  });

  export function show(next: WorkspaceMode, layout: () => void, done: () => void) {
    const animate = target !== undefined && target !== next && next !== 'preview' && target !== 'preview' && !reduced();
    target = next;
    stop();
    const owner = sequence;
    const apply = () => {
      flushSync(() => {
        mode = next;
        switching = animate;
      });
      layout();
    };
    if (!animate) {
      apply();
      done();
      return;
    }
    flushSync(() => {
      switching = true;
    });
    const fade = async (entering: boolean) => {
      const offset = (next === 'history') === entering ? 6 : -6;
      const frames = [
        { opacity: 0, transform: 'translateX(' + offset + 'px)' },
        { opacity: 1, transform: 'translateX(0)' },
      ];
      const nodes = mode === 'history' ? [historyHost] : [deck, inputHost!];
      animations = nodes.map((node) =>
        node.animate(entering ? frames : frames.slice().reverse(), { duration: entering ? 110 : 70, easing: 'ease-out' })
      );
      await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
    };
    void fade(false).then(async () => {
      if (owner !== sequence) return;
      apply();
      await fade(true);
      if (owner !== sequence) return;
      flushSync(() => {
        switching = false;
      });
      done();
    });
  }
</script>

<div bind:this={header} class={sidebar ? 'zaibar-sidepane-header' : 'zaibar-window-header'}>
  {#if headerData}
    <Header data={headerData} />
  {/if}
</div>
<div class="zaibar-workspace-stage">
  <div
    bind:this={deck}
    id={sidebar ? 'zaibar-sidepane-deck' : undefined}
    class={['zaibar-workspace-deck', !sidebar && 'zaibar-window-deck']}
    style:display={mode === 'history' ? 'none' : 'flex'}
    style:pointer-events={switching ? 'none' : undefined}
  >
    {#each pages as id (id)}
      <div
        data-session-id={id}
        data-active={String(id === active)}
        class={['zaibar-workspace-page', !sidebar && 'zaibar-window-session-page gap-2']}
        style:display={id === active ? 'flex' : 'none'}
      >
        {#if createPage}
          {@const pageProps = pageConfigs.get(id)!}
          {#if sidebar}
            <ShadowHost enabled={true} id="ai-bar-chat-root" class="zaibar-sidebar-chat-root" {stylesheets} {styleUrl} {skin}>
              <ChatSessionPage
                bind:this={() => pageInstances.get(id), (instance) => (instance ? pageInstances.set(id, instance) : pageInstances.delete(id))}
                {...pageProps}
              />
            </ShadowHost>
          {:else}
            <ChatSessionPage
              bind:this={() => pageInstances.get(id), (instance) => (instance ? pageInstances.set(id, instance) : pageInstances.delete(id))}
              {...pageProps}
            />
          {/if}
        {:else if sidebar}
          <div id="ai-bar-chat-root" class="zaibar-sidebar-chat-root"></div>
        {/if}
      </div>
    {/each}
  </div>
  <div
    bind:this={historyHost}
    id={sidebar ? 'zaibar-sidepane-history' : undefined}
    class={['zaibar-workspace-history', !sidebar && 'zaibar-window-history']}
    data-visible={String(mode === 'history')}
    style:display={mode === 'history' ? 'flex' : 'none'}
    style:pointer-events={switching ? 'none' : undefined}
  >
    {#if historyEntry}
      {#key historyEntry.key}
        <HistoryPanel {...historyEntry.props} />
      {/key}
    {/if}
  </div>
  {#if composerProps}
    <ShadowHost
      enabled={sidebar}
      bind:element={inputHost}
      id={sidebar ? 'zaibar-sidepane-shared-input' : undefined}
      class={['zaibar-workspace-input', !sidebar && 'zaibar-window-shared-input']}
      display={mode === 'chat' ? 'block' : 'none'}
      pointerEvents={switching ? 'none' : undefined}
      {styleUrl}
      stylesheets={composerStylesheets ?? stylesheets}
      {skin}
    >
      <Composer bind:this={composerInstance} {...composerProps} />
    </ShadowHost>
  {:else}
    <div
      bind:this={inputHost}
      id={sidebar ? 'zaibar-sidepane-shared-input' : undefined}
      class={['zaibar-workspace-input', !sidebar && 'zaibar-window-shared-input']}
      style:display={mode === 'chat' ? 'block' : 'none'}
      style:pointer-events={switching ? 'none' : undefined}
    ></div>
  {/if}
</div>

<style>
  .zaibar-workspace-stage {
    display: grid;
    grid-template: minmax(0, 1fr) / minmax(0, 1fr);
    flex: 1 1 0%;
    min-height: 0;
    min-width: 0;
  }
  .zaibar-workspace-stage > :global(*) {
    grid-area: 1 / 1;
  }
  .zaibar-workspace-deck,
  .zaibar-workspace-page,
  .zaibar-workspace-history,
  :global(.zaibar-workspace-input) {
    min-width: 0;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  .zaibar-workspace-deck {
    isolation: isolate;
    min-height: 0;
    flex-direction: column;
  }
  .zaibar-workspace-page {
    height: 100%;
    min-height: 0;
    flex-direction: column;
    overflow: hidden;
  }
  :global(.zaibar-sidebar-chat-root) {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    gap: 8px;
    padding-top: 8px;
    width: 100%;
    contain: inline-size;
  }
  .zaibar-workspace-history {
    min-height: 0;
    overflow: hidden;
  }
  :global(.zaibar-workspace-input) {
    align-self: end;
    z-index: 1;
    overflow: visible;
  }
  .zaibar-sidepane-header {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 6px 4px 0;
    border-bottom: 1px solid var(--za-line, var(--color-border, #d9dfe3));
    user-select: none;
  }
  .zaibar-window-header {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 34px;
    border-bottom: 1px solid var(--za-line, rgba(127, 127, 127, 0.25));
    padding-bottom: 5px;
  }
</style>
