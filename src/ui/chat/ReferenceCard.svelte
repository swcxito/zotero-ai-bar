<script lang="ts">
  import { flushSync } from 'svelte';
  import type { MessageProps } from './contract';
  import Icon from '../shared/Icon.svelte';

  const { reference, comment, locate, t }: Pick<MessageProps, 'locate' | 't'> & { reference: string; comment?: string } = $props();

  function bindLocation(node: HTMLElement) {
    if (!locate) return;
    const target = locate;
    node.setAttribute('role', 'link');
    node.tabIndex = 0;
    const win = node.ownerDocument.defaultView!;
    let timer: number | undefined;
    let clear: (() => void) | undefined;
    const leave = () => {
      win.clearInterval(timer);
      timer = undefined;
      clear?.();
      clear = undefined;
    };
    const enter = () => {
      leave();
      clear = target.highlight();
      // Zotero can detach or hide the entire host without a mouseleave event.
      timer = win.setInterval(() => {
        if (!node.isConnected || !node.getClientRects().length) leave();
      }, 500);
    };
    const open = () => {
      const root = node.getRootNode() as ShadowRoot & { getSelection?: () => Selection | null };
      const selection = root.getSelection?.() ?? node.ownerDocument.getSelection();
      if (!selection || selection.isCollapsed) target.open();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Enter') target.open();
    };
    node.addEventListener('mouseenter', enter);
    node.addEventListener('mouseleave', leave);
    node.addEventListener('click', open);
    node.addEventListener('keydown', keydown);
    return {
      destroy() {
        leave();
        node.removeEventListener('mouseenter', enter);
        node.removeEventListener('mouseleave', leave);
        node.removeEventListener('click', open);
        node.removeEventListener('keydown', keydown);
      },
    };
  }
  let expanded = $state(false);
  let clipped = $state(false);
  function measure(body: HTMLElement) {
    const observer = new body.ownerDocument.defaultView!.ResizeObserver(() => {
      if (!expanded && body.clientHeight) clipped = body.scrollHeight > body.clientHeight + 1;
    });
    observer.observe(body);
    return { destroy: () => observer.disconnect() };
  }
</script>

<div class="chat-reference-card w-full px-2.5 text-left text-skin-muted">
  <div class="flex items-start gap-1.5">
    <span class="mt-1 shrink-0 select-none opacity-70"><Icon name="Quote" /></span>
    <div class="min-w-0 flex-1">
      <div
        class="chat-reference-text overflow-hidden whitespace-pre-wrap break-words leading-5"
        style:max-height={expanded ? 'none' : '2.5rem'}
        use:measure
        use:bindLocation
        title={locate?.title}
        class:cursor-pointer={!!locate}
      >
        “{reference}”
      </div>
      <button
        type="button"
        class="chat-reference-toggle mt-1 select-none font-medium text-skin-faint hover:text-skin-accent-soft-ink"
        style:display={clipped ? '' : 'none'}
        aria-expanded={expanded}
        onclick={() => flushSync(() => (expanded = !expanded))}
      >
        {t(expanded ? 'chat-reference-collapse' : 'chat-reference-expand')}
      </button>
      {#if comment}
        <div class="chat-reference-comment mt-1 whitespace-pre-wrap break-words text-left text-skin-base">{comment}</div>
      {/if}
    </div>
  </div>
</div>
