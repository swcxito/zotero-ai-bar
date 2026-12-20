<script lang="ts">
  import PromptInput from './PromptInput.svelte';
  import MenuTrigger from '../shared/MenuTrigger.svelte';
  import { onDestroy, onMount } from 'svelte';
  import type { ReaderToolbarProps } from './contract';
  import { showRipple } from '../shared/ripple';
  import ModelSelector from './ModelSelector.svelte';
  import Icon from '../shared/Icon.svelte';

  const { container, t, model, commands, expandIcon, sendIcon, menuId, menuItems, send }: ReaderToolbarProps = $props();
  let disabled = $state(false);
  let text = $state('');
  let shield: HTMLElement | undefined;
  let timer: number | undefined;

  const doc = $derived(container.ownerDocument);
  let menu: ReturnType<typeof MenuTrigger>;
  function adjustPopupPosition() {
    if (!container.isConnected) return;
    const rect = container.getBoundingClientRect();
    const docWidth = doc.documentElement.clientWidth;
    const margin = 10;

    // The left boundary must account for the reader's left sidebar
    // (thumbnails / annotations / outline). When open it sits at the left edge
    // of the reader iframe, so the popup must not extend past its right edge -
    // otherwise a selection near the left page column lets the (max-content)
    // AI bar slide left and overlap the sidebar. #sidebarContainer is only in
    // the DOM while the sidebar is open, so a null result means the sidebar is
    // closed and the left boundary is just `margin`.
    const sidebar = doc.getElementById('sidebarContainer');
    const sidebarRight = sidebar ? sidebar.getBoundingClientRect().right : 0;
    const leftBound = Math.max(margin, sidebarRight + margin);

    let shiftX = 0;
    if (rect.left < leftBound) shiftX = leftBound - rect.left;
    else if (rect.right > docWidth - margin) shiftX = docWidth - margin - rect.right;

    if (shiftX !== 0) container.style.transform = `translateX(calc(-50% + ${shiftX}px))`;
  }
  onMount(() => {
    const positionTimer = doc.defaultView?.setTimeout(adjustPopupPosition, 0);
    return () => {
      doc.defaultView?.clearTimeout(positionTimer);
    };
  });
  function focus() {
    menu.close();
    // Zotero 8 uses this marker to keep Backspace from dismissing the selection.
    if (!doc.body || doc.querySelector('.context-menu-overlay')) return;
    shield = doc.createElement('div');
    shield.className = 'context-menu-overlay';
    shield.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:-1;opacity:0';
    doc.body.append(shield);
  }
  function blur() {
    shield?.remove();
    shield = undefined;
  }
  function change(value: string) {
    menu.close();
    text = value;
    container.classList.toggle('has-input', !!text);
  }
  export function disable() {
    disabled = true;
    timer = doc.defaultView!.setTimeout(() => (container.style.display = 'none'), 500);
  }
  onDestroy(() => {
    doc.defaultView?.clearTimeout(timer);
    shield?.remove();
  });
</script>

<ModelSelector {t} bridge={model} {disabled} />
{#each commands as command}
  <button
    type="button"
    class="ai-btn"
    {disabled}
    onclick={(e) => {
      showRipple(e, e.currentTarget);
      send(command.id);
    }}
  >
    <Icon markup={command.icon} size={1} /><span class="btn-label">{command.label}</span>
  </button>
{/each}
<div class="expand-container">
  <MenuTrigger
    class="ai-btn expand-trigger-btn"
    bind:this={menu}
    hover
    enabled={!text}
    options={() => ({ menuId, groups: [{ items: menuItems }] })}
    {disabled}
    aria-haspopup="menu"
    onclick={(e) => {
      showRipple(e, e.currentTarget);
      menu.open();
    }}
  >
    <Icon markup={expandIcon} size={1} /><span class="btn-label">{t('reader-bar-expand')}</span>
  </MenuTrigger>
</div>
<div class="input-group">
  <PromptInput
    value={text}
    {change}
    submit={send}
    maxHeight={100}
    {disabled}
    placeholder={t('reader-bar-ask-placeholder')}
    onfocus={focus}
    onblur={blur}
  />
  <button type="button" class="ai-send-btn" {disabled} aria-label={t('reader-bar-ask-placeholder')} onclick={() => send(text.trim())}
    ><Icon markup={sendIcon} size={0.875} /></button
  >
</div>

<style>
  @keyframes -global-ripple {
    to {
      transform: scale(4);
      opacity: 0;
    }
  }

  :global(.ripple) {
    position: absolute;
    border-radius: 50%;
    transform: scale(0);
    animation: ripple 0.6s linear;
    pointer-events: none;
  }

  @media (prefers-color-scheme: light) {
    :global(.ripple) {
      background: var(--accent-soft, var(--za-accent-soft, rgba(244, 63, 94, 0.3)));
    }
  }

  @media (prefers-color-scheme: dark) {
    :global(.ripple) {
      background: var(--accent-soft, var(--za-accent-soft, rgba(255, 255, 255, 0.3)));
    }
  }

  :global(.ai-bar-container) {
    transition: all 0.3s ease;
    position: absolute;
    top: 100%;
    left: 50%;
    transform: translateX(-50%);
    margin-top: 8px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 8px;
    backdrop-filter: blur(12px);
    border-radius: var(--za-radius, 12px);
    z-index: 9999;
    pointer-events: auto;
    width: max-content;
    background: var(--za-surface, rgba(255, 255, 255, 0.98));
    color: var(--za-text, #1e293b);
    border: var(--za-border-width, 1px) solid var(--za-control-line, rgba(0, 0, 0, 0.08));
    box-shadow: var(--za-popup-shadow, var(--za-shadow, 0 4px 16px rgba(0, 0, 0, 0.12)));
    font-family: var(--za-font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);
  }

  @media (prefers-color-scheme: dark) {
    :global(.ai-bar-container) {
      background: var(--za-surface, rgba(45, 45, 48, 0.98));
      color: var(--za-text, #f4f4f5);
      border-color: var(--za-control-line, rgba(255, 255, 255, 0.08));
      box-shadow: var(--za-popup-shadow, var(--za-shadow, 0 4px 16px rgba(0, 0, 0, 0.25)));
    }
  }

  :global(.ai-bar-container.has-input) {
    gap: 0;
  }

  :global(.ai-bar-container .ai-btn) {
    position: relative;
    overflow: hidden;
    background: transparent;
    border: none;
    font-size: 12px;
    padding: 8px 12px;
    cursor: pointer;
    border-radius: var(--za-small-radius, 4px);
    transition: all 0.2s;
    font-family: var(--za-font, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);
    font-weight: 500;
    max-width: 150px;
    white-space: nowrap;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--za-text, rgba(0, 0, 0, 0.85));
  }

  :global(.ai-bar-container .ai-btn:hover:not(:disabled)) {
    background-color: var(--za-soft, rgba(0, 0, 0, 0.1));
    color: var(--za-accent-soft-ink, #e11d48);
    cursor: pointer;
  }

  @media (prefers-color-scheme: dark) {
    :global(.ai-bar-container .ai-btn) {
      color: var(--za-text, rgba(255, 255, 255, 0.85));
    }

    :global(.ai-bar-container .ai-btn:hover:not(:disabled)) {
      background-color: var(--za-soft, rgba(255, 255, 255, 0.1));
      color: var(--za-accent-soft-ink, #ffffff);
    }
  }

  :global(.ai-bar-container .ai-btn:active:not(:disabled)) {
    transform: scale(0.98);
  }

  :global(.ai-bar-container .ai-btn:disabled) {
    opacity: 0.6;
    cursor: default;
    pointer-events: none;
  }

  :global(.ai-bar-container.has-input .ai-btn) {
    max-width: 0;
    padding: 0;
    margin: 0;
    opacity: 0;
    pointer-events: none;
  }

  .input-group {
    display: flex;
    align-items: flex-end;
    border-radius: var(--za-small-radius, 4px);
    padding: 2px 4px;
    margin-left: 2px;
    background: var(--za-raised, rgba(0, 0, 0, 0.04));
    border: 1px solid var(--za-line, rgba(0, 0, 0, 0.1));
    transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  }

  :global(.ai-bar-container.has-input) .input-group {
    margin-left: 6px;
  }

  .input-group:focus-within {
    border-color: var(--za-accent, #e11d48);
    background: var(--za-soft, rgba(244, 63, 94, 0.04));
  }

  @media (prefers-color-scheme: dark) {
    .input-group {
      background: var(--za-raised, rgba(0, 0, 0, 0.2));
      border-color: var(--za-line, rgba(255, 255, 255, 0.1));
    }

    .input-group:focus-within {
      border-color: var(--za-accent, #f43f5e);
      background: var(--za-soft, rgba(244, 63, 94, 0.08));
    }
  }

  .input-group :global(textarea) {
    background: transparent;
    border: none;
    font-size: 12px;
    width: 70px;
    outline: none;
    padding: 4px 4px;
    transition: width 0.3s ease;
    resize: none;
    overflow-y: auto;
    scrollbar-width: thin;
    font-family: inherit;
    line-height: 1.4;
    color: var(--za-text, #000000);
  }

  .input-group :global(textarea::placeholder) {
    color: var(--za-muted, rgba(0, 0, 0, 0.4));
  }

  @media (prefers-color-scheme: dark) {
    .input-group :global(textarea) {
      color: var(--za-text, #ffffff);
    }

    .input-group :global(textarea::placeholder) {
      color: var(--za-muted, rgba(255, 255, 255, 0.4));
    }
  }

  .input-group:focus-within :global(textarea) {
    width: 140px;
  }

  :global(.ai-bar-container.has-input) .input-group :global(textarea) {
    width: 250px;
  }

  .input-group :global(textarea:disabled) {
    opacity: 0.6;
    cursor: default;
    pointer-events: none;
  }

  .ai-send-btn {
    color: var(--za-accent-soft-ink, #e11d48);
    cursor: pointer;
    display: flex;
    align-items: center;
    padding: 4px;
    opacity: 0.8;
    transition: opacity 0.2s;
    margin-bottom: 2px;
    background: none;
    border: none;
  }

  .ai-send-btn:hover {
    opacity: 1;
    cursor: pointer;
  }

  .ai-send-btn:disabled {
    opacity: 0.6;
    cursor: default;
    pointer-events: none;
  }

  .expand-container {
    position: relative;
  }

  /* Let the reader's More menu follow its items instead of inheriting the
   * model selector's 200px minimum width and trailing list padding. */
  .expand-container :global(.model-dropdown-menu) {
    box-sizing: border-box;
    width: max-content;
    min-width: 0;
    max-width: min(300px, calc(100vw - 24px));
  }

  .expand-container :global(.model-dropdown-group-list) {
    padding-bottom: 0;
  }

  .expand-container :global(.model-dropdown-item > span:last-child) {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
