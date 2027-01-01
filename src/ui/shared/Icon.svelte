<script module lang="ts">
  let svgInstanceUid = 0;

  const LOCAL_REF_ATTRS = ['clip-path', 'mask', 'filter', 'fill', 'stroke'] as const;

  function scopeLocalSvgIds(svg: SVGElement) {
    const idNodes = svg.querySelectorAll('[id]');
    if (!idNodes.length) return;
    const suffix = `-${++svgInstanceUid}`;
    const map = new Map<string, string>();
    for (const node of idNodes) {
      const oldId = node.getAttribute('id');
      if (!oldId) continue;
      const nextId = oldId + suffix;
      map.set(oldId, nextId);
      node.setAttribute('id', nextId);
    }
    if (!map.size) return;
    const rewrite = (value: string) =>
      value.replace(/url\(\s*(['"]?)#([\w.-]+)\1\s*\)/gi, (full, q, id) => (map.has(id) ? `url(${q}#${map.get(id)}${q})` : full));
    for (const node of svg.querySelectorAll('*')) {
      for (const attr of LOCAL_REF_ATTRS) {
        const val = node.getAttribute(attr);
        if (val && val.includes('#')) node.setAttribute(attr, rewrite(val));
      }
      const styleAttr = node.getAttribute('style');
      if (styleAttr && styleAttr.includes('#')) node.setAttribute('style', rewrite(styleAttr));
    }
  }
</script>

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
      const svg = buildSafeSvgElement(target.ownerDocument, next);
      scopeLocalSvgIds(svg);
      target.replaceChildren(svg);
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
