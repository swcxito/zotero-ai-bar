<script lang="ts">
  import PromptInput from './PromptInput.svelte';
  import MenuTrigger from '../shared/MenuTrigger.svelte';
  import { onDestroy, onMount } from 'svelte';
  import type { ReaderToolbarProps } from './contract';
  import { showRipple } from '../shared/ripple';
  import ModelSelector from './ModelSelector.svelte';
  import Icon from '../shared/Icon.svelte';

  const {
    container,
    t,
    model,
    commands,
    expandIcon,
    sendIcon,
    menuId,
    menuItems,
    send,
    comment,
    commentDefault,
    hasLiveSelection,
  }: ReaderToolbarProps = $props();
  let disabled = $state(false);
  let text = $state('');
  let swapping = $state(false);
  const commentPrimary = $derived(commentDefault !== swapping);
  let fullTurns = $state(0);
  let swapFinished = false;
  const angle = $derived(fullTurns * 360 + (commentPrimary ? 180 : 0));
  const commentLabel = $derived(t(text.trim() ? 'reader-bar-comment' : 'reader-bar-quote'));
  function fromReader(event: KeyboardEvent) {
    // The selected PDF lives in a child frame of the toolbar document. Leave
    // Enter to the sidebar, search fields, annotation editors and menu items.
    const target = event.target as Node;
    const owner = target.nodeType === 9 ? (target as Document) : (target.ownerDocument ?? event.view?.document);
    if (owner !== doc && owner?.defaultView?.parent !== doc.defaultView) return false;
    if (target.nodeType !== 1) return true;
    return !(target as Element).closest(
      'input, textarea, select, button, a[href], [contenteditable="true"], [role="textbox"], [role="menu"], [role="button"]'
    );
  }
  function modifiers(event: KeyboardEvent) {
    if (disabled || !container.isConnected || (event.target as Element)?.closest?.('.zaibar-image-overlay')) return;
    const modifier = event.key === 'Control' || event.key === 'Meta';
    const held = (modifier && event.type === 'keydown') || event.ctrlKey || event.metaKey;
    // An early key can beat the popup's deferred layout. Give Gecko the
    // initial button transforms before Svelte applies the swapped state.
    if (held && !positioned) container.getBoundingClientRect();
    if (held) swapping = true;
    else if (modifier) resetModifiers();

    if (event.type !== 'keydown' || event.key !== 'Enter' || event.shiftKey || event.isComposing || event.defaultPrevented) return;
    const field = container.querySelector('textarea');
    if (!field) return;
    if (event.target !== field) {
      if (!commentPrimary || event.altKey || !fromReader(event) || !container.getClientRects().length || !hasLiveSelection()) return;
    } else if (!event.ctrlKey) {
      // PromptInput handles ordinary Enter. Zotero intercepts Ctrl+Return on
      // macOS before it reaches the field, so handle that combination here.
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    submit(field.value.trim(), event);
  }
  function resetModifiers() {
    // Keep the original target for an interrupted swap so CSS reverses
    // from the current frame. A settled swap continues to the next turn.
    if (swapFinished) fullTurns += commentDefault ? -1 : 1;
    swapFinished = false;
    swapping = false;
  }
  function submit(value: string, event: KeyboardEvent) {
    if (disabled || event.repeat) return;
    if (commentPrimary) comment(value);
    else send(value);
  }
  let shield: HTMLElement | undefined;
  let timer: number | undefined;

  const doc = $derived(container.ownerDocument);
  let menu: ReturnType<typeof MenuTrigger>;
  let positioned = false;
  onMount(() => {
    const view = doc.defaultView!;
    const resize = new view.ResizeObserver(position);
    const move = new view.MutationObserver(position);
    // The toolbar mounts in a fragment. Resolve the selection and the clipping
    // pane on the first layout, after Zotero has inserted it into the reader.
    let popup: Element | null;
    let pane: Element | null;
    function position() {
      if (!container.isConnected || disabled) return;
      if (!positioned) {
        positioned = true;
        popup = container.closest('.selection-popup');
        // Zotero positions the selection against its parent in both split modes.
        pane = popup?.parentElement ?? null;
        if (pane) resize.observe(pane);
        if (popup) {
          resize.observe(popup);
          move.observe(popup, { attributes: true, attributeFilter: ['style'] });
        }
      }
      const viewport = doc.documentElement;
      const bounds = pane?.getBoundingClientRect();
      const sidebar = bounds ? null : doc.getElementById('sidebarContainer');
      const margin = 10;
      const left = Math.max(0, bounds?.left ?? sidebar?.getBoundingClientRect().right ?? 0) + margin;
      const right = Math.min(bounds?.right ?? viewport.clientWidth, viewport.clientWidth) - margin;
      const anchor = (popup ?? container.offsetParent)?.getBoundingClientRect();
      const center = anchor ? anchor.left + anchor.width / 2 : viewport.clientWidth / 2;
      if (popup && anchor) {
        const below = Math.min(bounds?.bottom ?? viewport.clientHeight, viewport.clientHeight) - anchor.bottom;
        const above = anchor.top - Math.max(0, bounds?.top ?? 0);
        const gap = 8;
        container.classList.toggle('above-selection', below < container.offsetHeight + gap + margin && above > below);
      }
      // CSS clamps the live, animated width relative to the original anchor.
      container.style.setProperty('--bar-left', left - center + 'px');
      container.style.setProperty('--bar-right', right - center + 'px');
    }
    resize.observe(container, { box: 'border-box' });
    resize.observe(doc.documentElement);
    // The chrome window receives keys from the PDF and toolbar subframes.
    const win = (doc.defaultView as Window & { browsingContext?: { topChromeWindow?: Window } }).browsingContext?.topChromeWindow ?? doc.defaultView!;
    win.addEventListener('keydown', modifiers, true);
    win.addEventListener('keyup', modifiers, true);
    win.addEventListener('blur', resetModifiers);
    return () => {
      win.removeEventListener('keydown', modifiers, true);
      win.removeEventListener('keyup', modifiers, true);
      win.removeEventListener('blur', resetModifiers);
      resize.disconnect();
      move.disconnect();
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
    container.classList.add('is-dismissed');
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
    {submit}
    animated
    maxHeight={100}
    {disabled}
    placeholder={t(commentPrimary ? 'reader-bar-comment-placeholder' : 'reader-bar-ask-placeholder')}
    onfocus={focus}
    onblur={blur}
  />
  <div class="actions" data-primary={commentPrimary ? 'comment' : 'send'}>
    <div class="rotor" style:--angle={angle + 'deg'}>
      <button
        type="button"
        class="ai-comment-btn"
        class:primary={commentPrimary}
        ontransitionend={(event) => {
          if (event.target === event.currentTarget && event.propertyName === 'transform') swapFinished = swapping;
        }}
        {disabled}
        aria-label={commentLabel}
        title={commentLabel + (commentPrimary ? ' (Enter)' : ' (Ctrl/⌘ + Enter)')}
        onclick={() => comment(text.trim())}
      >
        <Icon class="action-icon" name="MessageSquare" size={0.875} />
      </button>
      <button
        type="button"
        class="ai-send-btn"
        class:primary={!commentPrimary}
        {disabled}
        aria-label={t('input-send-tooltip')}
        title={t('input-send-tooltip') + (commentPrimary ? ' (Ctrl/⌘ + Enter)' : ' (Enter)')}
        onclick={() => send(text.trim())}
      >
        <Icon class="action-icon" markup={sendIcon} size={0.875} />
      </button>
    </div>
  </div>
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
    background: var(--accent-soft, var(--za-accent-soft, rgba(244, 63, 94, 0.3)));
  }

  :global(.ai-bar-container) {
    --bar-left: -50vw;
    --bar-right: 50vw;
    transition:
      gap 0.3s ease,
      opacity 0.3s ease,
      translate 0.3s ease;
    position: absolute;
    top: 100%;
    left: 50%;
    transform: translateX(clamp(var(--bar-left), -50%, calc(var(--bar-right) - 100%)));
    box-sizing: border-box;
    max-width: calc(var(--bar-right) - var(--bar-left));
    flex-wrap: wrap;
    justify-content: center;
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

  :global(.ai-bar-container.above-selection) {
    top: auto;
    bottom: 100%;
    margin: 0 0 8px;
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
    min-width: 0;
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

  .input-group :global(textarea) {
    background: transparent;
    border: none;
    font-size: 12px;
    width: 70px;
    min-width: 0;
    outline: none;
    padding: 4px 4px;
    transition:
      width 0.3s ease,
      height 180ms ease;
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

  @keyframes revealToolbar {
    from {
      opacity: 0;
      translate: 0 -4px;
    }
  }

  @media (prefers-reduced-motion: no-preference) {
    :global(.ai-bar-container:not(.is-dismissed)) {
      animation: revealToolbar 170ms ease-out;
    }
  }

  :global(.ai-bar-container.is-dismissed) {
    opacity: 0;
    pointer-events: none;
    translate: 0 -4px;
  }

  .actions {
    margin-bottom: 1px;
  }

  .rotor {
    --size: 24px;
    display: grid;
    place-items: center;
    width: calc(2 * var(--size));
    perspective: 94px;
    transform-style: preserve-3d;
  }

  /* Keep each orbit and its counter-rotation on one composited transform. */
  .rotor button {
    --radius: calc(var(--size) / 2);
    grid-area: 1 / 1;
    display: grid;
    place-items: center;
    width: var(--size);
    height: var(--size);
    padding: 0;
    border: 0;
    border-radius: var(--za-small-radius, 4px);
    color: var(--za-accent-soft-ink, #e11d48);
    background: transparent;
    cursor: pointer;
    opacity: 0.46;
    will-change: transform;
    transform: rotateY(var(--angle)) translateX(var(--radius)) rotateY(calc(-1 * var(--angle)));
    transition:
      transform 320ms cubic-bezier(0.3, 0.32, 0.45, 1),
      opacity 160ms ease;
  }

  .rotor .ai-comment-btn {
    --radius: calc(var(--size) / -2);
  }

  .rotor button.primary {
    opacity: 1;
  }

  .rotor:hover button:not(:hover) {
    opacity: 0.38;
  }

  .rotor button:is(:hover, :focus-visible):not(:disabled) {
    opacity: 1;
  }

  .rotor :global(.action-icon) {
    pointer-events: none;
    transition:
      filter 160ms ease,
      scale 160ms ease;
  }

  .rotor button:is(:hover, :focus-visible):not(:disabled) :global(.action-icon) {
    scale: 1.1;
    filter: drop-shadow(0 0 1.5px currentColor) drop-shadow(0 0 4px currentColor);
  }

  .rotor button:active:not(:disabled) :global(.action-icon) {
    scale: 0.92;
  }

  @media (prefers-reduced-motion: reduce) {
    :global(.ai-bar-container),
    .rotor button,
    .rotor :global(.action-icon),
    .input-group,
    .input-group :global(textarea) {
      transition: none;
    }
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
