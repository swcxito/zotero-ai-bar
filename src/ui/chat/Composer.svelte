<script lang="ts">
  import { untrack, onMount, tick } from 'svelte';
  import type { ChatImage } from '../../utils/chatImages';
  import ReferenceHints from './ReferenceHints.svelte';
  import PromptInput from './PromptInput.svelte';
  import ContextRing from './ContextRing.svelte';
  import type { ContextTokenInfo } from '../../utils/tokenCount';
  import FigurePicker from './FigurePicker.svelte';
  import ImageStrip from './ImageStrip.svelte';
  import ModelSelector from './ModelSelector.svelte';
  import ReplyStyle from './ReplyStyle.svelte';
  import ChoiceSelector from './ChoiceSelector.svelte';
  import Icon from '../shared/Icon.svelte';
  import type { ComposerContext, ChatMode, ComposerProps, ReferenceHint } from './contract';

  const {
    t,
    initialSessionId,
    replyStyle,
    selectMode,
    selectEffort,
    modelChanged,
    maxImages,
    preview,
    model,
    skin,
    userSelectNone = false,
    usageLine,
    initialDraft,
    changeReference,
    saveDraft,
    send,
    stop,
    capture,
    scanFigures,
    addImage,
  }: ComposerProps = $props();
  let root: HTMLElement;
  let sessionId = $state(untrack(() => initialSessionId));
  let modeMenu: ReturnType<typeof ChoiceSelector<ChatMode>>;
  let effortMenu: ReturnType<typeof ChoiceSelector<string>>;
  let hints = $state.raw<ReferenceHint[]>([]);
  const showHint = $derived(hints.length > 0);
  const hasReferences = $derived(hints.some((entry) => entry.pinned));
  let images = $state.raw<ChatImage[]>([]);
  let context = $state.raw<ComposerContext>({
    mode: 'normal',
    adjustable: true,
    captureVisible: false,
    captureAvailable: false,
    efforts: [],
  });
  const imagesFull = $derived(images.length >= maxImages);
  const captureVisible = $derived(context.captureVisible);
  const captureEnabled = $derived(captureVisible && context.captureAvailable && !imagesFull);
  const modes = ['normal', 'full-text', 'agent'] as const;
  const modeLabel = (mode?: ChatMode) => t(`chat-mode-${mode ?? 'normal'}`);
  const modeGlyph = (mode?: ChatMode) => (mode === 'agent' ? 'Agent' : mode === 'full-text' ? 'FileText' : 'MessageSquare');
  function effortLabel(key?: string) {
    if (!key) return t('thinking-effort-default');
    switch (key) {
      case 'low':
      case 'medium':
      case 'high':
      case 'xhigh':
      case 'max':
      case 'none':
        return t(`thinking-effort-${key}`);
      default:
        return key;
    }
  }
  let figureButton = $state<HTMLButtonElement>()!;
  let picker = $state<ReturnType<typeof FigurePicker>>();
  let figuresOpen = $state(false);
  async function insertFigure(image?: string, caption?: string) {
    if (image) addImage(image, caption);
    else if (caption) {
      draft = draft ? draft + '\n\n' + caption : caption;
      saveDraft(draft);
    }
    await tick();
    const field = root?.querySelector<HTMLTextAreaElement>('textarea.composer-input');
    field?.focus();
    if (field && !image && caption) field.setSelectionRange(draft.length, draft.length);
  }
  let streaming = $state(false);
  let draft = $state(untrack(() => initialDraft));
  let inlineSlot = $state<DOMRectReadOnly>();
  let toolsWidth = $state(0);
  let stacked = $state(false);
  const enabled = $derived(streaming || !!draft.trim() || images.length > 0 || hasReferences);
  const readers = new Set<FileReader>();
  function applySkin(node: HTMLElement) {
    skin?.(node);
  }
  onMount(() => {
    return () => {
      saveDraft(draft);
      for (const reader of readers) {
        reader.onload = reader.onloadend = null;
        if (reader.readyState === 1) reader.abort();
      }
      readers.clear();
    };
  });
  export function element() {
    return root;
  }
  function paste(event: ClipboardEvent) {
    if (imagesFull || !event.clipboardData) return;
    for (const item of Array.from(event.clipboardData.items)) {
      if (!item.type.startsWith('image/')) continue;
      event.preventDefault();
      const blob = item.getAsFile();
      if (!blob) continue;
      const reader = new FileReader();
      readers.add(reader);
      reader.onloadend = () => readers.delete(reader);
      reader.onload = () => {
        if (typeof reader.result === 'string' && reader.result) addImage(reader.result);
      };
      reader.readAsDataURL(blob);
      break;
    }
  }
  export function clearDraft() {
    draft = '';
    saveDraft('');
  }

  export function setImages(next: ChatImage[]) {
    images = next;
  }

  let tokens = $state.raw<ContextTokenInfo>({ text: '', title: '' });
  let limit = $state<number>();
  export function setTokens(info: ContextTokenInfo, contextLimit?: number) {
    tokens = info;
    limit = contextLimit;
  }
  export function setHint(next: ReferenceHint[]) {
    hints = next;
  }
  export function setContext(next: ComposerContext) {
    if (next.figureSource !== context.figureSource || next.sessionId !== sessionId || !next.captureVisible) figuresOpen = false;
    modeMenu.close();
    effortMenu.close();
    if (next.sessionId !== undefined) sessionId = next.sessionId;
    context = next;
  }
  export function setStreaming(active: boolean) {
    streaming = active;
  }
</script>

<div
  bind:this={root}
  use:applySkin
  class="input-area-wrapper relative mx-auto mt-2 flex w-full max-w-3xl flex-col"
  style:user-select={userSelectNone ? 'none' : undefined}
  data-session-id={sessionId}
  data-selection-hint-visible={String(showHint)}
  data-model-dropdown-container="true"
>
  {#if captureVisible && context.figureSource}
    {#key context.figureSource + ':' + sessionId}
      <FigurePicker bind:this={picker} bind:open={figuresOpen} {t} {scanFigures} anchor={figureButton} full={imagesFull} insert={insertFigure} />
    {/key}
  {/if}
  <div
    data-hint-open={String(showHint)}
    class="input-area flex w-full flex-col overflow-hidden rounded-skin border border-skin-control bg-skin-raised focus-within:border-skin-accent"
  >
    <ReferenceHints {hints} {t} {changeReference} />
    <div class="flex flex-col px-1.5 py-1.5">
      <ImageStrip {images} {t} {...preview} />
      <div class="composer-row" style:--tools-width={toolsWidth + 'px'}>
        <div class="composer-tools flex gap-1" bind:offsetWidth={toolsWidth}>
          <button
            type="button"
            onclick={capture}
            disabled={!captureEnabled}
            aria-hidden={!captureVisible}
            style:opacity={captureVisible ? (captureEnabled ? 1 : 0.4) : 0}
            style:transform={captureVisible ? 'scale(1)' : 'scale(0.82)'}
            style:max-width={captureVisible ? '52px' : '0'}
            style:margin-inline={captureVisible ? undefined : '-2px'}
            title={t(imagesFull ? 'input-screenshot-full-tooltip' : 'input-screenshot-tooltip')}
            aria-label={t('input-screenshot-tooltip')}
            class="input-screenshot-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-skin-sm text-skin-muted hover:bg-skin-soft hover:text-skin-accent-soft-ink"
          >
            <Icon name="Screenshot" />
          </button>
          {#if captureVisible && context.figureSource}
            <button
              type="button"
              bind:this={figureButton}
              onclick={() => picker?.toggle()}
              aria-expanded={figuresOpen}
              aria-haspopup="dialog"
              title={t('input-figures')}
              aria-label={t('input-figures')}
              class="input-figures-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-skin-sm text-skin-muted hover:bg-skin-soft hover:text-skin-accent-soft-ink"
            >
              <Icon name="Figures" />
            </button>
          {/if}
        </div>
        <!-- Keep measuring the space between the buttons even when the field is above them. -->
        <span class="inline-slot" aria-hidden="true" bind:contentRect={inlineSlot}></span>
        <div class="composer-field" class:stacked>
          <PromptInput
            bind:stacked
            inlineWidth={inlineSlot?.width}
            value={draft}
            change={(value) => {
              draft = value;
              saveDraft(value);
            }}
            submit={(value) => {
              if (!streaming && (value || images.length || hasReferences)) send(value);
            }}
            animated
            maxHeight={160}
            onpaste={paste}
            placeholder={t('reader-bar-ask-placeholder')}
            class="composer-input block w-full resize-none overflow-y-auto overflow-x-hidden border-none bg-transparent px-1 py-1 text-sm leading-6 text-skin-base outline-none placeholder:text-skin-muted"
          />
        </div>
        <button
          type="button"
          onclick={() => (streaming ? stop() : send(draft.trim()))}
          disabled={!enabled}
          data-mode={streaming ? 'stop' : 'send'}
          aria-label={t(streaming ? 'input-stop-tooltip' : 'input-send-tooltip')}
          class={[
            'input-send-btn flex shrink-0 items-center justify-center rounded-skin-sm transition-all',
            enabled ? 'bg-skin-accent text-skin-accent-ink hover:bg-skin-accent-hover' : 'bg-skin-soft text-skin-muted',
          ]}
        >
          <span class="inline-flex"><Icon name={streaming ? 'Stop' : 'Send'} /></span>
        </button>
      </div>
    </div>
  </div>
  <div class="input-status-row mt-1 flex min-w-0 select-none items-center gap-0.5 px-1">
    <ChoiceSelector
      bind:this={modeMenu}
      kind="chat-mode"
      values={modes}
      value={context.mode}
      adjustable={context.adjustable}
      title={t(context.adjustable ? 'chat-mode-title' : 'chat-mode-fixed')}
      tooltip={t(context.adjustable ? 'input-chat-mode-tooltip' : 'chat-mode-fixed')}
      label={modeLabel}
      glyph={modeGlyph}
      select={(mode) => (context = { ...context, mode: selectMode(mode) })}
    />
    {#if context.allowStyle}
      {#key sessionId}<ReplyStyle {t} bridge={replyStyle} />{/key}
    {/if}
    <div class="min-w-0 flex-1"></div>
    <ContextRing {tokens} {limit} {t} {usageLine} />
    <ModelSelector {t} bridge={model} label changed={modelChanged} />
    <ChoiceSelector
      bind:this={effortMenu}
      kind="thinking-effort"
      values={context.efforts}
      value={context.effort}
      title={t('thinking-effort-title')}
      tooltip={t('input-thinking-tooltip') + ': ' + effortLabel(context.effort)}
      label={effortLabel}
      glyph={() => 'Brain'}
      select={(effort) => {
        selectEffort(effort);
        context = { ...context, effort };
      }}
    />
  </div>
  <div class="input-disclaimer select-none text-center text-[11px] leading-4 text-skin-faint">{t('input-ai-disclaimer')}</div>
</div>

<style>
  .input-area {
    position: relative;
    z-index: 21;
    transition:
      border-color 200ms ease,
      background-color 200ms ease;
  }

  .composer-row {
    container-type: inline-size;
    --button-size: 2rem;
    --gap: 0.25rem;
    --send-gap: 0.125rem;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    column-gap: var(--gap);
    align-items: end;
  }

  .composer-tools {
    grid-area: 1 / 1;
  }
  .inline-slot,
  .composer-field {
    grid-area: 1 / 2;
    justify-self: stretch;
    min-width: 0;
  }
  .inline-slot {
    pointer-events: none;
  }
  /* Reveal the final layout without rewrapping text at each intermediate width. */
  .composer-field {
    overflow: clip;
  }
  .composer-field.stacked :global(.composer-input) {
    width: 100cqw;
  }
  .composer-field.stacked {
    margin-bottom: calc(var(--button-size) + var(--gap));
    margin-inline-start: calc(-1 * (var(--tools-width) + var(--gap)));
    margin-inline-end: calc(-1 * (var(--button-size) + var(--gap) + var(--send-gap)));
  }
  .input-send-btn {
    grid-area: 1 / 3;
    width: var(--button-size);
    height: var(--button-size);
    margin-inline-start: var(--send-gap);
  }

  @media (prefers-reduced-motion: no-preference) {
    .composer-field {
      transition:
        margin-bottom 90ms ease-in 30ms,
        margin-inline 90ms ease-out;
    }
    .composer-field.stacked {
      transition:
        margin-bottom 90ms ease-out,
        margin-inline 90ms ease-in-out 30ms;
    }
  }

  .input-screenshot-btn {
    overflow: hidden;
    transition:
      color 150ms ease,
      background-color 150ms ease,
      opacity 180ms ease,
      transform 180ms ease,
      max-width 220ms ease,
      margin 220ms ease;
  }

  /* Status row controls (mode, model, effort) share one hover/open highlight. */
  .input-status-row :global(.input-status-btn:hover),
  .input-status-row :global(.input-status-btn.is-open) {
    background-color: var(--za-soft, rgba(0, 0, 0, 0.06));
  }

  @media (prefers-reduced-motion: reduce) {
    .input-area,
    .input-screenshot-btn {
      transition: none;
    }
  }
</style>
