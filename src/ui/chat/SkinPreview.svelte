<script lang="ts">
  import { onMount } from 'svelte';
  import Message from './Message.svelte';
  import ToolCard from './ToolCard.svelte';
  import { PREVIEW_ANSWER } from './previewAnswer';
  import type { PreviewProps } from './contract';
  const { root, icon, t, markdown, copy }: PreviewProps & { root: HTMLElement } = $props();
  const question = 'Transformer 为什么不需要循环结构？请结合论文解释它处理长距离依赖的优势，并给我一个直观例子。';
  const followup = '再简短总结一下。';
  let reply: ReturnType<typeof Message>;
  onMount(() => {
    root.className = 'zaibar-skin-preview message-container';
    root.setAttribute('aria-label', '皮肤预览');
    reply.finish();
    markdown(root.querySelector<HTMLElement>('.chat-message-content')!, PREVIEW_ANSWER);
  });
</script>

<div class="zaibar-skin-preview-note">视觉预览 · 固定对话内容 · 不写入聊天记录</div>
<Message {icon} {t} user text={question} copy={() => copy(question)} />
<ToolCard
  initial={{
    t,
    icon,
    name: 'search_papers',
    summary: '已完成 · 找到 3 篇相关文献',
    details: 'Attention Is All You Need (2017)\n相关文献 2 篇\n页码与引用信息已读取',
    expanded: true,
  }}
/>
<Message
  bind:this={reply}
  {icon}
  {t}
  user={false}
  response="saved"
  copy={(raw) => copy(raw ? PREVIEW_ANSWER : (root.querySelector('[data-chat-role=assistant] .chat-message')?.textContent ?? ''))}
/>
<Message {icon} {t} user text={followup} copy={() => copy(followup)} />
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
