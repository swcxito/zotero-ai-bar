<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  // A streaming session supplies a stable outer node. Nested views own that node themselves.
  let {
    target,
    element = $bindable<HTMLElement | undefined>(),
    classes,
    role,
    preview,
    markdown,
    translationPreview,
    sourceLabel,
    children,
  }: {
    target?: HTMLElement;
    element?: HTMLElement;
    classes: string;
    role?: 'user' | 'assistant';
    preview?: string;
    markdown?: string;
    translationPreview?: string;
    sourceLabel?: string;
    children: Snippet;
  } = $props();

  onMount(() => {
    if (!target) return;
    element = target;
    target.className = classes;
    if (role) target.dataset.chatRole = role;
  });

  $effect(() => {
    if (!target) return;
    if (preview !== undefined) target.dataset.chatPreviewText = preview;
    else delete target.dataset.chatPreviewText;
    if (markdown !== undefined) target.dataset.markdown = markdown;
    else delete target.dataset.markdown;
    if (translationPreview) target.dataset.chatTranslationPreview = translationPreview;
    else delete target.dataset.chatTranslationPreview;
    if (sourceLabel) target.dataset.sourceLabel = sourceLabel;
    else delete target.dataset.sourceLabel;
  });
</script>

{#if target}
  {@render children()}
{:else}
  <div
    bind:this={element}
    class={classes}
    data-chat-role={role}
    data-chat-preview-text={preview}
    data-markdown={markdown}
    data-chat-translation-preview={translationPreview || undefined}
    data-source-label={sourceLabel || undefined}
  >
    {@render children()}
  </div>
{/if}
