<script module lang="ts">
  interface DialogEntry {
    element: HTMLElement;
    previous: HTMLElement | null;
  }
  const stacks = new WeakMap<Document, DialogEntry[]>();
</script>

<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { ModalDialogProps } from '../chat/contract';

  const props: ModalDialogProps = $props();
  const uid = crypto.randomUUID().slice(0, 8);
  const titleId = `zaibar-modal-title-${uid}`;
  const messageId = `zaibar-modal-message-${uid}`;

  let selected = $state(
    untrack(() => (props.mode === 'select' ? Math.max(0, Math.min(props.defaultIndex, Math.max(0, props.options.length - 1))) : 0))
  );
  let dialogEl: HTMLDivElement;
  let settled = false;

  function finish(value: string | number | undefined) {
    if (settled) return;
    settled = true;
    if (props.mode === 'select') {
      props.resolve(typeof value === 'number' ? value : undefined);
    } else {
      props.resolve(typeof value === 'string' ? value : undefined);
    }
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Tab') {
      const buttons = dialogEl.querySelectorAll<HTMLButtonElement>('button:not(:disabled)');
      const active = dialogEl.ownerDocument.activeElement;
      if (!buttons.length || !dialogEl.contains(active) || active === buttons[event.shiftKey ? 0 : buttons.length - 1]) {
        event.preventDefault();
        (buttons[event.shiftKey ? buttons.length - 1 : 0] ?? dialogEl).focus();
      }
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(undefined);
      return;
    }
    if (props.mode !== 'select' || !props.options.length) return;
    const active = dialogEl.ownerDocument.activeElement as HTMLElement | null;
    const focused = active && dialogEl.contains(active) && active.matches('.zaibar-modal-option') ? Number(active.dataset.index) : selected;
    let next: number | undefined;
    if (event.key === 'ArrowDown') next = Math.min(props.options.length - 1, focused + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, focused - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = props.options.length - 1;
    else if (event.key === 'Enter') {
      if (active?.dataset.action === 'cancel') return;
      event.preventDefault();
      event.stopPropagation();
      finish(focused);
      return;
    }
    if (next !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      selected = next;
      dialogEl.querySelector<HTMLButtonElement>(`.zaibar-modal-option[data-index="${next}"]`)?.focus();
    }
  }

  onMount(() => {
    const doc = dialogEl.ownerDocument;
    const stack = stacks.get(doc) ?? [];
    const entry: DialogEntry = {
      element: dialogEl,
      previous: (doc.activeElement?.shadowRoot?.activeElement ?? doc.activeElement) as HTMLElement | null,
    };
    const background = stack.at(-1);
    if (background) background.element.inert = true;
    stack.push(entry);
    stacks.set(doc, stack);
    const focusTarget =
      props.mode === 'select'
        ? (dialogEl.querySelector<HTMLElement>(`.zaibar-modal-option[data-index="${selected}"]`) ??
          dialogEl.querySelector<HTMLElement>('[data-action="confirm"]'))
        : (dialogEl.querySelector<HTMLElement>('[data-variant="primary"]') ?? dialogEl.querySelector<HTMLElement>('button'));
    (focusTarget ?? dialogEl).focus();
    const onDocKey = (event: KeyboardEvent) => {
      if (stack.at(-1) === entry) handleKeydown(event);
    };
    doc.addEventListener('keydown', onDocKey, true);
    return () => {
      doc.removeEventListener('keydown', onDocKey, true);
      const index = stack.indexOf(entry);
      stack.splice(index, 1);
      if (stack[index]) {
        // An aborted background request must not take focus from the foreground.
        stack[index].previous = entry.previous;
        return;
      }
      const next = stack.at(-1);
      if (next) next.element.inert = false;
      else stacks.delete(doc);
      if (entry.previous?.isConnected) entry.previous.focus?.();
      else next?.element.focus();
    };
  });
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div
  class="zaibar-modal-backdrop"
  onclick={(event) => {
    if (event.target === event.currentTarget) finish(undefined);
  }}
>
  <div
    bind:this={dialogEl}
    class="zaibar-modal-dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby={titleId}
    aria-describedby={messageId}
    tabindex="-1"
  >
    <h2 id={titleId} class="zaibar-modal-title">{props.title}</h2>
    <p id={messageId} class="zaibar-modal-message">{props.message}</p>

    {#if props.mode === 'select'}
      <div class="zaibar-modal-list" role="listbox" aria-labelledby={titleId}>
        {#each props.options as label, index}
          <button
            type="button"
            role="option"
            class="zaibar-modal-option"
            aria-selected={selected === index}
            data-index={index}
            onfocus={() => (selected = index)}
            onclick={() => (selected = index)}
            ondblclick={() => finish(index)}
          >
            <span class="zaibar-modal-option-dot" aria-hidden="true"></span>
            <span class="zaibar-modal-option-label">{label}</span>
          </button>
        {/each}
      </div>
      <div class="zaibar-modal-actions">
        <button type="button" class="zaibar-modal-btn" data-action="cancel" data-variant="cancel" onclick={() => finish(undefined)}>
          {props.cancelLabel}
        </button>
        <button
          type="button"
          class="zaibar-modal-btn"
          data-action="confirm"
          data-variant="primary"
          disabled={!props.options.length}
          onclick={() => finish(selected)}
        >
          {props.confirmLabel}
        </button>
      </div>
    {:else}
      <div class="zaibar-modal-actions">
        {#each props.actions as action (action.id)}
          <button
            type="button"
            class="zaibar-modal-btn"
            data-action={action.id}
            data-variant={action.variant ?? 'secondary'}
            onclick={() => finish(action.variant === 'cancel' ? undefined : action.id)}
          >
            {action.label}
          </button>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .zaibar-modal-backdrop {
    position: fixed;
    inset: 0;
    z-index: 2147483647;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px;
    background: rgba(15, 23, 42, 0.48);
    box-sizing: border-box;
    font-family: var(--za-font, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif);
    color: var(--za-text, #1e293b);
  }
  .zaibar-modal-dialog {
    width: min(440px, 100%);
    max-height: min(80vh, 520px);
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 18px 20px;
    border-radius: var(--za-radius, 14px);
    border: var(--za-border-width, 1px) solid var(--za-line, #e2e8f0);
    background: var(--za-surface, #ffffff);
    color: var(--za-text, #1e293b);
    box-shadow: var(--za-shadow, 0 20px 48px rgba(15, 23, 42, 0.24));
    box-sizing: border-box;
    outline: none;
  }
  .zaibar-modal-title {
    margin: 0;
    font-family: var(--za-title-font, var(--za-font, inherit));
    font-size: 15px;
    font-weight: 600;
    line-height: 1.35;
    color: var(--za-text, #1e293b);
  }
  .zaibar-modal-message {
    margin: 0;
    font-size: 13px;
    line-height: 1.5;
    color: var(--za-muted, #475569);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .zaibar-modal-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 240px;
    overflow-y: auto;
    padding: 2px;
  }
  .zaibar-modal-option {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    padding: 9px 11px;
    border: 1px solid var(--za-line, #e2e8f0);
    border-radius: var(--za-small-radius, 8px);
    background: var(--za-raised, #f8fafc);
    color: var(--za-text, #1e293b);
    font: inherit;
    font-size: 13px;
    line-height: 1.35;
    text-align: left;
    cursor: pointer;
    box-sizing: border-box;
  }
  .zaibar-modal-option:hover {
    background: var(--za-soft, #f1f5f9);
  }
  .zaibar-modal-option[aria-selected='true'] {
    border-color: var(--za-accent, #e11d48);
    background: var(--za-accent-soft, #ffe4e6);
    color: var(--za-accent-soft-ink, #9f1239);
  }
  .zaibar-modal-option-dot {
    width: 10px;
    height: 10px;
    flex: 0 0 10px;
    border-radius: 50%;
    border: 2px solid var(--za-muted, #64748b);
    box-sizing: border-box;
  }
  .zaibar-modal-option[aria-selected='true'] .zaibar-modal-option-dot {
    border-color: var(--za-accent, #e11d48);
    background: var(--za-accent, #e11d48);
  }
  .zaibar-modal-option-label {
    min-width: 0;
    flex: 1;
    overflow-wrap: anywhere;
  }
  .zaibar-modal-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 4px;
  }
  .zaibar-modal-btn {
    padding: 7px 14px;
    border-radius: var(--za-small-radius, 8px);
    border: 1px solid var(--za-control-line, #cbd5e1);
    background: var(--za-raised, #f8fafc);
    color: var(--za-text, #1e293b);
    font: inherit;
    font-size: 13px;
    font-weight: 500;
    line-height: 1.25;
    cursor: pointer;
  }
  .zaibar-modal-btn:hover:not(:disabled) {
    background: var(--za-soft, #f1f5f9);
  }
  .zaibar-modal-btn[data-variant='primary'] {
    border-color: var(--za-accent, #e11d48);
    background: var(--za-accent, #e11d48);
    color: var(--za-accent-ink, #ffffff);
  }
  .zaibar-modal-btn[data-variant='primary']:hover:not(:disabled) {
    background: var(--za-accent-hover, #be123c);
    border-color: var(--za-accent-hover, #be123c);
  }
  .zaibar-modal-btn[data-variant='cancel'] {
    background: transparent;
    color: var(--za-muted, #475569);
  }
  .zaibar-modal-btn:disabled {
    opacity: 0.45;
    cursor: default;
  }
  @media (prefers-reduced-motion: no-preference) {
    .zaibar-modal-dialog {
      animation: zaibar-modal-in 140ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    @keyframes zaibar-modal-in {
      from {
        opacity: 0;
        transform: translateY(6px) scale(0.98);
      }
      to {
        opacity: 1;
        transform: translateY(0) scale(1);
      }
    }
  }
</style>
