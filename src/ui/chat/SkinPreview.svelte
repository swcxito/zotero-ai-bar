<script lang="ts">
  import { onMount } from 'svelte';
  import Message from './Message.svelte';
  import ToolCard from './ToolCard.svelte';
  import ToolActivity from './ToolActivity.svelte';
  import AskUser from './AskUser.svelte';
  import FindBar from './FindBar.svelte';
  import Composer from './Composer.svelte';
  import { PREVIEW_ANSWER } from './previewAnswer';
  import type { Answer, ChatMode, ComposerProps, PreviewProps, Question, ReferenceHint } from './contract';
  import type { ChatMessageSnapshot } from '../../types/chatUIMessage';
  import type { ChatImage } from '../../utils/chatImages';

  const { root, t, markdown, copy }: PreviewProps & { root: HTMLElement } = $props();
  const question = 'Transformer 为什么不需要循环结构？请结合论文解释它处理长距离依赖的优势，并给我一个直观例子。';
  const followup = '再简短总结一下。';
  const previewReferences = [
    {
      text: 'Self-attention, sometimes called intra-attention is an attention mechanism relating different positions of a single sequence in order to compute a representation of the sequence.',
      comment: '重点解释这段与 RNN 的差异',
    },
  ];
  const defaultPreviewHints: ReferenceHint[] = [
    {
      key: 'preview-hint-1',
      text: 'The Transformer relies entirely on an attention mechanism to draw global dependencies between input and output.',
      comment: '点击可编辑引用评论',
      pinned: true,
    },
  ];
  const askQuestions: Question[] = [
    {
      question: '接下来希望重点展开哪一部分？',
      options: [
        { label: '直觉例子与复杂度对比', description: '用一句话例子比较 RNN 与自注意力的信息路径' },
        { label: '公式推导与缩放因子', description: '解释为什么要除以 √d_k' },
      ],
      isOther: true,
      multiple: false,
      isSecret: false,
    },
  ];
  const previewModels = [
    { providerId: 'anthropic', provider: 'Anthropic', id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', icon: 'claude' },
    { providerId: 'openai', provider: 'OpenAI', id: 'gpt-5', name: 'GPT-5', icon: 'gpt' },
    { providerId: 'google', provider: 'Google', id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', icon: 'gemini' },
    { providerId: 'deepseek', provider: 'DeepSeek', id: 'deepseek-r1', name: 'DeepSeek R1', icon: 'deepseek' },
  ];
  const previewReplyStyles = [
    { id: 'academic', name: '学术精简', description: '优先给出结论、依据与引用位置' },
    { id: 'tutorial', name: '教学讲解', description: '先给直觉类比，再补充形式化定义' },
  ];

  let findBar = $state<ReturnType<typeof FindBar>>();
  let findIndex = 0;
  let findTotal = 0;
  let activityOpen = $state(false);
  let submittedAnswers = $state.raw<Answer[]>();
  let composer = $state<ReturnType<typeof Composer>>();
  let previewHints = $state.raw<ReferenceHint[]>(defaultPreviewHints);
  let previewImages = $state.raw<ChatImage[]>([]);
  let previewStreaming = $state(false);
  let selectedModel = $state({ providerId: 'anthropic', id: 'claude-sonnet-4-5' });
  let selectedReplyStyle = $state('');
  const modelSubscribers = new Set<() => void>();
  const styleSubscribers = new Set<() => void>();
  const showHintToggle = $derived(previewHints.length > 0);

  function syncFind(step = 0) {
    const field = findBar?.field();
    const query = field?.value.trim() ?? '';
    if (!query) {
      findIndex = 0;
      findTotal = 0;
      findBar?.update(false, 0, 0);
      return;
    }
    if (!findTotal) {
      findTotal = 3;
      findIndex = 0;
    } else if (step) {
      findIndex = (findIndex + step + findTotal) % findTotal;
    }
    findBar?.update(true, findIndex, findTotal);
  }

  function resetFind() {
    const field = findBar?.field();
    if (field) field.value = '';
    syncFind();
  }

  function togglePreviewHints() {
    const next = previewHints.length ? [] : defaultPreviewHints.map((item) => ({ ...item }));
    previewHints = next;
    composer?.setHint(next);
  }

  function togglePreviewStreaming() {
    previewStreaming = !previewStreaming;
    composer?.setStreaming(previewStreaming);
  }

  const previewComposerProps: Omit<ComposerProps, 't' | 'usageLine'> = {
    initialSessionId: '__skin-preview__',
    initialDraft: '',
    maxImages: 9,
    changeReference(key, comment) {
      previewHints =
        comment === undefined
          ? previewHints.filter((entry) => entry.key !== key)
          : previewHints.map((entry) => (entry.key === key ? { ...entry, comment: comment.trim() || undefined } : entry));
      composer?.setHint(previewHints);
    },
    saveDraft() {},
    capture() {},
    scanFigures: async (publish) => {
      publish({ moreBelow: false, origin: 0, scanned: 15, total: 15, failed: 0, figures: [] });
    },
    send() {
      composer?.clearDraft();
    },
    stop() {
      previewStreaming = false;
      composer?.setStreaming(false);
    },
    addImage(src, caption) {
      if (previewImages.length >= 9) return;
      previewImages = [...previewImages, caption ? { src, caption } : { src }];
      composer?.setImages(previewImages);
    },
    preview: {
      remove(index) {
        previewImages = previewImages.filter((_, i) => i !== index);
        composer?.setImages(previewImages);
      },
      open() {},
    },
    model: {
      read() {
        const active = previewModels.find((m) => m.providerId === selectedModel.providerId && m.id === selectedModel.id) ?? previewModels[0];
        return { name: active.name, icon: active.icon, version: '', variants: [], types: [] };
      },
      list() {
        return previewModels.map((m) => ({
          ...m,
          selected: m.providerId === selectedModel.providerId && m.id === selectedModel.id,
        }));
      },
      select(providerId, id) {
        selectedModel = { providerId, id };
        for (const notify of modelSubscribers) notify();
      },
      add() {},
      subscribe(_anchor, refresh) {
        modelSubscribers.add(refresh);
        return () => modelSubscribers.delete(refresh);
      },
    },
    replyStyle: {
      read() {
        const active = previewReplyStyles.find((item) => item.id === selectedReplyStyle);
        return active ? { id: active.id, name: active.name } : undefined;
      },
      list: () => previewReplyStyles,
      select(id) {
        selectedReplyStyle = id;
        for (const notify of styleSubscribers) notify();
      },
      manage() {},
      subscribe(refresh) {
        styleSubscribers.add(refresh);
        return () => styleSubscribers.delete(refresh);
      },
    },
    selectMode: (mode: ChatMode) => mode,
    selectEffort() {},
    modelChanged() {},
  };

  const previewSnapshot: ChatMessageSnapshot = {
    revision: 1,
    presentation: {
      activityItems: [],
      visibleItems: [
        {
          kind: 'tool',
          key: 'preview-search-papers',
          toolCallId: 'preview-search-papers',
          toolName: 'search_papers',
          summary: '已完成 · 找到 3 篇相关文献',
          details: 'Attention Is All You Need (2017)\n相关文献 2 篇\n页码与引用信息已读取',
          state: 'output-available',
          running: false,
          isError: false,
          defaultExpanded: true,
        },
        {
          kind: 'text',
          key: 'preview-answer',
          text: PREVIEW_ANSWER,
          commentary: false,
          pending: false,
          isFinal: true,
          streaming: false,
        },
      ],
      sources: [
        {
          key: 'preview-source-arxiv',
          kind: 'url',
          sourceId: 'arxiv-1706-03762',
          title: 'arXiv:1706.03762',
          url: 'https://arxiv.org/abs/1706.03762',
        },
        {
          key: 'preview-source-pdf',
          kind: 'document',
          sourceId: 'local-pdf',
          title: 'Attention Is All You Need.pdf',
          filename: 'Attention Is All You Need.pdf',
        },
      ],
      hasActivity: false,
      hasFinalAnswer: true,
      activityStatus: '',
      answerMarkdown: PREVIEW_ANSWER,
      historyMarkdown: PREVIEW_ANSWER,
      inToolPhase: false,
    },
    message: {
      id: 'skin-preview-reply',
      role: 'assistant',
      parts: [{ type: 'text', text: PREVIEW_ANSWER, state: 'done' }],
      metadata: {
        sessionId: '__skin-preview__',
        requestId: 0,
        messageId: 'skin-preview-reply',
        backend: 'saved',
        sourceLabel: 'Attention Is All You Need',
        completed: true,
      },
    },
    usage: {
      promptTokens: 2480,
      cachedTokens: 1520,
      completionTokens: 486,
      totalTokens: 2966,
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
    composer?.setHint(previewHints);
    composer?.setContext({
      sessionId: '__skin-preview__',
      mode: 'agent',
      adjustable: true,
      allowStyle: true,
      captureVisible: true,
      captureAvailable: true,
      figureSource: '__skin-preview__',
      effort: 'medium',
      efforts: ['low', 'medium', 'high', 'xhigh'],
    });
    composer?.setTokens(
      {
        text: '53.8K / 128K',
        title: t('token-usage-context-title'),
        ratio: 0.42,
        usageText: '53.8K / 128K',
        percentText: '42%',
        ioText: `${t('token-usage-input')}: 48,200 · ${t('token-usage-output')}: 5,600`,
      },
      128000
    );
  });
</script>

<div class="zaibar-skin-preview-note">视觉预览 · 固定对话内容 · 不写入聊天记录</div>
<Message {t} user text={question} references={previewReferences} copy={() => copy(question)} />
<Message
  {t}
  user={false}
  response="saved"
  snapshot={previewSnapshot}
  retry={() => false}
  copy={(raw) => copy(raw ? PREVIEW_ANSWER : (root.querySelector('[data-chat-role=assistant] .chat-message')?.textContent ?? ''))}
/>
<Message {t} user text={followup} copy={() => copy(followup)} />

<section class="zaibar-skin-preview-section" aria-label="对话控件预览">
  <div class="zaibar-skin-preview-tools-head">
    <div class="zaibar-skin-preview-tools-title">对话控件（实际组件）</div>
    {#if submittedAnswers}
      <div class="zaibar-skin-preview-pills">
        <button type="button" onclick={() => (submittedAnswers = undefined)}>重新询问</button>
      </div>
    {/if}
  </div>
  <FindBar bind:this={findBar} {t} search={() => syncFind()} move={(step) => syncFind(step)} close={resetFind} />
  <ToolActivity title={t('chat-tool-activity')} expanded={activityOpen} status="已完成 · 2 步" onToggle={() => (activityOpen = !activityOpen)}>
    <ToolCard
      name="thinking"
      summary="已思考 · 2.1s"
      details={{ kind: 'reasoning', text: '先确认选中论文的段落范围，再整理自注意力与 RNN 的路径差异。' }}
      isReasoning={true}
    />
    <ToolCard
      name="read"
      label="读取正文"
      summary="p. 3-5 · 2,140 字符"
      details={'tool: read({ pageRange: "3-5" })\nreturned: pages 3-5 (2,140 chars)'}
    />
  </ToolActivity>
  {#if submittedAnswers}
    <ToolCard name="ask_user" summary="已完成 · 用户已确认" details={{ kind: 'answers', answers: submittedAnswers }} expanded={true} />
  {:else}
    <AskUser questions={askQuestions} {t} submit={(answers) => (submittedAnswers = answers)} />
  {/if}
</section>

<section class="zaibar-skin-preview-section" aria-label="消息输入区预览">
  <div class="zaibar-skin-preview-tools-head">
    <div class="zaibar-skin-preview-tools-title">消息输入区（实际组件）</div>
    <div class="zaibar-skin-preview-pills" role="group" aria-label="输入区状态切换">
      <button type="button" class:is-active={showHintToggle} aria-pressed={showHintToggle} onclick={togglePreviewHints}>引用条</button>
      <button type="button" class:is-active={previewStreaming} aria-pressed={previewStreaming} onclick={togglePreviewStreaming}>生成中</button>
    </div>
  </div>
  <Composer bind:this={composer} {t} usageLine={(usage) => t('token-usage-used', { args: { usage } })} {...previewComposerProps} />
</section>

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

  .zaibar-skin-preview-section {
    display: flex;
    flex-direction: column;
    gap: 8px;
    border-top: 1px solid var(--za-line);
    padding-top: 12px;
    min-width: 0;
  }

  .zaibar-skin-preview-section :global(.agent-ask-user),
  .zaibar-skin-preview-section :global(.chat-tool-activity),
  .zaibar-skin-preview-section :global(.tool-call-box),
  .zaibar-skin-preview-section :global(.input-area-wrapper) {
    margin-block: 0;
  }

  .zaibar-skin-preview-tools-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  .zaibar-skin-preview-tools-title {
    font-size: 12px;
    font-weight: 600;
    color: var(--za-muted);
  }

  .zaibar-skin-preview-pills {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 2px;
    border-radius: var(--za-small-radius);
    border: 1px solid var(--za-line);
    background: var(--za-raised);
  }

  .zaibar-skin-preview-pills button {
    border: 0;
    border-radius: calc(var(--za-small-radius) - 2px);
    background: transparent;
    color: var(--za-muted);
    padding: 3px 7px;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    transition:
      background-color 150ms ease,
      color 150ms ease;
  }

  .zaibar-skin-preview-pills button:hover {
    color: var(--za-text);
  }

  .zaibar-skin-preview-pills button.is-active {
    background: var(--za-accent-soft);
    color: var(--za-accent-soft-ink);
  }

  :global(.zaibar-skin-preview .chat-message img) {
    width: 32px;
    height: 32px;
    object-fit: contain;
  }
</style>
