<script lang="ts">
  import { onDestroy } from 'svelte';
  import { createStreamRenderer } from '../../utils/streamRenderer';
  import type { MarkdownRenderContext } from '../../types/chatUIMessage';

  let {
    text,
    streaming = false,
    commentary = false,
    pending = false,
    extraClass = '',
    itemId,
    renderContext,
    renderMarkdown,
    patchMarkdown,
    releaseMarkdownTree,
    onRendered,
  }: {
    text: string;
    streaming?: boolean;
    commentary?: boolean;
    pending?: boolean;
    extraClass?: string;
    itemId?: number;
    renderContext?: MarkdownRenderContext;
    renderMarkdown: (text: string, itemId?: number, context?: MarkdownRenderContext) => Promise<string>;
    patchMarkdown: (root: HTMLElement, html: string) => void;
    releaseMarkdownTree: (root: HTMLElement) => void;
    onRendered?: () => void;
  } = $props();

  let container = $state<HTMLDivElement>();
  let renderedText: string | undefined;
  let version = 0;

  const renderer = createStreamRenderer(
    async (value, isCurrent) => {
      if (!container || !isCurrent()) return;
      const ticket = ++version;
      const html = await renderMarkdown(value, itemId, renderContext);
      if (!container || !container.isConnected || !isCurrent() || ticket !== version) return;
      patchMarkdown(container, html);
      renderedText = value;
      onRendered?.();
    },
    (callback, delay) => {
      const view = container?.ownerDocument?.defaultView ?? globalThis;
      const timer = view.setTimeout(callback, delay);
      return () => view.clearTimeout(timer);
    },
    () => container?.ownerDocument?.defaultView?.performance?.now?.() ?? globalThis.performance?.now?.() ?? Date.now()
  );

  $effect(() => {
    const target = container;
    const currentText = text;
    const isStreaming = streaming;
    if (!target) return;
    if (currentText === renderedText) return;
    if (!currentText) {
      version++;
      releaseMarkdownTree(target);
      target.replaceChildren();
      renderedText = '';
      return;
    }
    if (!isStreaming || renderedText === undefined) {
      // Finalized content and the very first visible chunk render immediately (0ms wait).
      void renderer.flush(currentText).catch(() => undefined);
    } else {
      renderer.update(currentText);
    }
  });

  onDestroy(() => {
    version++;
    renderer.dispose();
    if (container) releaseMarkdownTree(container);
  });
</script>

<div
  bind:this={container}
  class={['chat-message-content', commentary && 'chat-tool-commentary', pending && 'chat-tool-pending-text', extraClass]}
></div>
