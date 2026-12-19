<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import type { ReaderToolbarProps } from './contract';
  import { showRipple } from '../shared/ripple';
  import ModelSelector from './ModelSelector.svelte';

  const { container, t, model, commands, expandIcon, sendIcon, attachMenu, draw, send }: ReaderToolbarProps = $props();
  let disabled = $state(false);
  let text = $state('');
  let shield: HTMLElement | undefined;
  let timer: number | undefined;
  let expand: HTMLButtonElement;
  let input: HTMLTextAreaElement;
  const doc = $derived(container.ownerDocument);
  let menu: ReturnType<ReaderToolbarProps['attachMenu']>;
  onMount(() => {
    menu = attachMenu(expand);
    return menu.destroy;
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
    if (!text) input.style.height = 'auto';
  }
  function resize() {
    menu.close();
    text = input.value;
    container.classList.toggle('has-input', !!text);
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 100) + 'px';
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

<ModelSelector bridge={model} {disabled} />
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
  <button
    type="button"
    class="ai-btn expand-trigger-btn"
    bind:this={expand}
    {disabled}
    aria-haspopup="menu"
    onclick={(e) => showRipple(e, e.currentTarget)}
  >
    <span style="display:contents" use:icon={expandIcon}></span><span class="btn-label">{t('reader-bar-expand')}</span>
  </button>
</div>
<div class="input-group">
  <!-- Zotero's reader shortcut handler recognizes contenteditable but skips native textareas. -->
  <textarea
    bind:this={input}
    rows="1"
    contenteditable="true"
    {disabled}
    placeholder={t('reader-bar-ask-placeholder')}
    aria-label={t('reader-bar-ask-placeholder')}
    onfocus={focus}
    onblur={blur}
    oninput={resize}
    onkeydown={(e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        send(input.value.trim());
      }
    }}
  ></textarea>
  <button type="button" class="ai-send-btn" {disabled} aria-label={t('reader-bar-ask-placeholder')} onclick={() => send(input.value.trim())}
    ><span style="display:contents" use:sendGlyph></span></button
  >
</div>
