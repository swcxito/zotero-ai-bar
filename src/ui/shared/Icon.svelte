<script lang="ts">
  import { buildSafeSvgElement, resolveIconValue } from './safeSvg';

  let {
    name,
    markup,
    model,
    size,
    class: classes,
  }: {
    name?: string;
    markup?: string;
    model?: string;
    size?: number;
    class?: string;
  } = $props();

  const resolved = $derived(resolveIconValue({ name, markup, model }));
  const sizeRem = $derived(size ?? resolved.defaultSize);
  const isSvg = $derived(!!resolved.value && resolved.value.startsWith('<svg'));

  function renderSvg(target: HTMLElement, source: string) {
    const paint = (next: string) => {
      target.replaceChildren(buildSafeSvgElement(target.ownerDocument, next));
    };
    paint(source);
    return {
      update(next: string) {
        paint(next);
      },
    };
  }
</script>

{#if resolved.value}
  {#if isSvg}
    <span
      class={classes}
      style={`width:${sizeRem}rem;height:${sizeRem}rem;font-size:${sizeRem}rem;display:inline-flex;align-items:center;justify-content:center;flex-shrink:0;line-height:0`}
      use:renderSvg={resolved.value}
    ></span>
  {:else}
    <img src={resolved.value} alt="" class={classes} style={`width:${sizeRem}rem;height:${sizeRem}rem;pointer-events:none;flex-shrink:0`} />
  {/if}
{/if}
