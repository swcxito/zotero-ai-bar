<script lang="ts">
  import { onMount } from 'svelte';
  import type { HTMLTextareaAttributes } from 'svelte/elements';
  let {
    value,
    change,
    submit,
    maxHeight,
    animated = false,
    placeholder,
    ...attrs
  }: Pick<HTMLTextareaAttributes, 'onfocus' | 'onblur' | 'onpaste' | 'disabled' | 'class' | 'style'> & {
    value: string;
    placeholder: string;
    change: (value: string) => void;
    submit: (value: string, event: KeyboardEvent) => void;
    maxHeight: number;
    animated?: boolean;
  } = $props();
  let field: HTMLTextAreaElement;
  // Measure out of flow so a new keystroke can't reset a running transition.
  let width = 0;
  function resize() {
    if (!animated) {
      field.style.height = 'auto';
      if (field.value && field.scrollHeight) field.style.height = Math.min(field.scrollHeight, maxHeight) + 'px';
      return;
    }
    if (!field.isConnected) return;
    width = field.getBoundingClientRect().width;
    if (!width) return;
    const probe = field.cloneNode(false) as HTMLTextAreaElement;
    probe.removeAttribute('placeholder');
    probe.style.cssText += ';position:absolute;visibility:hidden;transition:none;height:auto;overflow:hidden;width:' + width + 'px';
    probe.value = field.value;
    field.after(probe);
    const height = Math.min(probe.scrollHeight, maxHeight);
    probe.remove();
    if (height) field.style.height = height + 'px';
  }
  onMount(() => {
    const win = field.ownerDocument.defaultView!;
    const observer = new win.ResizeObserver(() => {
      if (field.getBoundingClientRect().width !== width) resize();
    });
    if (animated) observer.observe(field);
    const frame = win.requestAnimationFrame(resize);
    return () => {
      observer.disconnect();
      win.cancelAnimationFrame(frame);
    };
  });
  $effect(() => {
    if (!value || animated) resize();
  });
  function keydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submit(field.value.trim(), event);
  }
</script>

<!-- Zotero checks this marker before processing reader shortcuts. -->
<textarea
  {...attrs}
  bind:this={field}
  rows="1"
  class:animated
  contenteditable="true"
  {value}
  {placeholder}
  aria-label={placeholder}
  oninput={() => {
    change(field.value);
    if (!animated) resize();
  }}
  onkeydown={keydown}
></textarea>

<style>
  @media (prefers-reduced-motion: no-preference) {
    textarea.animated {
      transition: height 180ms cubic-bezier(0.2, 0.65, 0.25, 1);
    }
  }
</style>
