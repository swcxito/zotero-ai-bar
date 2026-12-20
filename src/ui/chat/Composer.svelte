<script lang="ts">
  import { untrack, onMount } from 'svelte';
  import PromptInput from './PromptInput.svelte';
  import ContextRing from './ContextRing.svelte';
  import type { ContextTokenInfo } from '../../utils/tokenCount';
  import ImageStrip from './ImageStrip.svelte';
  import ModelSelector from './ModelSelector.svelte';
  import ChoiceSelector from './ChoiceSelector.svelte';
  import type { ComposerContext, ChatMode, ComposerProps } from './contract';

  const {
    t,
    icon,
    root,
    selectMode,
    selectEffort,
    modelChanged,
    maxImages,
    preview,
    model,
    usageLine,
    initialDraft,
    saveDraft,
    send,
    stop,
    capture,
    addImage,
  }: ComposerProps = $props();
  let modeMenu: ReturnType<typeof ChoiceSelector<ChatMode>>;
  let effortMenu: ReturnType<typeof ChoiceSelector<string>>;
  let hint = $state('');
  let showHint = $state(false);
  let images = $state.raw<string[]>([]);
  let context = $state.raw<ComposerContext>({
    mode: 'normal',
    adjustable: true,
    captureVisible: false,
    captureAvailable: false,
    efforts: [],
    allowSelection: false,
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
  let streaming = $state(false);
  let draft = $state(untrack(() => initialDraft));
  const enabled = $derived(streaming || !!draft.trim() || images.length > 0);
  const readers = new Set<FileReader>();
  onMount(() => {
    root.className = 'input-area-wrapper max-w-3xl w-full mx-auto mt-2 flex flex-col relative';
    root.dataset.modelDropdownContainer = 'true';
    return () => {
      saveDraft(draft);
      for (const reader of readers) {
        reader.onload = reader.onloadend = null;
        if (reader.readyState === 1) reader.abort();
      }
      readers.clear();
    };
  });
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

  export function setImages(next: string[]) {
    images = next;
  }

  let tokens = $state.raw<ContextTokenInfo>({ text: '', title: '' });
  let limit = $state<number>();
  export function setTokens(info: ContextTokenInfo, contextLimit?: number) {
    tokens = info;
    limit = contextLimit;
  }
  export function setHint(selection?: string, tab?: string) {
    const text = context.allowSelection && tab === context.selectionTab ? selection?.replace(/\s+/g, ' ').trim() || '' : '';
    root.dataset.selectionHintVisible = String(!!text);
    // Retain the previous text until the hint has slid under the input card.
    if (text) hint = text;
    showHint = !!text;
  }
  export function setContext(next: ComposerContext) {
    modeMenu.close();
    effortMenu.close();
    context = next;
  }
  export function setStreaming(active: boolean) {
    streaming = active;
  }
</script>

<div
  title={hint}
  aria-hidden={!showHint}
  style:transform={showHint ? 'translateY(-100%)' : 'translateY(0)'}
  style:visibility={showHint ? 'visible' : 'hidden'}
  style:transition-delay={showHint ? '0s' : '0s, 220ms'}
  class="selection-hint-bar flex w-full shrink-0 select-none items-center gap-1.5 rounded-t-2xl border border-slate-200 bg-slate-100 px-2.5 text-xs text-slate-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-400"
  style="position:absolute;left:0;top:0;z-index:1;height:28px;min-height:28px;overflow:hidden;border-width:1px 1px 0;pointer-events:none;transition:transform 220ms cubic-bezier(0.22,1,0.36,1),visibility 0s"
>
  <span class="shrink-0 opacity-70" use:icon={'Quote'}></span>
  <span class="selection-hint-text min-w-0 flex-1 truncate">“{hint}”</span>
</div>
<!-- Replace the top border with padding so the hint never moves the message viewport. -->
<div
  style="position:relative;z-index:2"
  style:border-top-width={showHint ? '0' : undefined}
  style:padding-top={showHint ? 'calc(0.375rem + 1px)' : undefined}
  style:border-top-left-radius={showHint ? '0' : undefined}
  style:border-top-right-radius={showHint ? '0' : undefined}
  class="input-area flex w-full flex-col rounded-2xl border border-slate-200 bg-white px-1.5 py-1.5 shadow-sm transition-all duration-300 focus-within:border-rose-300 dark:border-neutral-700 dark:bg-neutral-900 dark:focus-within:border-rose-900"
>
  <ImageStrip {images} {icon} {t} {...preview} />
  <div class="flex items-end gap-1">
    <button
      type="button"
      onclick={capture}
      disabled={!captureEnabled}
      aria-hidden={!captureVisible}
      style="overflow:hidden;transition:opacity 180ms ease,transform 180ms ease,max-width 220ms ease,margin 220ms ease"
      style:opacity={captureVisible ? (captureEnabled ? 1 : 0.4) : 0}
      style:transform={captureVisible ? 'scale(1)' : 'scale(0.82)'}
      style:max-width={captureVisible ? '52px' : '0'}
      style:margin-inline={captureVisible ? undefined : '-2px'}
      title={t(imagesFull ? 'input-screenshot-full-tooltip' : 'input-screenshot-tooltip')}
      aria-label={t('input-screenshot-tooltip')}
      class="input-screenshot-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-rose-500 dark:text-neutral-500 dark:hover:bg-neutral-800"
      use:icon={'Screenshot'}
    ></button>
    <PromptInput
      value={draft}
      change={(value) => {
        draft = value;
        saveDraft(value);
      }}
      submit={(value) => {
        if (!streaming && (value || images.length)) send(value);
      }}
      maxHeight={112}
      onpaste={paste}
      placeholder={t('reader-bar-ask-placeholder')}
      style="max-height:7rem"
      class="min-w-0 flex-1 resize-none overflow-y-auto border-none bg-transparent px-1 py-1 text-sm leading-6 text-slate-900 outline-none placeholder:text-slate-400 dark:text-white dark:placeholder:text-neutral-600"
    />
    <button
      type="button"
      onclick={() => (streaming ? stop() : send(draft.trim()))}
      disabled={!enabled}
      data-mode={streaming ? 'stop' : 'send'}
      style="margin-left:2px"
      aria-label={t(streaming ? 'input-stop-tooltip' : 'input-send-tooltip')}
      class={[
        'input-send-btn flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-all',
        enabled ? 'bg-rose-500 hover:bg-rose-600 dark:bg-rose-600' : 'bg-slate-200 text-slate-400 dark:bg-neutral-800 dark:text-neutral-600',
      ]}
    >
      {#key streaming}
        <span class="inline-flex text-white" use:icon={streaming ? 'Stop' : 'Send'}></span>
      {/key}
    </button>
  </div>
</div>
<div class="input-status-row mt-1 flex min-w-0 select-none items-center gap-0.5 px-1">
  <ChoiceSelector
    bind:this={modeMenu}
    kind="chat-mode"
    {icon}
    values={modes}
    value={context.mode}
    adjustable={context.adjustable}
    title={t(context.adjustable ? 'chat-mode-title' : 'chat-mode-fixed')}
    tooltip={t(context.adjustable ? 'input-chat-mode-tooltip' : 'chat-mode-fixed')}
    label={modeLabel}
    glyph={modeGlyph}
    select={(mode) => (context = { ...context, mode: selectMode(mode) })}
  />
  <div class="min-w-0 flex-1"></div>
  <ContextRing {tokens} {limit} {t} {usageLine} />
  <ModelSelector {t} bridge={model} label changed={modelChanged} />
  <ChoiceSelector
    bind:this={effortMenu}
    kind="thinking-effort"
    {icon}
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
<div class="input-disclaimer select-none text-center text-[11px] leading-4 text-slate-400 dark:text-neutral-500">{t('input-ai-disclaimer')}</div>
