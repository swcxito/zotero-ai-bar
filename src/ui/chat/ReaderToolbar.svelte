<script lang="ts">
  import PromptInput from './PromptInput.svelte';
  import MenuTrigger from '../shared/MenuTrigger.svelte';
  import { onDestroy } from 'svelte';
  import type { ReaderToolbarProps } from './contract';
  import { showRipple } from '../shared/ripple';
  import ModelSelector from './ModelSelector.svelte';

  const { container, t, model, commands, expandIcon, sendIcon, menuId, menuItems, draw, send }: ReaderToolbarProps = $props();
  let disabled = $state(false);
  let text = $state('');
  let shield: HTMLElement | undefined;
  let timer: number | undefined;

  const doc = $derived(container.ownerDocument);
  let menu: ReturnType<typeof MenuTrigger>;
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
  function icon(target: HTMLElement, markup: string) {
    draw(target, markup, 1);
  }
  function sendGlyph(target: HTMLElement) {
    draw(target, sendIcon, 0.875);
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
    <span style="display:contents" use:icon={command.icon}></span><span class="btn-label">{command.label}</span>
  </button>
{/each}
<div class="expand-container">
  <MenuTrigger
    class="ai-btn expand-trigger-btn"
    bind:this={menu}
    hover
    enabled={!text}
    options={() => ({ menuId, groups: [{ items: menuItems }], icon })}
    {disabled}
    aria-haspopup="menu"
    onclick={(e) => {
      showRipple(e, e.currentTarget);
      menu.open();
    }}
  >
    <span style="display:contents" use:icon={expandIcon}></span><span class="btn-label">{t('reader-bar-expand')}</span>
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
    ><span style="display:contents" use:sendGlyph></span></button
  >
</div>
