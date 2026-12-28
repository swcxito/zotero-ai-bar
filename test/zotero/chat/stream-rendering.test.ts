import { assert } from 'chai';
import { mountInputArea, registerInputAreaController } from '../../../src/ui/hosts/chat/inputArea';
import { ChatBox, disposeChatMessage, createToolActivity } from '../../../src/ui/hosts/chat/messages';
import { normalizeTranslationResultCandidate } from '../../../src/utils/translation';
import { Session } from '../../../src/modules/chatManager';
import {
  attachMarkdownHandlers,
  consumeAgentStream,
  onLLMStreamEndV2,
  onLLMStreamUpdateV2,
  onLLMStreamErrorV2,
  onReasoningStartV2,
  onReasoningDeltaV2,
  onReasoningEndV2,
  onToolCallStartV2,
  onToolCallEndV2,
  onTokenUsageUpdateV2,
  onAgentAskUser,
  onTranslationPartialV2,
  clearTranslationPreviewV2,
} from '../../../src/ui/hosts/chat/chatUI';
import { contextTokenInfo } from '../../../src/utils/tokenUsage';
import { getString } from '../../../src/utils/locale';
import { renderMarkdown, type MarkdownRenderContext } from '../../../src/utils/markdown';
import { updateMarkdownContent } from '../../../src/utils/markdownContent';
import katex from 'katex';
import hljs from 'highlight.js';

describe('API text streaming in isolated Zotero', function () {
  let wrapper: HTMLElement;
  let pop: HTMLElement;
  let session: Session;

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
  });

  beforeEach(function () {
    const doc = Zotero.getMainWindow().document;
    session = new Session('stream-render-test', { kind: 'translation' });
    wrapper = doc.createElement('div');
    wrapper.dataset.sessionId = session.id;
    pop = ChatBox({ doc, response: 'streaming' });
    wrapper.appendChild(pop);
    doc.documentElement.appendChild(wrapper);
    session.pending = { messagePop: pop, currentTextSegment: pop.querySelector('.chat-message-content'), isAgentMode: true };
    addon.data.sharedInputAreas.add(wrapper);
  });

  afterEach(function () {
    addon.data.sharedInputAreas.delete(wrapper);
    disposeChatMessage(pop);
    wrapper.remove();
  });

  it('updates dictionary cards in place and keeps optional examples as plain text', function () {
    onTranslationPartialV2(session, { textType: 'word', originalText: 'set' });
    const card = pop.querySelector('.translate-result')!;
    const result = normalizeTranslationResultCandidate({
      textType: 'word',
      originalText: 'set',
      translatedText: '集合',
      pos: 'n.',
      otherMeanings: [{ pos: 'v.', translatedText: ['设置'] }],
      examples: ['<b>Set a value.</b>'],
    })!;
    onTranslationPartialV2(session, result);
    assert.strictEqual(pop.querySelector('.translate-result'), card);
    assert.include(card.textContent, '设置');
    assert.equal(card.querySelector('.translation-example')?.textContent, '<b>Set a value.</b>');
    assert.isNull(card.querySelector('b'));
    clearTranslationPreviewV2(session);
    assert.isNull(pop.querySelector('.translate-result'));
  });

  it('collects multiple and custom answers once and masks secrets in the result', function () {
    const answers: any[] = [];
    session.pending.userAnswerResolve = (value) => answers.push(value);
    onAgentAskUser(session, {
      questions: [
        {
          question: 'Pick',
          options: [
            { label: 'A', description: 'Alpha' },
            { label: 'B', description: 'Beta' },
          ],
          isOther: true,
          isSecret: false,
          multiple: true,
        },
        { question: 'Secret', options: null, isOther: false, isSecret: true },
      ],
    });
    const form = pop.querySelector('.agent-ask-user')!;
    const checks = form.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
    checks[0].click();
    checks[1].click();
    for (const [type, value] of [
      ['text', 'other'],
      ['password', 'sensitive'],
    ]) {
      const input = form.querySelector<HTMLInputElement>('input[type=' + type + ']')!;
      input.value = value;
      input.dispatchEvent(new pop.ownerDocument.defaultView!.Event('input', { bubbles: true }));
    }
    const submit = form.querySelector('button')!;
    submit.click();
    submit.click();
    assert.lengthOf(answers, 1);
    assert.deepEqual(answers[0][0].selectedOptions, ['A', 'B']);
    assert.equal(answers[0][0].customInput, 'other');
    assert.equal(answers[0][1].customInput, 'sensitive');
    assert.notInclude(pop.textContent, 'sensitive');
    assert.include(pop.textContent, '••••');
    assert.isNull(pop.querySelector('.agent-ask-user'));
  });

  it('dismisses an aborted question without submitting it', function () {
    const controller = new AbortController();
    session.pending.abortController = controller;
    let rejected = '';
    session.pending.userAnswerReject = (reason) => (rejected = reason.name);
    onAgentAskUser(session, { questions: [{ question: 'Pick', options: null, isSecret: false, isOther: true }] });
    controller.abort();
    assert.equal(rejected, 'AbortError');
    assert.isNull(pop.querySelector('.agent-ask-user'));
  });

  async function consume(parts: any[]) {
    return consumeAgentStream(session, {
      fullStream: (async function* () {
        yield* parts;
      })(),
      response: Promise.resolve({ messages: [] }),
      usage: Promise.resolve({}),
    });
  }

  it('shows short realtime updates without the twenty-character gate', async function () {
    await onLLMStreamUpdateV2({ session, fullText: '答', force: true });
    await onLLMStreamUpdateV2({ session, fullText: '答案', force: true });
    assert.equal(pop.querySelector('.chat-message-content')!.textContent!.trim(), '答案');
  });

  it('reuses unchanged prefix/suffix blocks and hydrated controls, including top-level citation headers', async function () {
    const content = session.pending.currentTextSegment!;
    const context = new Map();
    const prefix = '开头\n\n```js\nconst answer = 42;\n```\n\n[cite:999999]\n\n';
    await onLLMStreamUpdateV2({ session, fullText: prefix + '旧内容\n\n结尾', force: true, renderContext: context });
    const first = content.firstChild;
    const copy = content.querySelector('.chat-code-copy');
    const cite = content.querySelector('.zaibar-cite');
    const last = content.lastChild;
    assert.isNotNull(copy);
    assert.equal(cite?.getAttribute('data-bound'), '1');
    await onLLMStreamUpdateV2({ session, fullText: prefix + '新内容\n\n结尾', force: true, renderContext: context });
    assert.strictEqual(content.firstChild, first);
    assert.strictEqual(content.lastChild, last);
    assert.strictEqual(content.querySelector('.chat-code-copy'), copy);
    assert.strictEqual(content.querySelector('.zaibar-cite'), cite);
    assert.equal(content.querySelectorAll('.chat-code-copy').length, 1);
    assert.include(content.textContent!, '新内容');
    // External error/placeholder replacement invalidates the previous snapshot.
    content.innerHTML = '<p>external replacement</p>';
    updateMarkdownContent(content, await renderMarkdown('恢复正常'), attachMarkdownHandlers);
    assert.equal(content.textContent!.trim(), '恢复正常');
  });

  it('matches a full render at every character, including unfinished syntax and late link definitions', async function () {
    const content = session.pending.currentTextSegment!;
    const expected = content.ownerDocument!.createElement('div');
    const markdown =
      '开始 $E=mc^2$\n\n$$\n\\alpha+\\beta=1\n$$\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n- 项目\n  - 子项\n\n```js\nlet n = 1;\n```\n\n[后置链接][ref]\n\n[ref]: https://example.org\n\n[cite:p2]\n\n<sub>x</sub>';
    const context = new Map();
    for (let end = 1; end <= markdown.length; end++) {
      const text = markdown.slice(0, end);
      await onLLMStreamUpdateV2({ session, fullText: text, force: true, renderContext: context });
      expected.innerHTML = await renderMarkdown(text);
      attachMarkdownHandlers(expected);
      assert.equal(content.innerHTML, expected.innerHTML, `Character ${end}`);
    }
    assert.include(content.querySelector('a')!.getAttribute('href')!, 'https://example.org');
  });

  it('opens streamed web links once, including after later updates reuse the link', async function () {
    const content = session.pending.currentTextSegment!;
    const url = 'https://doi.org/10.1000/example?first=1&second=2#page';
    const markdown = `[**Paper**](${url})\n\n<http://example.org/reference>`;
    const launched: string[] = [];
    const launchURL = Zotero.launchURL;
    Zotero.launchURL = (href) => void launched.push(href);
    try {
      await onLLMStreamUpdateV2({ session, fullText: markdown, force: true });
      assert.lengthOf(content.querySelectorAll('a[href]'), 2);
      const link = content.querySelector('a')!;
      const click = new content.ownerDocument.defaultView!.MouseEvent('click', { bubbles: true, cancelable: true });
      assert.isNotNull(link.querySelector('strong'));
      link.querySelector('strong')!.dispatchEvent(click);
      assert.deepEqual(launched, [url]);
      assert.isTrue(click.defaultPrevented);

      await onLLMStreamUpdateV2({ session, fullText: `${markdown}\n\nMore text`, force: true });
      assert.strictEqual(content.querySelector('a'), link);
      attachMarkdownHandlers(content);
      link.click();
      content.querySelectorAll('a')[1].click();
      assert.deepEqual(launched, [url, url, 'http://example.org/reference']);
    } finally {
      Zotero.launchURL = launchURL;
    }
  });

  it('removes non-web destinations from anchors during hydration', function () {
    const doc = wrapper.ownerDocument;
    for (const href of ['other.html', 'file:///tmp/reference.pdf', 'chrome://zotero/content/', 'https://']) {
      // Build the anchor directly to exercise the link policy independently of innerHTML sanitization.
      const link = doc.createElementNS('http://www.w3.org/1999/xhtml', 'a');
      link.setAttribute('href', href);
      link.textContent = 'Reference';
      attachMarkdownHandlers(link);
      assert.isFalse(link.hasAttribute('href'), href);
      assert.equal(link.textContent, 'Reference');
    }
  });

  it('caches math and highlighting per response without crossing concurrent contexts', async function () {
    const originalMath = katex.renderToString;
    const originalHighlight = hljs.highlight;
    let mathCalls = 0;
    let codeCalls = 0;
    try {
      katex.renderToString = (...args) => {
        mathCalls++;
        return originalMath(...args);
      };
      hljs.highlight = ((...args: any[]) => {
        codeCalls++;
        return (originalHighlight as any)(...args);
      }) as typeof hljs.highlight;
      const a = new Map();
      const b = new Map();
      const text = '$x+1$\n\n```js\nlet x = 1;\n```';
      const html = await renderMarkdown(text, undefined, a);
      assert.equal(await renderMarkdown(text + '\n\n尾字', undefined, a), html + '<p>尾字</p>\n');
      assert.equal(mathCalls, 1);
      assert.equal(codeCalls, 1);
      assert.equal(await renderMarkdown(text, undefined, b), html);
      assert.equal(mathCalls, 2);
      assert.equal(codeCalls, 2);
      await renderMarkdown('$$\nx+1\n$$', undefined, a);
      assert.equal(mathCalls, 3, 'Display math and inline math have distinct cache keys');
    } finally {
      katex.renderToString = originalMath;
      hljs.highlight = originalHighlight;
    }
  });

  it('drops an asynchronous Markdown commit when a different pending turn replaces it', async function () {
    const content = session.pending.currentTextSegment!;
    const rendering = onLLMStreamUpdateV2({ session, fullText: '不应写入旧回答', force: true, renderContext: new Map() });
    session.pending = {};
    await rendering;
    assert.equal(content.innerHTML, '');
  });

  it('keeps ordinary API text segments around reasoning without repeating the earlier text', async function () {
    const context = new Map();
    await onLLMStreamUpdateV2({ session, fullText: '前文', segmentText: '前文', force: true, renderContext: context });
    const first = session.pending.currentTextSegment;
    onReasoningStartV2(session);
    onReasoningDeltaV2(session, '重新思考');
    onReasoningEndV2(session);
    await onLLMStreamUpdateV2({ session, fullText: '前文后文', segmentText: '后文', force: true, renderContext: context });
    const segments = [...pop.querySelectorAll('.chat-message-content')];
    assert.strictEqual(segments[0], first);
    assert.deepEqual(
      segments.map((node) => node.textContent!.trim()),
      ['前文', '后文']
    );
    assert.equal(pop.dataset.markdown, '前文后文');
  });

  it('appends batched reasoning to one text node and flushes tails on end, stop and error', async function () {
    onReasoningStartV2(session);
    const element = session.pending.reasoningTextEl!;
    const node = element.firstChild;
    for (let index = 0; index < 100; index++) onReasoningDeltaV2(session, '思');
    assert.equal(element.textContent, '', 'A burst is buffered until the scheduled update');
    await Zotero.Promise.delay(50);
    assert.equal(element.textContent, '思'.repeat(100));
    assert.strictEqual(element.firstChild, node);
    onReasoningDeltaV2(session, '尾字');
    onReasoningEndV2(session);
    assert.equal(element.textContent, '思'.repeat(100) + '尾字');
    assert.strictEqual(element.firstChild, node);

    onReasoningStartV2(session);
    const stopped = session.pending.reasoningTextEl!;
    onReasoningDeltaV2(session, '停止前的思考');
    onLLMStreamEndV2(session, undefined, true);
    assert.equal(stopped.textContent, '停止前的思考');
    const html = pop.innerHTML;
    await Zotero.Promise.delay(50);
    assert.equal(pop.innerHTML, html);

    session.pending = { messagePop: pop };
    onReasoningStartV2(session);
    const failed = session.pending.reasoningTextEl!;
    onReasoningDeltaV2(session, '错误前的思考');
    onLLMStreamErrorV2({ session, error: 'test error' });
    assert.equal(failed.textContent, '错误前的思考');
    const errorHtml = pop.innerHTML;
    await Zotero.Promise.delay(50);
    assert.equal(pop.innerHTML, errorHtml);
  });

  it('follows a streaming answer without smooth scrolling and respects user pause', async function () {
    const calls: ScrollToOptions[] = [];
    wrapper.scrollTo = ((options: ScrollToOptions) => calls.push(options)) as typeof wrapper.scrollTo;
    session.pending.shouldAutoScroll = true;
    session.pending.scrollUserOverride = true;
    await onLLMStreamUpdateV2({ session, fullText: '第一段', force: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].behavior, 'instant');
    session.pending.scrollUserPaused = true;
    await onLLMStreamUpdateV2({ session, fullText: '第一段继续', force: true });
    assert.equal(calls.length, 1);
    session.pending.scrollUserPaused = false;
    await onLLMStreamUpdateV2({ session, fullText: '第一段继续跟随', force: true });
    assert.equal(calls.length, 2);
  });

  it('updates cumulative consumption while streaming and keeps reply usage separate', function () {
    const doc = pop.ownerDocument;
    const handle = mountInputArea(wrapper, session.id);
    const input = handle.element;
    const indicator = input.querySelector<HTMLElement>('.input-context-tokens')!;
    pop.remove();
    pop = ChatBox({ doc, response: 'streaming' });
    wrapper.appendChild(pop);
    session.pending.messagePop = pop;
    try {
      const usage = {
        promptTokens: 350,
        completionTokens: 90,
        totalTokens: 440,
        cachedTokens: 280,
        cacheWriteTokens: 35,
        cumulative: { promptTokens: 450, completionTokens: 120, totalTokens: 570, cachedTokens: 300 },
        context: { promptTokens: 200, completionTokens: 50, totalTokens: 250 },
        contextWindow: 1000,
      };
      onTokenUsageUpdateV2(session, usage);
      assert.equal(indicator.dataset.summary, `${getString('token-usage-context')}: 250 / 1.0K · 25%`);
      assert.include(indicator.dataset.detail, '200');
      assert.include(indicator.dataset.detail, '50');
      onLLMStreamEndV2(session, usage);
      const badge = pop.querySelector<HTMLElement>('.chat-token-usage')!;
      const cachedShare = getString('token-usage-cached-short', { args: { percent: 80 } });
      assert.equal(badge.textContent, `↑350 (${cachedShare}) ↓90`);
      assert.include(badge.title, `${getString('token-usage-cache-read')}: 280`);
      assert.include(badge.title, `${getString('token-usage-cache-write')}: 35`);
      assert.equal(session.lastUsage!.cumulative!.totalTokens, 570);
      assert.equal(contextTokenInfo(session.lastUsage, 1000).text, indicator.dataset.summary, 'Remounted inputs restore the session usage');
    } finally {
      handle.dispose();
      addon.chatManager.sessionsMap.delete(session.id);
    }
  });

  it('keeps API context occupancy formatting and clears empty sessions', function () {
    assert.include(contextTokenInfo({ totalTokens: 500 }, 1000).text, '500 / 1.0K · 50%');
    assert.deepEqual(contextTokenInfo(undefined), { text: '', title: '' });
  });

  it('retains identical text on both sides of a tool boundary and saves the final tail', async function () {
    const outcome = await consume([
      { type: 'text-delta', text: '相同内容' },
      { type: 'tool-call', toolCallId: 'read-test', toolName: 'read', input: {} },
      { type: 'tool-result', toolCallId: 'read-test', toolName: 'read', output: { text: 'tool result' } },
      { type: 'text-delta', text: '相同内容' },
      { type: 'text-delta', text: '。' },
    ]);
    assert.isFalse(outcome.failed);
    const segments = [...pop.querySelectorAll('.chat-message-content')];
    assert.deepEqual(
      segments.map((node) => node.textContent!.trim()),
      ['相同内容', '相同内容。']
    );
    assert.equal(pop.dataset.markdown, '相同内容。');
    const activity = segments[0].closest('.chat-tool-activity')!;
    assert.isFalse(activity.hasAttribute('data-open'), 'replies fold at the end of the stream');
    assert.isNull(segments[1].closest('.chat-tool-activity'));
  });

  it('keeps progress expanded until the last tool-free reply finishes streaming', async function () {
    const call = { toolCallId: 'read-progress', toolName: 'read' };
    async function waitForText(text: string) {
      const segment = () => pop.querySelector('.chat-message > .chat-message-content')?.textContent?.trim();
      for (let i = 0; i < 100 && segment() !== text; i++) await Zotero.Promise.delay(10);
      assert.equal(segment(), text);
    }
    const outcome = await consumeAgentStream(session, {
      fullStream: (async function* () {
        yield { type: 'text-delta', text: '我先读取方法部分，核对实验条件。' };
        yield { type: 'tool-call', ...call, input: { pageNumber: 2 } };
        const header = pop.querySelector<HTMLElement>('.tool-call-header')!;
        const details = pop.querySelector('.tool-call-details')!;
        assert.include(pop.querySelector('.chat-message-content')!.textContent!, '核对实验条件');
        assert.isTrue(details.classList.contains('max-h-0'));
        header.click();
        yield { type: 'tool-result', ...call, output: { text: '实验条件' } };
        yield { type: 'finish-step', finishReason: 'tool-calls' };
        assert.isFalse(details.classList.contains('max-h-0'));
        yield { type: 'text-delta', text: '再查看样本数量。' };
        await waitForText('再查看样本数量。');
        assert.isTrue(pop.querySelector('.chat-tool-activity')!.hasAttribute('data-open'), 'progress before another tool is still visible');
        yield { type: 'tool-call', toolCallId: 'second-read', toolName: 'read', input: { pageNumber: 3 } };
        assert.isTrue(pop.querySelector('.chat-tool-activity')!.hasAttribute('data-open'));
        yield { type: 'tool-result', toolCallId: 'second-read', toolName: 'read', output: { text: '两个样本' } };
        yield { type: 'finish-step', finishReason: 'tool-calls' };
        yield { type: 'text-delta', text: '实验使用了' };
        await waitForText('实验使用了');
        yield { type: 'text-delta', text: '两个样本。' };
        await waitForText('实验使用了两个样本。');
        assert.isTrue(pop.querySelector('.chat-tool-activity')!.hasAttribute('data-open'), 'the stream has not ended');
        yield { type: 'finish-step', finishReason: 'stop' };
      })(),
      response: Promise.resolve({
        messages: [{ role: 'assistant', content: [{ type: 'text', text: '实验使用了两个样本。' }] }],
      }),
      usage: Promise.resolve({}),
    });
    assert.isFalse(outcome.failed);
    const activity = pop.querySelector('.chat-tool-activity')!;
    assert.lengthOf(pop.querySelectorAll('.chat-tool-activity'), 1);
    assert.isFalse(activity.hasAttribute('data-open'));
    assert.include(activity.textContent!, '核对实验条件');
    assert.include(activity.textContent!, '再查看样本数量');
    assert.lengthOf(activity.querySelectorAll('.tool-call-box'), 2);
    assert.equal(pop.querySelector('.chat-message > .chat-message-content')!.textContent!.trim(), '实验使用了两个样本。');
    assert.equal(pop.dataset.markdown, '实验使用了两个样本。');
    assert.equal(pop.dataset.chatPreviewText, '实验使用了两个样本。');
    assert.deepEqual(session.conversationHistory.at(-1)?.content, [{ type: 'text', text: '实验使用了两个样本。' }]);

    activity.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!.click();
    assert.isTrue(activity.hasAttribute('data-open'));
    const header = activity.querySelector<HTMLElement>('.tool-call-header')!;
    const details = activity.querySelector('.tool-call-details')!;
    assert.isFalse(details.classList.contains('max-h-0'));
    assert.isTrue(activity.querySelectorAll('.tool-call-details')[1].classList.contains('max-h-0'));
    header.click();
    assert.isTrue(details.classList.contains('max-h-0'));
    header.click();
    assert.isFalse(details.classList.contains('max-h-0'));
    assert.include(details.textContent!, '实验条件');
  });

  it('keeps text from the same step as a tool call out of the next reply', async function () {
    const call = { toolCallId: 'read-tail', toolName: 'read' };
    await consume([
      { type: 'tool-call', ...call, input: {} },
      { type: 'text-delta', text: '正在读取。' },
      { type: 'tool-result', ...call, output: { text: '数据' } },
      { type: 'finish-step', finishReason: 'tool-calls' },
      { type: 'text-delta', text: '最终结果。' },
      { type: 'finish-step', finishReason: 'stop' },
    ]);
    assert.include(pop.querySelector('.chat-tool-activity')!.textContent!, '正在读取。');
    assert.equal(pop.dataset.markdown, '最终结果。');
  });

  it('does not promote progress if the stream ends with a tool call', async function () {
    const call = { toolCallId: 'last-call', toolName: 'read' };
    await consume([
      { type: 'text-delta', text: '正在读取。' },
      { type: 'tool-call', ...call, input: {} },
      { type: 'tool-result', ...call, output: { text: '数据' } },
      { type: 'finish-step', finishReason: 'tool-calls' },
    ]);
    assert.equal(pop.dataset.markdown, '');
    assert.include(pop.querySelector('.chat-tool-activity')!.textContent!, '正在读取。');
  });

  it('keeps the reply returned after a provider-hosted search in the same step', async function () {
    const call = { toolCallId: 'search', toolName: 'web_search', providerExecuted: true };
    await consume([
      { type: 'tool-call', ...call, input: {} },
      { type: 'tool-result', ...call, output: { text: '数据' } },
      { type: 'text-delta', text: '检索结果。' },
      { type: 'finish-step', finishReason: 'stop' },
    ]);
    assert.equal(pop.dataset.markdown, '检索结果。');
  });

  it('folds at the native Codex final phase and respects a manual reopen during streaming', async function () {
    onToolCallStartV2(session, { toolCallId: 'progress', toolName: 'read', input: {} });
    const activity = pop.querySelector('.chat-tool-activity')!;
    const commentary = '正在核对结果。';
    await onLLMStreamUpdateV2({ session, fullText: commentary, isToolCommentary: true, force: true });
    assert.isTrue(activity.hasAttribute('data-open'));
    session.pending.currentTextSegment = null;
    await onLLMStreamUpdateV2({ session, fullText: commentary + '答案', segmentText: '答案', isFinalAnswer: true, force: true });
    assert.isFalse(activity.hasAttribute('data-open'));
    assert.include(activity.textContent!, commentary);
    activity.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!.click();
    await onLLMStreamUpdateV2({ session, fullText: commentary + '答案。', segmentText: '答案。', force: true });
    onLLMStreamEndV2(session);
    assert.isTrue(activity.hasAttribute('data-open'));
    assert.equal(pop.dataset.markdown, '答案。');
  });

  it('keeps manual collapse through later reasoning and calls while showing their status', async function () {
    const first = { toolCallId: 'first', toolName: 'read' };
    const second = { toolCallId: 'second', toolName: 'grep' };
    onToolCallStartV2(session, first);
    const activity = pop.querySelector<HTMLElement>('.chat-tool-activity')!;
    const toggle = activity.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!;
    const status = activity.querySelector('.chat-tool-activity-status')!;
    toggle.click();
    onToolCallEndV2(session, { ...first, output: { text: '方法' } });
    onReasoningStartV2(session);
    assert.isFalse(activity.hasAttribute('data-open'));
    assert.isNotNull(activity.querySelector('.chat-reasoning'));
    assert.equal(status.textContent, getString('thinking-card-title'));
    onReasoningEndV2(session);
    await onLLMStreamUpdateV2({ session, fullText: '接着核对样本数量。', force: true });
    assert.isNotNull(pop.querySelector('.chat-message > .chat-tool-pending-text'));
    assert.equal(status.textContent, getString('chat-tool-activity-commentary'));
    onToolCallStartV2(session, second);
    assert.isFalse(activity.hasAttribute('data-open'));
    assert.include(activity.textContent!, '接着核对样本数量。');
    assert.equal(status.textContent, `grep · ${getString('tool-call-status-running')}`);
    onToolCallEndV2(session, { ...second, output: { error: 'no matching page' } });
    assert.equal(status.textContent, `grep · ${getString('tool-call-status-error')}`);

    await onLLMStreamUpdateV2({ session, fullText: '最终回复。', isFinalAnswer: true, force: true });
    assert.isFalse(activity.hasAttribute('data-open'));
    assert.equal(status.textContent, '');
    assert.equal(pop.querySelector('.chat-message > .chat-message-content')!.textContent!.trim(), '最终回复。');
    assert.isNull(pop.querySelector('.chat-message > .chat-tool-pending-text'));
    onLLMStreamEndV2(session);

    const next = ChatBox({ doc: pop.ownerDocument, response: 'streaming' });
    wrapper.appendChild(next);
    try {
      session.pending.messagePop = next;
      onToolCallStartV2(session, { toolCallId: 'next-turn', toolName: 'read' });
      assert.isTrue(next.querySelector('.chat-tool-activity')!.hasAttribute('data-open'));
    } finally {
      disposeChatMessage(next);
      next.remove();
    }
  });

  async function mountStyledChat() {
    const doc = wrapper.ownerDocument;
    const shadow = wrapper.attachShadow({ mode: 'open' });
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'chrome://zaibar/content/scripts/ui.css';
    const loaded = new Promise<void>((resolve, reject) => {
      link.onload = () => resolve();
      link.onerror = () => reject(new Error('Chat stylesheet failed to load'));
    });
    shadow.append(link);
    await loaded;
    return shadow;
  }

  async function scrollableToolReply() {
    const doc = wrapper.ownerDocument;
    const shadow = await mountStyledChat();
    const container = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
    container.className = 'message-container flex flex-col overflow-y-auto';
    container.style.cssText = 'position:fixed;top:0;left:0;width:360px;height:240px;opacity:0;overflow:auto;overflow-anchor:none;';
    const previous = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div');
    previous.style.minHeight = '480px';
    shadow.append(container);
    container.append(previous, pop);
    for (let i = 0; i < 4; i++) {
      const call = { toolCallId: 'scroll-' + i, toolName: 'read' };
      onToolCallStartV2(session, call);
      onToolCallEndV2(session, { ...call, output: { text: '工具结果' } });
    }
    await onLLMStreamUpdateV2({ session, fullText: '正在阅读的回答', force: true });
    const answer = pop.querySelector<HTMLElement>('.chat-message > .chat-message-content')!;
    const panel = pop.querySelector<HTMLElement>('.chat-tool-activity-panel')!;
    const offset = () => answer.getBoundingClientRect().top - container.getBoundingClientRect().top;
    const settled = async () => {
      await Promise.all(panel.getAnimations().map((animation) => animation.finished));
      // ResizeObserver runs after animation frame callbacks, even without a transition.
      const win = doc.defaultView!;
      await new Promise<void>((resolve) => win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve())));
      assert.equal(panel.getBoundingClientRect().height, 0);
    };
    assert.isAbove(panel.getBoundingClientRect().height, 100);
    return { container, answer, panel, offset, settled };
  }

  it('keeps the visible answer at its reading position while tool activity auto-folds', async function () {
    const { container, answer, offset, settled } = await scrollableToolReply();
    answer.style.minHeight = '900px';
    session.pending.scrollUserPaused = true;
    container.scrollTop = offset() + 80;
    const before = offset();
    assert.closeTo(before, -80, 1, 'start in the middle of the answer');
    onLLMStreamEndV2(session);
    await settled();
    assert.closeTo(offset(), before, 1, 'folding above the viewport must not shift the answer');
  });

  it('holds the beginning of a long answer when automatic following has paused', async function () {
    const { container, answer, offset, settled } = await scrollableToolReply();
    answer.style.minHeight = '900px';
    container.scrollTop = offset() - 5;
    session.pending.shouldAutoScroll = true;
    await onLLMStreamUpdateV2({ session, fullText: '长回答的第一行', force: true });
    assert.isTrue(session.pending.scrollLengthPaused);
    const before = offset();
    onLLMStreamEndV2(session);
    await settled();
    assert.closeTo(offset(), before, 1);
  });

  it('preserves the reading position on a native final phase without waiting for stream end', async function () {
    const { container, answer, panel, offset, settled } = await scrollableToolReply();
    panel.style.transition = 'none';
    answer.style.minHeight = '900px';
    session.pending.scrollUserPaused = true;
    container.scrollTop = offset() + 30;
    const before = offset();
    await onLLMStreamUpdateV2({ session, fullText: '原生最终回答', isFinalAnswer: true, force: true });
    await settled();
    assert.closeTo(offset(), before, 1);
    assert.isTrue(session.pending.scrollUserPaused);
  });

  it('keeps the bottom pinned when a short answer finishes after tool calls', async function () {
    const { container, offset, settled } = await scrollableToolReply();
    session.pending.shouldAutoScroll = true;
    container.scrollTop = container.scrollHeight;
    assert.isAbove(container.scrollTop, 0);
    const before = offset();
    onLLMStreamEndV2(session);
    await settled();
    assert.closeTo(container.scrollTop + container.clientHeight, container.scrollHeight, 1);
    assert.closeTo(offset(), before, 1, 'revealing the action bar should not displace the answer');
  });

  it('transitions the tool activity panel between its actual content height and zero', async function () {
    const doc = wrapper.ownerDocument;
    const shadow = await mountStyledChat();
    const { root, content } = createToolActivity(doc);
    root.style.width = '320px';
    const tool = doc.createElement('div');
    tool.style.height = '64px';
    content.appendChild(tool);
    const pending = doc.createElement('div');
    pending.className = 'chat-tool-pending-text';
    shadow.append(root, pending);
    const panel = root.querySelector<HTMLElement>('.chat-tool-activity-panel')!;
    const toggle = root.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!;
    const reducedMotion = doc.defaultView!.matchMedia('(prefers-reduced-motion: reduce)').matches;
    assert.equal(panel.getBoundingClientRect().height, 64);
    assert.equal(tool.getBoundingClientRect().width, root.getBoundingClientRect().width, 'the group does not narrow its cards');

    for (const expanded of [false, true]) {
      toggle.click();
      assert.equal(toggle.getAttribute('aria-expanded'), String(expanded));
      assert.equal(panel.hasAttribute('inert'), !expanded);
      assert.equal(doc.defaultView!.getComputedStyle(pending).display, expanded ? 'block' : 'none');
      const transitions = panel.getAnimations();
      if (!reducedMotion) assert.isNotEmpty(transitions);
      await Promise.all(transitions.map((animation) => animation.finished));
      assert.equal(panel.getBoundingClientRect().height, expanded ? 64 : 0);
    }
  });

  it('keeps the error visible outside the folded tool activity when streaming fails', async function () {
    await onLLMStreamUpdateV2({ session, fullText: '读取论文正文。', force: true });
    onToolCallStartV2(session, { toolCallId: 'test-error', toolName: 'read', input: {} });
    onLLMStreamErrorV2({ session, error: 'test error' });
    const activity = pop.querySelector('.chat-tool-activity')!;
    assert.isFalse(activity.hasAttribute('data-open'));
    assert.isNotNull(activity.querySelector('.tool-call-box'));
    assert.include(activity.textContent!, '读取论文正文。');
    assert.include(pop.querySelector('.chat-message > .ai-bar-error-text')!.textContent!, 'test error');
  });

  it('preserves text order around reasoning and cancels all pending updates on stop', async function () {
    const outcome = await consume([
      { type: 'text-delta', text: '前文' },
      { type: 'reasoning-start' },
      { type: 'reasoning-delta', text: '思考' },
      { type: 'reasoning-end' },
      { type: 'text-delta', text: '后文' },
    ]);
    assert.isFalse(outcome.failed);
    assert.deepEqual(
      [...pop.querySelectorAll('.chat-message-content')].map((node) => node.textContent!.trim()),
      ['前文', '后文']
    );

    session.pending = { messagePop: pop, isAgentMode: true, abortController: new AbortController() };
    const stopped = await consumeAgentStream(session, {
      fullStream: (async function* () {
        yield { type: 'text-delta', text: '部分回答' };
        session.pending.abortController!.abort();
        yield { type: 'text-delta', text: '丢弃' };
      })(),
    });
    assert.isTrue(stopped.failed);
    assert.equal(pop.dataset.markdown, '部分回答');
    const html = pop.innerHTML;
    await Zotero.Promise.delay(50);
    assert.equal(pop.innerHTML, html, 'No timer may update the completed/stopped turn');
    assert.isEmpty(session.pending);
  });

  it('loads each cited PDF once per response and continues receiving deltas during citation lookup', async function () {
    const originalGet = Zotero.Items.get;
    const fullText = (Zotero as any).FullText ?? (Zotero as any).Fulltext;
    const originalCacheFile = fullText.getItemCacheFile;
    const originalPdfText = Zotero.PDFWorker.getFullText;
    let reads = 0;
    let yielded = 0;
    let receivedWhileReading = 0;
    let releasePdf: (() => void) | undefined;
    let pdfGate: Promise<void> | undefined;
    try {
      (Zotero.Items as any).get = (id: any) =>
        id === 999999
          ? { id, attachmentContentType: 'application/pdf', isAttachment: () => true, getField: () => '', getCreators: () => [] }
          : originalGet.call(Zotero.Items, id);
      fullText.getItemCacheFile = () => ({ exists: () => false });
      (Zotero.PDFWorker as any).getFullText = async () => {
        reads++;
        // Hold the streaming lookup until all deltas arrive. A watchdog makes
        // a blocking regression fail the assertion rather than hang the suite.
        await (pdfGate ? Promise.race([pdfGate, Zotero.Promise.delay(5000)]) : Zotero.Promise.delay(1));
        receivedWhileReading = yielded;
        return { text: 'page one\fpage two\nline three' };
      };
      const context: MarkdownRenderContext = new Map();
      const first = await renderMarkdown('[cite:999999:L1]', undefined, context);
      const second = await renderMarkdown('[cite:999999:L1] and [cite:999999:L3]', undefined, context);
      assert.include(first, 'data-page="1"');
      assert.include(second, 'data-page="2"');
      assert.equal(reads, 1);
      await renderMarkdown('[cite:999999:L1]', undefined, new Map());
      assert.equal(reads, 2, 'A new response has a fresh citation cache');

      pdfGate = new Promise<void>((resolve) => (releasePdf = resolve));
      const result = await consumeAgentStream(session, {
        fullStream: (async function* () {
          for (let i = 0; i < 30; i++) {
            yielded++;
            yield { type: 'text-delta', text: i === 0 ? '[cite:999999:L1] ' : '正文' };
            await Zotero.Promise.delay(2);
          }
          releasePdf!();
        })(),
        response: Promise.resolve({ messages: [] }),
        usage: Promise.resolve({}),
      });
      assert.isFalse(result.failed);
      assert.equal(receivedWhileReading, 30, 'Slow Markdown must not block reading subsequent text deltas');
      assert.equal(reads, 3, 'The whole streamed response must reuse one PDF lookup');
      assert.equal(pop.dataset.markdown, '[cite:999999:L1] ' + '正文'.repeat(29));
      assert.include(pop.innerHTML, 'data-page="1"');
    } finally {
      releasePdf?.();
      Zotero.Items.get = originalGet;
      fullText.getItemCacheFile = originalCacheFile;
      Zotero.PDFWorker.getFullText = originalPdfText;
    }
  });

  it('clears the thinking placeholder and restores input when stopped before any output', function () {
    assert.isOk(pop.querySelector('.zaibar-thinking-placeholder'));
    const states: boolean[] = [];
    const unregister = registerInputAreaController(wrapper, { setStreaming: (_id: string, streaming: boolean) => states.push(streaming) });
    try {
      onLLMStreamEndV2(session, undefined, true);
      assert.isNull(pop.querySelector('.zaibar-thinking-placeholder'));
      assert.include(pop.textContent, getString('thinking-card-stopped'));
      assert.deepEqual(states, [false]);
      assert.isEmpty(session.pending);
    } finally {
      unregister();
    }
  });

  it('finishes a reasoning card on Stop and handles SDK abort events without saving a turn', async function () {
    onReasoningStartV2(session);
    const card = session.pending.reasoningBox!;
    const title = card.querySelector('.tool-call-summary')!.textContent;
    session.pending.userMessage = { role: 'user', content: 'Question' };
    const outcome = await consume([{ type: 'abort' }]);
    assert.isTrue(outcome.failed);
    assert.notEqual(card.querySelector('.tool-call-summary')!.textContent, title);
    assert.isTrue(card.querySelector('.tool-call-details')!.classList.contains('max-h-0'));
    assert.isEmpty(session.conversationHistory);
    assert.isEmpty(session.pending);
  });
});
