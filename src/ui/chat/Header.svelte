<script lang="ts">
  import type { Readable } from 'svelte/store';
  import type { HeaderData, WorkspaceKind } from './contract';
  import { untrack, onDestroy } from 'svelte';
  import { syncChatTabHighlight, disposeChatTabHighlight } from '../../utils/chatTabHighlight';
  import Icon from '../shared/Icon.svelte';
  const { data }: { data: Readable<HeaderData> } = $props();
  const { sidebar, t, contentUrl } = untrack(() => $data);
  const tabClass = sidebar ? 'zaibar-workspace-tab' : 'zaibar-window-tab';
  const actionClass = sidebar ? 'zaibar-sidepane-btn' : 'zaibar-window-clear';
  const switchTitle = $derived(t($data.blocked ? 'chat-host-switch-busy' : sidebar ? 'chat-host-switch-to-window' : 'chat-host-switch-to-sidebar'));
  const newTitle = $derived(t($data.supportsHistory ? 'history-new-chat' : 'sidepane-clear-tooltip'));
  const entries = $derived.by(() => {
    const { hasArticle, translationVisible } = $data;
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
  $effect(() => {
    if (entries.length) syncChatTabHighlight(tabs);
  });
  onDestroy(() => disposeChatTabHighlight(tabs));
</script>

{#snippet glyph(name: string)}
  <img
    alt=""
    src={name === 'clear' ? 'chrome://zotero/skin/16/universal/empty-trash.svg' : contentUrl + 'icons/' + name + '.svg'}
    style="width:1rem;height:1rem;pointer-events:none;flex-shrink:0;-moz-context-properties:fill,stroke;fill:currentColor;stroke:currentColor"
  />
{/snippet}

<div bind:this={tabs} class={tabClass + 's'}>
  {#each entries as tab (tab.kind)}
    <button
      type="button"
      class={tabClass}
      disabled={tab.disabled}
      title={tab.label}
      data-active={String($data.active === tab.kind)}
      aria-pressed={$data.active === tab.kind}
      onclick={() => $data.select(tab.kind)}
    >
      <span class={tabClass + '-icon'} style="display:inline-flex;flex:0 0 auto">
        {#if tab.kind === 'article'}<img src={$data.contentUrl + 'icons/favicon.svg'} alt="" width="16" height="16" />
        {:else}<Icon name={tab.kind === 'translation' ? 'Translate' : 'Agent'} />{/if}
      </span>
      <span class={tabClass + '-label'}>{tab.label}</span>
      {#if tab.kind === 'translation'}
        <span
          role="button"
          tabindex="0"
          title={t('workspace-close-translation')}
          aria-label={t('workspace-close-translation')}
          class={tabClass + '-close'}
          onkeydown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              $data.closeTranslation();
            }
          }}
          onclick={(e) => {
            e.stopPropagation();
            $data.closeTranslation();
          }}>×</span
        >
      {/if}
    </button>
  {/each}
  {#if $data.preview}
    <button type="button" class={tabClass} data-active={String($data.active === 'preview')} onclick={() => $data.select('preview')}>皮肤预览</button>
  {/if}
</div>
<button
  type="button"
  class={[actionClass, !sidebar && 'zaibar-window-history-button']}
  id={sidebar ? 'zaibar-sidepane-history-button' : undefined}
  title={t('history-title')}
  aria-label={t('history-title')}
  disabled={$data.actionsDisabled}
  style:display={$data.supportsHistory ? '' : 'none'}
  onclick={$data.history}>{@render glyph('chat-history')}</button
>
<button
  type="button"
  class={[actionClass, !sidebar && 'zaibar-window-new-chat']}
  id={sidebar ? 'zaibar-sidepane-new-chat-button' : undefined}
  title={newTitle}
  aria-label={newTitle}
  disabled={$data.actionsDisabled}
  onclick={$data.newChat}>{@render glyph($data.supportsHistory ? 'chat-new' : 'clear')}</button
>
<button
  type="button"
  class={[actionClass, !sidebar && 'zaibar-window-host-switch']}
  id={sidebar ? 'zaibar-sidepane-host-switch-button' : undefined}
  title={switchTitle}
  aria-label={switchTitle}
  disabled={$data.blocked}
  onclick={$data.switchHost}>{@render glyph(sidebar ? 'chat-pop-out' : 'chat-dock-sidebar')}</button
>
