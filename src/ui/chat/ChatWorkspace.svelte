<script lang="ts">
  import { flushSync, onDestroy } from 'svelte';
  import type { WorkspaceMode } from './contract';

  const { sidebar }: { sidebar: boolean } = $props();
  let header: HTMLElement;
  let deck: HTMLElement;
  let historyHost: HTMLElement;
  let inputHost: HTMLElement;
  let pages = $state.raw<string[]>([]);
  let active = $state('');
  let mode = $state<WorkspaceMode>('chat');
  let target: WorkspaceMode | undefined;
  let switching = $state(false);
  let sequence = 0;
  let animations: Animation[] = [];
  let entrance: Animation | undefined;
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  export function hosts() {
    return { header, deck, historyHost, inputHost };
  }
  export function select(id: string) {
    const previous = active;
    flushSync(() => {
      if (!pages.includes(id)) pages = [...pages, id];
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
      const nodes = mode === 'history' ? [historyHost] : [deck, inputHost];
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

<div bind:this={header} class={sidebar ? 'zaibar-sidepane-header' : 'zaibar-window-header'}></div>
<div
  bind:this={deck}
  id={sidebar ? 'zaibar-sidepane-deck' : undefined}
  class={['zaibar-workspace-deck', !sidebar && 'zaibar-window-deck flex min-h-0 flex-1 flex-col']}
  style:display={mode === 'history' ? 'none' : 'flex'}
  style:pointer-events={switching ? 'none' : undefined}
>
  {#each pages as id (id)}
    <div
      data-session-id={id}
      data-active={String(id === active)}
      class={['zaibar-workspace-page', !sidebar && 'zaibar-window-session-page flex h-full min-h-0 flex-col gap-2']}
      style:display={id === active ? 'flex' : 'none'}
    >
      {#if sidebar}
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
></div>
<div
  bind:this={inputHost}
  id={sidebar ? 'zaibar-sidepane-shared-input' : undefined}
  class={['zaibar-workspace-input', !sidebar && 'zaibar-window-shared-input']}
  style:display={mode === 'chat' ? 'block' : 'none'}
  style:pointer-events={switching ? 'none' : undefined}
></div>

<style>
  .zaibar-workspace-deck,
  .zaibar-workspace-page,
  .zaibar-workspace-history,
  .zaibar-workspace-input {
    min-width: 0;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  .zaibar-workspace-deck {
    flex: 1 1 0%;
    min-height: 0;
    flex-direction: column;
  }
  .zaibar-workspace-page {
    height: 100%;
    min-height: 0;
    flex-direction: column;
    overflow: hidden;
  }
  .zaibar-sidebar-chat-root {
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
    flex: 1 1 auto;
    min-height: 0;
    overflow: hidden;
  }
  .zaibar-workspace-input {
    flex: 0 0 auto;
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
