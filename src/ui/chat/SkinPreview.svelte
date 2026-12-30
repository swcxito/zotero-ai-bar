<script lang="ts">
  import { onMount } from 'svelte';
  import Message from './Message.svelte';
  import ToolCard from './ToolCard.svelte';
  import { PREVIEW_ANSWER } from './previewAnswer';
  import type { PreviewProps } from './contract';
  import type { ChatMessageSnapshot } from '../../types/chatUIMessage';

  const { root, t, markdown, copy }: PreviewProps & { root: HTMLElement } = $props();
  const question = 'Transformer 为什么不需要循环结构？请结合论文解释它处理长距离依赖的优势，并给我一个直观例子。';
  const followup = '再简短总结一下。';

  const previewSnapshot: ChatMessageSnapshot = {
    revision: 1,
    message: {
      id: 'skin-preview-reply',
      role: 'assistant',
      parts: [{ type: 'text', text: PREVIEW_ANSWER, state: 'done' }],
      metadata: {
        sessionId: '__skin-preview__',
        requestId: 0,
        messageId: 'skin-preview-reply',
        backend: 'saved',
        completed: true,
      },
    },
    answerMarkdown: PREVIEW_ANSWER,
    previewText: PREVIEW_ANSWER,
    started: true,
    complete: true,
    aborted: false,
    retryDisabled: true,
  };

  onMount(() => {
    root.className = 'zaibar-skin-preview message-container';
    root.setAttribute('aria-label', '皮肤预览');
    const target = root.querySelector<HTMLElement>('[data-chat-role=assistant] .chat-message-content');
    if (target) markdown(target, PREVIEW_ANSWER);
  });
</script>

<div class="zaibar-skin-preview-note">视觉预览 · 固定对话内容 · 不写入聊天记录</div>
<Message {t} user text={question} copy={() => copy(question)} />
<ToolCard
  name="search_papers"
  summary="已完成 · 找到 3 篇相关文献"
  details={'Attention Is All You Need (2017)\n相关文献 2 篇\n页码与引用信息已读取'}
  expanded={true}
/>
<Message
  {t}
  user={false}
  response="saved"
  snapshot={previewSnapshot}
  copy={(raw) => copy(raw ? PREVIEW_ANSWER : (root.querySelector('[data-chat-role=assistant] .chat-message')?.textContent ?? ''))}
/>
<Message {t} user text={followup} copy={() => copy(followup)} />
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

<style>
  :global([data-zaibar-skin] .zaibar-skin-preview) {
    display: flex;
    flex-direction: column;
    gap: 14px;
    padding: 12px 14px 28px;
    min-width: 0;
    box-sizing: border-box;
  }

  .zaibar-skin-preview-note {
    color: var(--za-muted);
    font-size: 11px;
    letter-spacing: 0.04em;
    border-bottom: 1px solid var(--za-line);
    padding-bottom: 8px;
  }

  .zaibar-skin-preview-controls {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    border: var(--za-border-width) solid var(--za-line);
    border-radius: var(--za-small-radius);
    background: var(--za-surface);
    padding: 12px;
  }

  .zaibar-skin-preview-controls > span {
    width: 100%;
    color: var(--za-muted);
    font-size: 12px;
  }

  .zaibar-skin-preview-controls button {
    background: var(--za-soft);
    color: var(--za-accent-soft-ink);
    border: 1px solid var(--za-control-line);
    border-radius: var(--za-small-radius);
    padding: 6px 10px;
  }

  .zaibar-skin-preview-controls button:first-of-type {
    background: var(--za-accent);
    color: var(--za-accent-ink);
  }

  .zaibar-skin-preview-controls button:disabled {
    opacity: 0.48;
  }

  .zaibar-skin-preview-controls input {
    min-width: 0;
    flex: 1 1 150px;
    background: var(--za-raised);
    color: var(--za-text);
    border: 1px solid var(--za-control-line);
    border-radius: var(--za-small-radius);
    box-shadow: var(--za-input-shadow);
    padding: 6px 9px;
  }

  .zaibar-skin-preview-composer {
    display: flex;
    gap: 8px;
    align-items: end;
    padding: 9px;
    min-height: 72px;
  }

  .zaibar-skin-preview-composer textarea {
    flex: 1;
    min-width: 0;
    resize: vertical;
    background: transparent;
    border: 0;
    min-height: 48px;
  }

  .zaibar-skin-preview-composer button {
    padding: 7px 10px;
    border-radius: var(--za-small-radius);
    background: var(--za-accent);
    color: var(--za-accent-ink);
  }

  .zaibar-skin-preview-composer button:hover {
    background: var(--za-accent-hover);
  }

  :global(.zaibar-skin-preview .chat-message img) {
    width: 32px;
    height: 32px;
    object-fit: contain;
  }
</style>
