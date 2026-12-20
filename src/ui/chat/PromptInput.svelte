<script lang="ts">
  import { onMount } from 'svelte';
  import type { HTMLTextareaAttributes } from 'svelte/elements';
  let {
    value,
    change,
    submit,
    maxHeight,
    placeholder,
    ...attrs
  }: Pick<HTMLTextareaAttributes, 'onfocus' | 'onblur' | 'onpaste' | 'disabled' | 'class' | 'style'> & {
    value: string;
    placeholder: string;
    change: (value: string) => void;
    submit: (value: string) => void;
    maxHeight: number;
  } = $props();
  let field: HTMLTextAreaElement;
  function resize() {
    field.style.height = 'auto';
    if (!field.value || !field.isConnected) return;
    const height = field.scrollHeight;
    if (height) field.style.height = Math.min(height, maxHeight) + 'px';
  }
  onMount(() => {
    // A restored composer draft may be mounted before its host joins the document.
    if (!field.value) return;
    const win = field.ownerDocument.defaultView!;
    const frame = win.requestAnimationFrame(resize);
    return () => win.cancelAnimationFrame(frame);
  });
  $effect(() => {
    if (!value) field.style.height = 'auto';
  });
  function keydown(event: KeyboardEvent) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submit(field.value.trim());
  }
</script>

<!-- Zotero checks this marker before processing reader shortcuts. -->
<textarea
  {...attrs}
  bind:this={field}
  rows="1"
  contenteditable="true"
  {value}
  {placeholder}
  aria-label={placeholder}
  oninput={() => {
    change(field.value);
    resize();
  }}
  onkeydown={keydown}
></textarea>
