<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  // A streaming session supplies a stable outer node. Nested views own that node themselves.
  let {
    target,
    element = $bindable<HTMLElement | undefined>(),
    classes,
    role,
    preview,
    children,
  }: {
    target?: HTMLElement;
    element?: HTMLElement;
    classes: string;
    role?: 'user' | 'assistant';
    preview?: string;
    children: Snippet;
  } = $props();
  onMount(() => {
    if (!target) return;
    element = target;
    target.className = classes;
    if (role) target.dataset.chatRole = role;
    if (preview !== undefined) target.dataset.chatPreviewText = preview;
  });
</script>

{#if target}
  {@render children()}
{:else}
  <div bind:this={element} class={classes} data-chat-role={role} data-chat-preview-text={preview}>{@render children()}</div>
{/if}
