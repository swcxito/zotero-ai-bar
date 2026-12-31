<script lang="ts">
  import { mount, unmount, type Snippet } from 'svelte';
  import type { ClassValue } from 'svelte/elements';
  import SnippetHost from './SnippetHost.svelte';

  let {
    enabled,
    styleUrl,
    stylesheets = [],
    skin,
    id,
    class: className,
    style,
    display,
    pointerEvents,
    element = $bindable(),
    children,
  }: {
    enabled: boolean;
    styleUrl?: (href: string) => string;
    stylesheets?: readonly string[];
    skin?: (node: HTMLElement) => void;
    id?: string;
    class?: ClassValue;
    style?: string;
    display?: string;
    pointerEvents?: string;
    element?: HTMLElement;
    children: Snippet;
  } = $props();

  function attachShadow(node: HTMLElement) {
    if (!enabled) return;
    skin?.(node);
    const root = node.shadowRoot ?? node.attachShadow({ mode: 'open' });
    const doc = node.ownerDocument;
    for (const href of stylesheets) {
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = styleUrl?.(href) ?? href;
      root.append(link);
    }
    const app = mount(SnippetHost, { target: root, props: { children } });
    return {
      destroy() {
        void unmount(app);
      },
    };
  }
</script>

{#if enabled}
  <div bind:this={element} use:attachShadow {id} class={className} {style} style:display style:pointer-events={pointerEvents}></div>
{:else}
  <div bind:this={element} {id} class={className} {style} style:display style:pointer-events={pointerEvents}>
    {@render children()}
  </div>
{/if}
