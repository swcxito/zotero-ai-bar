<script lang="ts">
  import { onMount } from 'svelte';
  const { messages }: { messages: HTMLElement[] } = $props();
  let note: HTMLDivElement;
  // Exercise the production message actions, tool card and Markdown renderer in preview.
  onMount(() => {
    note.after(...messages);
  });
</script>

<div bind:this={note} class="zaibar-skin-preview-note">视觉预览 · 固定对话内容 · 不写入聊天记录</div>
<div class="zaibar-skin-preview-controls">
  <span>控件状态</span>
  <button type="button">主要操作</button>
  <button type="button">次要操作</button>
  <button type="button" disabled>不可用</button>
  <input placeholder="输入框与焦点状态" aria-label="预览输入框" />
</div>
<div class="input-area zaibar-skin-preview-composer">
  <textarea placeholder="消息输入区预览（不会发送）" aria-label="预览消息输入区"></textarea>
  <button class="input-send-btn" type="button">发送</button>
</div>
