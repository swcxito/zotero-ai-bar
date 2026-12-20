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
    style,
  }: {
    anchor: DOMRect;
    skin: (node: HTMLElement) => void;
    close: () => void;
    preferBelow?: boolean;
    class: string;
    role: 'tooltip' | 'toolbar' | 'status';
    label?: string;
    children: Snippet;
    style: string;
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
  class={classes}
  {role}
  aria-label={label}
  aria-live={role === 'status' ? 'polite' : undefined}
  data-placement={placement}
  data-dismissing={dismissing || undefined}
  style={'position:fixed;z-index:2147483647;box-sizing:border-box;max-width:calc(100vw - 16px);border-radius:var(--small-radius,8px);background:var(--surface);color:var(--text);box-shadow:var(--shadow);user-select:none;transition:opacity 160ms ease,transform 200ms cubic-bezier(.2,.8,.2,1);' +
    style}
  style:pointer-events={dismissing || role === 'tooltip' ? 'none' : 'auto'}
  style:opacity={visible ? 1 : 0}
  style:transform={visible ? 'none' : 'translateY(' + (placement === 'above' ? 5 : -5) + 'px) scale(.97)'}
>
  {@render children()}
</div>
