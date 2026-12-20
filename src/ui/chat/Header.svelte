<script lang="ts">
  import type { HeaderData, WorkspaceKind } from './contract';
  import { flushSync, onMount, untrack } from 'svelte';
  import Icon from '../shared/Icon.svelte';

  const { data }: { data: HeaderData } = $props();
  let current = $state.raw<HeaderData>(untrack(() => data));
  $effect(() => {
    current = data;
  });
  export function update(next: HeaderData) {
    flushSync(() => {
      current = next;
    });
  }

  const sidebar = $derived(current.sidebar);
  const t = $derived(current.t);
  const contentUrl = $derived(current.contentUrl);
  const switchTitle = $derived(t(current.blocked ? 'chat-host-switch-busy' : sidebar ? 'chat-host-switch-to-window' : 'chat-host-switch-to-sidebar'));
  const newTitle = $derived(t(current.supportsHistory ? 'history-new-chat' : 'sidepane-clear-tooltip'));
  const entries = $derived.by(() => {
    const { hasArticle, translationVisible } = current;
    const kinds: WorkspaceKind[] = [];
    if (hasArticle || !sidebar) kinds.push('article');
    if (hasArticle && translationVisible) kinds.push('translation');
    kinds.push('global-agent');
    return kinds.map((kind) => ({
      kind,
      disabled: kind === 'article' && !hasArticle,
      label: t(kind === 'article' && !hasArticle ? 'workspace-no-article' : `workspace-${kind}`),
    }));
  });

  let tabs: HTMLElement;
  function positionHighlight() {
    if (!tabs) return;
    const active = tabs.querySelector<HTMLElement>(':scope > [data-active="true"]');
    if (!active) {
      tabs.dataset.highlightVisible = 'false';
      return;
    }
    const container = tabs.getBoundingClientRect();
    const target = active.getBoundingClientRect();
    if (!container.width || !target.width) return;
    tabs.style.setProperty('--zaibar-tab-x', `${target.left - container.left}px`);
    tabs.style.setProperty('--zaibar-tab-width', `${target.width}px`);
    tabs.style.setProperty('--zaibar-tab-height', `${target.height}px`);
    tabs.dataset.highlightVisible = 'true';
    if (tabs.dataset.highlightReady !== 'true') {
      tabs.ownerDocument.defaultView?.requestAnimationFrame(() => {
        if (tabs?.isConnected) tabs.dataset.highlightReady = 'true';
      });
    }
  }
  onMount(() => {
    const ResizeObserverClass = tabs.ownerDocument.defaultView?.ResizeObserver;
    if (!ResizeObserverClass) return;
    const observer = new ResizeObserverClass(positionHighlight);
    observer.observe(tabs);
    return () => observer.disconnect();
  });
  $effect(() => {
    void entries;
    void current.active;
    void current.preview;
    positionHighlight();
  });
</script>

{#snippet glyph(name: string)}
  <img
    alt=""
    class="zaibar-header-glyph"
    src={name === 'clear' ? 'chrome://zotero/skin/16/universal/empty-trash.svg' : contentUrl + 'icons/' + name + '.svg'}
  />
{/snippet}

<div bind:this={tabs} class={sidebar ? 'zaibar-workspace-tabs' : 'zaibar-window-tabs'}>
  {#each entries as tab (tab.kind)}
    <button
      type="button"
      class={sidebar ? 'zaibar-workspace-tab' : 'zaibar-window-tab'}
      disabled={tab.disabled}
      title={tab.label}
      data-active={String(current.active === tab.kind)}
      aria-pressed={current.active === tab.kind}
      onclick={() => current.select(tab.kind)}
    >
      <span class={sidebar ? 'zaibar-workspace-tab-icon' : 'zaibar-window-tab-icon'}>
        {#if tab.kind === 'article'}<img src={contentUrl + 'icons/favicon.svg'} alt="" width="16" height="16" />
        {:else}<Icon name={tab.kind === 'translation' ? 'Translate' : 'Agent'} />{/if}
      </span>
      <span class={sidebar ? 'zaibar-workspace-tab-label' : 'zaibar-window-tab-label'}>{tab.label}</span>
      {#if tab.kind === 'translation'}
        <span
          role="button"
          tabindex="0"
          title={t('workspace-close-translation')}
          aria-label={t('workspace-close-translation')}
          class={sidebar ? 'zaibar-workspace-tab-close' : 'zaibar-window-tab-close'}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              current.closeTranslation();
            }
          }}
          onclick={(e) => {
            e.stopPropagation();
            current.closeTranslation();
          }}>×</span
        >
      {/if}
    </button>
  {/each}
  {#if current.preview}
    <button
      type="button"
      class={sidebar ? 'zaibar-workspace-tab' : 'zaibar-window-tab'}
      data-active={String(current.active === 'preview')}
      onclick={() => current.select('preview')}>皮肤预览</button
    >
  {/if}
</div>
<button
  type="button"
  class={[sidebar ? 'zaibar-sidepane-btn' : 'zaibar-window-clear', !sidebar && 'zaibar-window-history-button']}
  id={sidebar ? 'zaibar-sidepane-history-button' : undefined}
  title={t('history-title')}
  aria-label={t('history-title')}
  disabled={current.actionsDisabled}
  style:display={current.supportsHistory ? '' : 'none'}
  onclick={current.history}>{@render glyph('chat-history')}</button
>
<button
  type="button"
  class={[sidebar ? 'zaibar-sidepane-btn' : 'zaibar-window-clear', !sidebar && 'zaibar-window-new-chat']}
  id={sidebar ? 'zaibar-sidepane-new-chat-button' : undefined}
  title={newTitle}
  aria-label={newTitle}
  disabled={current.actionsDisabled}
  onclick={current.newChat}>{@render glyph(current.supportsHistory ? 'chat-new' : 'clear')}</button
>
<button
  type="button"
  class={[sidebar ? 'zaibar-sidepane-btn' : 'zaibar-window-clear', !sidebar && 'zaibar-window-host-switch']}
  id={sidebar ? 'zaibar-sidepane-host-switch-button' : undefined}
  title={switchTitle}
  aria-label={switchTitle}
  disabled={current.blocked}
  onclick={current.switchHost}>{@render glyph(sidebar ? 'chat-pop-out' : 'chat-dock-sidebar')}</button
>

<style>
  .zaibar-header-glyph {
    width: 1rem;
    height: 1rem;
    pointer-events: none;
    flex-shrink: 0;
    -moz-context-properties: fill, stroke;
    fill: currentColor;
    stroke: currentColor;
  }
  .zaibar-workspace-tabs {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    flex: 1;
  }
  .zaibar-workspace-tab {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    max-width: 150px;
    height: 28px;
    padding: 4px 7px;
    border: 0;
    border-radius: var(--za-small-radius, 6px);
    background: transparent;
    color: var(--za-muted, currentColor);
    cursor: pointer;
  }
  .zaibar-workspace-tab[data-active='true'] {
    color: var(--za-accent-soft-ink, currentColor);
    background: var(--za-soft, rgba(127, 127, 127, 0.16));
  }
  .zaibar-workspace-tab-icon,
  .zaibar-window-tab-icon {
    display: inline-flex;
    flex: 0 0 auto;
  }
  .zaibar-workspace-tab-label,
  .zaibar-window-tab-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .zaibar-workspace-tab-close {
    border: 0;
    padding: 0 2px;
    background: transparent;
    color: inherit;
    cursor: pointer;
    font-size: 14px;
  }
  .zaibar-sidepane-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex: 0 0 auto;
    width: 22px;
    height: 22px;
    margin: 0;
    padding: 3px;
    border: 0;
    border-radius: var(--za-small-radius, 5px);
    box-sizing: border-box;
    background-color: transparent;
    color: var(--za-muted, currentColor);
    cursor: pointer;
    -moz-context-properties: fill, stroke;
    fill: currentColor;
    stroke: currentColor;
  }
  .zaibar-sidepane-btn:hover:not(:disabled) {
    background-color: var(--za-soft, rgba(127, 127, 127, 0.14));
    color: var(--za-accent-soft-ink, currentColor);
  }
  .zaibar-sidepane-btn:disabled {
    cursor: default;
    opacity: 0.45;
  }
  .zaibar-window-tabs {
    display: flex;
    align-items: center;
    gap: 3px;
    min-width: 0;
    flex: 1;
  }
  .zaibar-window-tab {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    max-width: 220px;
    height: 29px;
    padding: 4px 8px;
    border: 0;
    border-radius: var(--za-small-radius, 7px);
    background: transparent;
    color: var(--za-muted, inherit);
    cursor: pointer;
    opacity: 0.85;
  }
  .zaibar-window-tab[data-active='true'] {
    background: var(--za-soft, rgba(127, 127, 127, 0.18));
    color: var(--za-accent-soft-ink, inherit);
    opacity: 1;
  }
  .zaibar-window-tab:disabled {
    cursor: default;
    opacity: 0.35;
  }
  .zaibar-window-tab-close {
    padding-left: 2px;
    font-size: 15px;
    line-height: 1;
  }
  .zaibar-window-clear {
    display: inline-flex;
    flex: 0 0 auto;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    margin: 0;
    padding: 5px;
    border: 0;
    border-radius: var(--za-small-radius, 6px);
    background: transparent;
    color: var(--za-muted, inherit);
    cursor: pointer;
    opacity: 0.85;
  }
  .zaibar-window-clear:hover:not(:disabled) {
    background: var(--za-soft, rgba(127, 127, 127, 0.16));
    color: var(--za-accent-soft-ink, inherit);
    opacity: 1;
  }
  .zaibar-window-clear:disabled {
    cursor: default;
    opacity: 0.4;
  }
</style>
