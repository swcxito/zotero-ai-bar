<script lang="ts">
  import { onMount, type Snippet } from 'svelte';
  import { popoverPosition } from './popoverPosition';

  let {
    anchor,
    skin,
    close,
    preferBelow = false,
    class: classes,
    role,
    label,
    children,
    style = '',
  }: {
    anchor: DOMRect;
    skin: (node: HTMLElement) => void;
    close: () => void;
    preferBelow?: boolean;
    class: string;
    role: 'tooltip' | 'toolbar' | 'status';
    label?: string;
    children: Snippet;
    style?: string;
  } = $props();

  let root: HTMLDivElement;
  let visible = $state(false);
  let dismissing = $state(false);
  let timer: number | undefined;
  let placement = $state<'above' | 'below'>('above');

  export function contains(node: Node) {
    return root.contains(node);
  }
  export function dismiss() {
    if (dismissing) return;
    dismissing = true;
    visible = false;
    timer = window.setTimeout(close, 180);
  }
  onMount(() => {
    skin(root);
    function position() {
      const pos = popoverPosition(
        anchor,
        { width: root.offsetWidth, height: root.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        8,
        preferBelow
      );
      placement = pos.placement;
      root.style.left = Math.round(pos.left) + 'px';
      root.style.top = Math.round(pos.top) + 'px';
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(root);
    const frame = window.requestAnimationFrame(() => {
      if (!dismissing) visible = true;
    });
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  });
</script>

<div
  bind:this={root}
  class={['zaibar-popover', classes]}
  {role}
  aria-label={label}
  aria-live={role === 'status' ? 'polite' : undefined}
  data-placement={placement}
  data-dismissing={dismissing || undefined}
  style={style || undefined}
  style:pointer-events={dismissing || role === 'tooltip' ? 'none' : 'auto'}
  style:opacity={visible ? 1 : 0}
  style:transform={visible ? 'none' : 'translateY(' + (placement === 'above' ? 5 : -5) + 'px) scale(.97)'}
>
  {@render children()}
</div>

<style>
  .zaibar-popover {
    position: fixed;
    z-index: 2147483647;
    box-sizing: border-box;
    max-width: calc(100vw - 16px);
    border-radius: var(--za-small-radius, 8px);
    background: var(--za-surface, #ffffff);
    color: var(--za-text, #1e293b);
    box-shadow: var(--za-popup-shadow, var(--za-shadow, 0 12px 32px rgba(15, 23, 42, 0.18)));
    font-family: var(--za-font, inherit);
    user-select: none;
    transition:
      opacity 160ms ease,
      transform 200ms cubic-bezier(0.2, 0.8, 0.2, 1);
  }
</style>
