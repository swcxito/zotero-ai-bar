import { assert } from 'chai';
import { mountInputArea, registerInputAreaController } from '../../../src/ui/hosts/chat/inputArea';
import { ChatBox, createAutoScrollController, disposeChatMessage } from '../../../src/ui/hosts/chat/messages';
import { normalizeTranslationResultCandidate } from '../../../src/utils/translation';
import { Session } from '../../../src/modules/chatManager';
import {
  attachMarkdownHandlers,
  beginTurnDisplay,
  createChatViewCommands,
  onTokenUsageUpdateV2,
  requestAskUser,
  type TurnDisplayHandle,
} from '../../../src/ui/hosts/chat/chatUI';
import { toTranslationData } from '../../../src/modules/uiMessageStream';
import { chatStreamStore } from '../../../src/modules/chatStreamStore';
import { contextTokenInfo } from '../../../src/utils/tokenUsage';
import { getString } from '../../../src/utils/locale';
import { renderMarkdown, type MarkdownRenderContext } from '../../../src/utils/markdown';
import { updateMarkdownContent } from '../../../src/utils/markdownContent';
import { commitTurnHistory } from '../../../src/modules/turnHistory';
import katex from 'katex';
import hljs from 'highlight.js';

async function waitFor<T>(predicate: () => T | undefined | null | false, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error('Timed out waiting for condition');
    await Zotero.Promise.delay(8);
  }
}

describe('API text streaming in isolated Zotero', function () {
  let foldScroller: ReturnType<typeof createAutoScrollController> | undefined;
  let wrapper: HTMLElement;
  let pop: HTMLElement;
  let session: Session;
  let activeDisplay: TurnDisplayHandle | undefined;

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
  });

  function createTurn(options?: { coalesceMs?: number }): TurnDisplayHandle {
    if (activeDisplay && !activeDisplay.runner.chunks.closed) {
      activeDisplay.runner.chunks.abort();
    }
    if (pop) {
      disposeChatMessage(pop);
      pop.remove();
    }
    const doc = Zotero.getMainWindow().document;
    const commands = createChatViewCommands({ sessionId: session.id, getSession: () => session, getContainer: () => wrapper });
    commands.beforeActivityFold = (element) => foldScroller?.preserveAnswerOnFold(element);
    pop = ChatBox({ doc, response: 'streaming', commands });
    wrapper.appendChild(pop);
    session.pending = { messagePop: pop, isAgentMode: true, abortController: new AbortController() };
    const token = session.ensureRequestToken();
    activeDisplay = beginTurnDisplay(session, 'api', token, options);
    return activeDisplay;
  }

  beforeEach(function () {
    const doc = Zotero.getMainWindow().document;
    session = new Session(`stream-render-test-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, { kind: 'translation' });
    wrapper = doc.createElement('div');
    wrapper.dataset.sessionId = session.id;
    doc.documentElement.appendChild(wrapper);
    addon.data.sharedInputAreas.add(wrapper);
    createTurn({ coalesceMs: 16 });
  });

  afterEach(async function () {
    if (activeDisplay && !activeDisplay.runner.chunks.closed) {
      await activeDisplay.finish({ aborted: true });
    }
    foldScroller?.dispose();
    foldScroller = undefined;
    activeDisplay = undefined;
    chatStreamStore.deleteSession(session.id);
    addon.data.sharedInputAreas.delete(wrapper);
    if (pop) disposeChatMessage(pop);
    wrapper.remove();
  });

  function sdkFixture(parts: AsyncIterable<any>) {
    const iterator = parts[Symbol.asyncIterator]();
    let open: string | undefined;
    let seq = 0;
    return new ReadableStream<any>({
      async pull(ctrl) {
        const { value, done } = await iterator.next();
        if (open && (done || value.type !== 'text-delta')) {
          ctrl.enqueue({ type: 'text-end', id: open });
          open = undefined;
        }
        if (done) {
          ctrl.close();
          return;
        }
        if (value.type === 'text-delta' && !value.id) {
          if (!open) {
            open = 't' + ++seq;
            ctrl.enqueue({ type: 'text-start', id: open });
          }
          ctrl.enqueue({ ...value, id: open });
        } else if (value.type.startsWith('reasoning-') && !value.id) ctrl.enqueue({ ...value, id: 'r1' });
        else ctrl.enqueue(value);
      },
      async cancel() {
        await iterator.return?.();
      },
    });
  }
  async function pumpStream(parts: AsyncIterable<any> | any[], responseMessages?: any[]) {
    const display = activeDisplay!;
    const iterable = Array.isArray(parts)
      ? (async function* () {
          yield* parts;
        })()
      : parts;
    const outcome = await display.runner.pumpSdkStream({
      stream: sdkFixture(iterable),
      abortSignal: display.token.abortController?.signal,
    });
    if (outcome.aborted) {
      await display.finish({ aborted: true });
      return { failed: true, aborted: true };
    }
    if (outcome.error) {
      await display.finish({ error: String(outcome.error) });
      return { failed: true, aborted: false };
    }
    if (responseMessages?.length) {
      commitTurnHistory(session, { token: display.token, userMessage: session.pending.userMessage, responseMessages });
    }
    await display.finish({});
    return { failed: false, aborted: false };
  }

  it('updates dictionary cards in place and keeps optional examples as plain text', async function () {
    const { chunks } = activeDisplay!.runner;
    chunks.pushTranslation('tr-1', {
      data: toTranslationData({ textType: 'word', originalText: 'set' }),
      isToolTranslation: false,
      final: false,
    });
    const card = await waitFor(() => pop.querySelector('.translate-result'));
    const result = normalizeTranslationResultCandidate({
      textType: 'word',
      originalText: 'set',
      translatedText: '集合',
      pos: 'n.',
      otherMeanings: [{ pos: 'v.', translatedText: ['设置'] }],
      examples: ['<b>Set a value.</b>'],
    })!;
    chunks.pushTranslation('tr-1', {
      data: toTranslationData(result),
      isToolTranslation: false,
      final: true,
      markdown: result.translatedText,
    });
    await waitFor(() => card.textContent?.includes('设置'));
    assert.strictEqual(pop.querySelector('.translate-result'), card);
    assert.include(card.textContent, '设置');
    assert.equal(card.querySelector('.translation-example')?.textContent, '<b>Set a value.</b>');
    assert.isNull(card.querySelector('b'));
    chunks.pushTranslation('tr-1', {
      data: toTranslationData({}),
      isToolTranslation: false,
      cleared: true,
    });
    await waitFor(() => !pop.querySelector('.translate-result'));
    assert.isNull(pop.querySelector('.translate-result'));
  });

  it('collects multiple and custom answers once and masks secrets in the result', async function () {
    const askPromise = requestAskUser(
      session,
      {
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
      },
      session.pending.abortController?.signal
    );
    const form = await waitFor(() => pop.querySelector('.agent-ask-user'));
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
    const answers = await askPromise;
    await waitFor(() => !pop.querySelector('.agent-ask-user'));
    assert.deepEqual(answers[0].selectedOptions, ['A', 'B']);
    assert.equal(answers[0].customInput, 'other');
    assert.equal(answers[1].customInput, 'sensitive');
    assert.notInclude(pop.textContent, 'sensitive');
    assert.include(pop.textContent, '••••');
    assert.isNull(pop.querySelector('.agent-ask-user'));
  });

  it('commits only the drained SDK snapshot and shares it across repeated finish calls', async function () {
    session.pending.isAgentMode = false;
    session.pending.userMessage = { role: 'user', content: 'Question' };
    const display = activeDisplay!;
    const events: string[] = [];
    display.runner.chunks.pushTextDelta('a', 'One');
    display.runner.chunks.pushTextDelta('a', ' two');
    display.runner.chunks.pushTextDelta('a', ' three');
    const finish = () =>
      display.finish({
        beforeCommit(snapshot) {
          assert.isTrue(snapshot.complete);
          assert.isEmpty(session.conversationHistory);
          events.push(snapshot.answerMarkdown);
        },
      });
    const [first, second] = await Promise.all([finish(), finish()]);
    assert.strictEqual(first, second);
    assert.deepEqual(events, ['One two three']);
    assert.deepEqual(session.conversationHistory, [
      { role: 'user', content: 'Question' },
      { role: 'assistant', content: 'One two three' },
    ]);
  });

  it('skips the checkpoint and history when the request is cancelled while the final chunks drain', async function () {
    session.pending.isAgentMode = false;
    session.pending.userMessage = { role: 'user', content: 'Q' };
    const display = activeDisplay!;
    display.runner.chunks.pushTextDelta('a', 'Not committed');
    const finished = display.finish({
      beforeCommit() {
        assert.fail('cancelled checkpoint');
      },
    });
    session.pending.abortController!.abort();
    await finished;
    assert.isEmpty(session.conversationHistory);
    assert.isEmpty(session.pending);
  });

  it('cleans up a failed checkpoint exactly once without recording a successful turn', async function () {
    session.pending.isAgentMode = false;
    session.pending.userMessage = { role: 'user', content: 'Q' };
    const failure = new Error('checkpoint failed');
    const display = activeDisplay!;
    display.runner.chunks.pushTextDelta('a', 'unsaved');
    const first = display.finish({
      beforeCommit() {
        throw failure;
      },
    });
    const repeated = display.finish();
    assert.strictEqual(first, repeated);
    const result = await Promise.allSettled([first, repeated]);
    for (const entry of result) {
      assert.equal(entry.status, 'rejected');
      if (entry.status === 'rejected') assert.strictEqual(entry.reason, failure);
    }
    assert.isEmpty(session.pending);
    assert.isEmpty(session.conversationHistory);
    activeDisplay = undefined;
  });

  it('rejects an already cancelled ask before registering a pending card', async function () {
    const cancelled = new AbortController();
    cancelled.abort();
    const result = await requestAskUser(
      session,
      { questions: [{ question: 'Pick', options: null, isOther: true, isSecret: false }] },
      cancelled.signal
    ).catch((e) => e.name);
    assert.equal(result, 'AbortError');
    const snapshot = await activeDisplay!.finish({ aborted: true });
    assert.isFalse(snapshot.message.parts.some((part) => part.type === 'data-ask-user'));
  });

  it('dismisses an aborted question without submitting it', async function () {
    const controller = session.pending.abortController!;
    let rejected = '';
    const askPromise = requestAskUser(
      session,
      { questions: [{ question: 'Pick', options: null, isSecret: false, isOther: true }] },
      controller.signal
    ).catch((reason: any) => {
      rejected = reason.name;
    });
    await waitFor(() => pop.querySelector('.agent-ask-user'));
    controller.abort();
    await askPromise;
    await waitFor(() => !pop.querySelector('.agent-ask-user'));
    assert.equal(rejected, 'AbortError');
    assert.isNull(pop.querySelector('.agent-ask-user'));
  });

  it('shows short realtime updates without the twenty-character gate', async function () {
    const { chunks } = activeDisplay!.runner;
    chunks.pushTextDelta('t1', '答');
    await waitFor(() => pop.querySelector('.chat-message-content')?.textContent?.trim() === '答');
    chunks.pushTextDelta('t1', '案');
    chunks.flushBuffered();
    await waitFor(() => pop.querySelector('.chat-message-content')?.textContent?.trim() === '答案');
    assert.equal(pop.querySelector('.chat-message-content')!.textContent!.trim(), '答案');
  });

  it('reuses unchanged prefix/suffix blocks and hydrated controls, including top-level citation headers', async function () {
    const doc = wrapper.ownerDocument;
    const content = doc.createElement('div');
    wrapper.appendChild(content);
    const context: MarkdownRenderContext = new Map();
    const prefix = '开头\n\n```js\nconst answer = 42;\n```\n\n[cite:999999]\n\n';
    updateMarkdownContent(content, await renderMarkdown(prefix + '旧内容\n\n结尾', undefined, context), attachMarkdownHandlers);
    const first = content.firstChild;
    const copy = content.querySelector('.chat-code-copy');
    const cite = content.querySelector('.zaibar-cite');
    const last = content.lastChild;
    assert.isNotNull(copy);
    assert.equal(cite?.getAttribute('data-bound'), '1');
    updateMarkdownContent(content, await renderMarkdown(prefix + '新内容\n\n结尾', undefined, context), attachMarkdownHandlers);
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
    content.remove();
  });

  it('matches a full render at every character, including unfinished syntax and late link definitions', async function () {
    const doc = wrapper.ownerDocument;
    const content = doc.createElement('div');
    const expected = doc.createElement('div');
    wrapper.appendChild(content);
    const markdown =
      '开始 $E=mc^2$\n\n$$\n\\alpha+\\beta=1\n$$\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n- 项目\n  - 子项\n\n```js\nlet n = 1;\n```\n\n[后置链接][ref]\n\n[ref]: https://example.org\n\n[cite:p2]\n\n<sub>x</sub>';
    const context: MarkdownRenderContext = new Map();
    for (let end = 1; end <= markdown.length; end++) {
      const text = markdown.slice(0, end);
      updateMarkdownContent(content, await renderMarkdown(text, undefined, context), attachMarkdownHandlers);
      expected.innerHTML = await renderMarkdown(text);
      attachMarkdownHandlers(expected);
      assert.equal(content.innerHTML, expected.innerHTML, `Character ${end}`);
    }
    assert.include(content.querySelector('a')!.getAttribute('href')!, 'https://example.org');
    content.remove();
  });

  it('opens streamed web links once, including after later updates reuse the link', async function () {
    const url = 'https://doi.org/10.1000/example?first=1&second=2#page';
    const markdown = `[**Paper**](${url})\n\n<http://example.org/reference>`;
    const launched: string[] = [];
    const launchURL = Zotero.launchURL;
    Zotero.launchURL = (href) => void launched.push(href);
    try {
      const { chunks } = activeDisplay!.runner;
      chunks.pushTextDelta('link-1', markdown);
      chunks.flushBuffered();
      const content = await waitFor(() => {
        const el = pop.querySelector<HTMLElement>('.chat-message-content');
        return el && el.querySelectorAll('a[href]').length === 2 ? el : undefined;
      });
      const link = content.querySelector('a')!;
      const click = new content.ownerDocument.defaultView!.MouseEvent('click', { bubbles: true, cancelable: true });
      assert.isNotNull(link.querySelector('strong'));
      link.querySelector('strong')!.dispatchEvent(click);
      assert.deepEqual(launched, [url]);
      assert.isTrue(click.defaultPrevented);

      chunks.pushTextDelta('link-1', '\n\nMore text');
      chunks.endText('link-1');
      await waitFor(() => content.textContent?.includes('More text'));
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
      const a: MarkdownRenderContext = new Map();
      const b: MarkdownRenderContext = new Map();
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

  it('drops stale turn snapshots once a replacement request replaces session.pending', async function () {
    const staleDisplay = activeDisplay!;
    // Replace session.pending before stale chunks flush.
    session.pending = {};
    staleDisplay.runner.chunks.pushTextDelta('stale-1', '不应写入旧回答');
    await staleDisplay.finish({});
    assert.isNull(pop.querySelector('.chat-message-content'));
    assert.equal(pop.dataset.markdown ?? '', '');
  });

  it('keeps ordinary API text segments around reasoning without repeating the earlier text', async function () {
    const { chunks } = activeDisplay!.runner;
    chunks.pushTextDelta('seg-1', '前文');
    chunks.endText('seg-1');
    const first = await waitFor(() => {
      const el = pop.querySelector<HTMLElement>('.chat-message-content');
      return el?.textContent?.trim() === '前文' ? el : undefined;
    });
    chunks.pushReasoningStart('r-1');
    chunks.pushReasoningDelta('r-1', '重新思考');
    chunks.pushReasoningEnd('r-1');
    chunks.pushTextDelta('seg-2', '后文');
    chunks.endText('seg-2');
    await activeDisplay!.finish({});
    await waitFor(() => pop.querySelectorAll('.chat-message-content').length === 2 && pop.textContent?.includes('后文'));
    const segments = [...pop.querySelectorAll('.chat-message-content')];
    assert.strictEqual(segments[0], first, 'completed preceding text block must keep identical DOM node');
    assert.deepEqual(
      segments.map((node) => node.textContent!.trim()),
      ['前文', '后文']
    );
    assert.equal(pop.dataset.markdown, '前文\n\n后文');
  });

  it('appends batched reasoning to one text node and flushes tails on end, stop and error', async function () {
    const { chunks } = activeDisplay!.runner;
    chunks.pushReasoningStart('r-batch');
    chunks.pushReasoningDelta('r-batch', '思');
    const element = await waitFor(() => pop.querySelector<HTMLElement>('.chat-reasoning .tool-call-details'));
    const node = element.firstChild;
    assert.isNotNull(node);
    for (let index = 1; index < 100; index++) chunks.pushReasoningDelta('r-batch', '思');
    await waitFor(() => element.textContent === '思'.repeat(100));
    assert.strictEqual(element.firstChild, node);
    chunks.pushReasoningDelta('r-batch', '尾字');
    chunks.pushReasoningEnd('r-batch');
    await waitFor(() => element.textContent === '思'.repeat(100) + '尾字');
    assert.strictEqual(element.firstChild, node);

    const stopTurn = createTurn({ coalesceMs: 16 });
    stopTurn.runner.chunks.pushReasoningStart('r-stop');
    stopTurn.runner.chunks.pushReasoningDelta('r-stop', '停止前的思考');
    await stopTurn.finish({ aborted: true });
    const stoppedEl = await waitFor(() => pop.querySelector<HTMLElement>('.chat-reasoning .tool-call-details'));
    assert.equal(stoppedEl.textContent, '停止前的思考');
    const html = pop.innerHTML;
    await Zotero.Promise.delay(40);
    assert.equal(pop.innerHTML, html);

    const errTurn = createTurn({ coalesceMs: 16 });
    errTurn.runner.chunks.pushReasoningStart('r-err');
    errTurn.runner.chunks.pushReasoningDelta('r-err', '错误前的思考');
    await errTurn.finish({ error: 'test error' });
    const failedEl = await waitFor(() => pop.querySelector<HTMLElement>('.chat-reasoning .tool-call-details'));
    assert.equal(failedEl.textContent, '错误前的思考');
    const errorHtml = pop.innerHTML;
    await Zotero.Promise.delay(40);
    assert.equal(pop.innerHTML, errorHtml);
  });

  it('follows a streaming answer without smooth scrolling and respects user pause', function () {
    const calls: ScrollToOptions[] = [];
    wrapper.scrollTo = ((options: ScrollToOptions) => calls.push(options)) as typeof wrapper.scrollTo;
    const scroller = createAutoScrollController(wrapper);
    try {
      scroller.setUserOverride(true);
      scroller.follow(null);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].behavior, 'instant');
      scroller.setUserPaused(true);
      scroller.follow(null);
      assert.equal(calls.length, 1);
      scroller.setUserPaused(false);
      scroller.follow(null);
      assert.equal(calls.length, 2);
    } finally {
      scroller.dispose();
    }
  });

  it('updates cumulative consumption while streaming and keeps reply usage separate', async function () {
    const handle = mountInputArea(wrapper, session.id);
    const input = handle.element;
    const indicator = input.querySelector<HTMLElement>('.input-context-tokens')!;
    try {
      const usage = {
        promptTokens: 350,
        cachedTokens: 280,
        cacheWriteTokens: 35,
        completionTokens: 90,
        totalTokens: 440,
        cumulative: { promptTokens: 450, completionTokens: 120, totalTokens: 570 },
        context: { promptTokens: 200, completionTokens: 50, totalTokens: 250 },
        contextWindow: 1000,
      };
      onTokenUsageUpdateV2(session, usage);
      assert.equal(indicator.dataset.summary, `${getString('token-usage-context')}: 250 / 1.0K · 25%`);
      assert.include(indicator.dataset.detail, '200');
      assert.include(indicator.dataset.detail, '50');
      await activeDisplay!.finish({ usage });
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
    const outcome = await pumpStream([
      { type: 'text-delta', text: '相同内容' },
      { type: 'tool-call', toolCallId: 'read-test', toolName: 'read', input: {} },
      { type: 'tool-result', toolCallId: 'read-test', toolName: 'read', output: { text: 'tool result' } },
      { type: 'text-delta', text: '相同内容' },
      { type: 'text-delta', text: '。' },
    ]);
    assert.isFalse(outcome.failed);
    await waitFor(() => {
      const segs = [...pop.querySelectorAll('.chat-message-content')];
      return segs.length === 2 && segs[0].textContent?.trim() === '相同内容' && segs[1].textContent?.trim() === '相同内容。';
    });
    const segments = [...pop.querySelectorAll('.chat-message-content')];
    assert.deepEqual(
      segments.map((node) => node.textContent!.trim()),
      ['相同内容', '相同内容。']
    );
    assert.equal(pop.dataset.markdown, '相同内容。');
    const activity = segments[0].closest('.chat-tool-activity')!;
    assert.isFalse(activity.hasAttribute('data-open'), 'unmarked replies fold at the end of the stream');
    assert.isNull(segments[1].closest('.chat-tool-activity'));
  });

  it('keeps tool progress expanded until the final API step completes', async function () {
    const call = { toolCallId: 'read-progress', toolName: 'read' };
    async function waitForVisibleText(text: string) {
      await waitFor(() => pop.querySelector('.chat-message > .chat-message-content')?.textContent?.trim() === text);
    }
    const outcome = await pumpStream(
      (async function* () {
        yield { type: 'text-delta', text: '我先读取方法部分，核对实验条件。' };
        yield { type: 'tool-call', ...call, input: { pageNumber: 2 } };
        const header = await waitFor(() => pop.querySelector<HTMLElement>('.tool-call-header'));
        const details = pop.querySelector('.tool-call-details')!;
        await waitFor(() => pop.querySelector('.chat-message-content')?.textContent?.includes('核对实验条件'));
        assert.isTrue(details.classList.contains('max-h-0'), 'tool 1 starts collapsed');
        header.click();
        yield { type: 'tool-result', ...call, output: { text: '实验条件' } };
        await waitFor(() => details.textContent?.includes('实验条件'));
        assert.isFalse(details.classList.contains('max-h-0'), 'tool 1 stays expanded after manual open');
        yield { type: 'text-delta', text: '再查看样本数量。' };
        await waitForVisibleText('再查看样本数量。');
        assert.isTrue(pop.querySelector('.chat-tool-activity')!.hasAttribute('data-open'), 'progress before another tool is still visible');
        yield { type: 'tool-call', toolCallId: 'second-read', toolName: 'read', input: { pageNumber: 3 } };
        await waitFor(() => pop.querySelectorAll('.tool-call-box').length === 2);
        assert.isTrue(pop.querySelector('.chat-tool-activity')!.hasAttribute('data-open'), 'activity stays open for second tool');
        yield { type: 'tool-result', toolCallId: 'second-read', toolName: 'read', output: { text: '两个样本' } };
        yield { type: 'finish-step', finishReason: 'tool-calls' };
        yield { type: 'start-step' };
        yield { type: 'text-delta', text: '实验使用了两个样本。' };
        await waitForVisibleText('实验使用了两个样本。');
        assert.isTrue(pop.querySelector('.chat-tool-activity')!.hasAttribute('data-open'), 'the stream has not ended');
        yield { type: 'finish-step', finishReason: 'stop' };
      })(),
      [{ role: 'assistant', content: [{ type: 'text', text: '实验使用了两个样本。' }] }]
    );
    assert.isFalse(outcome.failed);
    const activity = pop.querySelector('.chat-tool-activity')!;
    assert.lengthOf(pop.querySelectorAll('.chat-tool-activity'), 1);
    assert.isFalse(activity.hasAttribute('data-open'), 'activity remains folded at end');
    assert.include(activity.textContent!, '核对实验条件');
    assert.include(activity.textContent!, '再查看样本数量');
    assert.lengthOf(activity.querySelectorAll('.tool-call-box'), 2);
    assert.equal(pop.querySelector('.chat-message > .chat-message-content')!.textContent!.trim(), '实验使用了两个样本。');
    assert.equal(pop.dataset.markdown, '实验使用了两个样本。');
    assert.equal(pop.dataset.chatPreviewText, '实验使用了两个样本。');
    assert.include(JSON.stringify(session.conversationHistory), '实验使用了两个样本。');

    activity.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!.click();
    assert.isTrue(activity.hasAttribute('data-open'), 'manual reopen after finish');
    const header = activity.querySelector<HTMLElement>('.tool-call-header')!;
    const details = activity.querySelector('.tool-call-details')!;
    assert.isFalse(details.classList.contains('max-h-0'), 'tool 1 preserved manual open');
    assert.isTrue(activity.querySelectorAll('.tool-call-details')[1].classList.contains('max-h-0'), 'tool 2 starts collapsed');
    header.click();
    assert.isTrue(details.classList.contains('max-h-0'), 'tool 1 collapses on click');
    header.click();
    assert.isFalse(details.classList.contains('max-h-0'), 'tool 1 expands on click');
    assert.include(details.textContent!, '实验条件');
  });

  it('keeps text from the same step as a tool call out of the next reply', async function () {
    const call = { toolCallId: 'read-tail', toolName: 'read' };
    await pumpStream([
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
    await pumpStream([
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
    await pumpStream([
      { type: 'tool-call', ...call, input: {} },
      { type: 'tool-result', ...call, output: { text: '数据' } },
      { type: 'text-delta', text: '检索结果。' },
      { type: 'finish-step', finishReason: 'stop' },
    ]);
    assert.equal(pop.dataset.markdown, '检索结果。');
  });

  it('keeps explicitly labeled commentary visible until the answer and respects a manual reopen during streaming', async function () {
    const { chunks } = activeDisplay!.runner;
    chunks.push({ type: 'tool-input-available', toolCallId: 'progress', toolName: 'read', input: {}, dynamic: true });
    const activity = await waitFor(() => pop.querySelector('.chat-tool-activity'));
    const commentary = '正在核对结果。';
    chunks.pushTextDelta('comm-1', commentary, 'commentary');
    chunks.endText('comm-1');
    await waitFor(() => activity.textContent?.includes(commentary));
    assert.isTrue(activity.hasAttribute('data-open'));

    chunks.pushTextDelta('final-1', '答案', 'final_answer');
    chunks.flushBuffered();
    await waitFor(() => !activity.hasAttribute('data-open'));
    assert.include(activity.textContent!, commentary);
    activity.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!.click();
    assert.isTrue(activity.hasAttribute('data-open'));
    chunks.pushTextDelta('final-1', '。', 'final_answer');
    chunks.endText('final-1');
    await activeDisplay!.finish({});
    assert.isTrue(activity.hasAttribute('data-open'));
    assert.equal(pop.dataset.markdown, '答案。');
  });

  it('keeps manual collapse through later reasoning and calls while showing their status', async function () {
    const { chunks } = activeDisplay!.runner;
    chunks.push({ type: 'tool-input-available', toolCallId: 'first', toolName: 'read', input: {}, dynamic: true });
    const activity = await waitFor(() => pop.querySelector<HTMLElement>('.chat-tool-activity'));
    const toggle = activity.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!;
    const status = activity.querySelector('.chat-tool-activity-status')!;
    toggle.click();
    chunks.push({ type: 'tool-output-available', toolCallId: 'first', output: { text: '方法' }, dynamic: true });
    chunks.pushReasoningStart('r-mid');
    await waitFor(() => activity.querySelector('.chat-reasoning') && status.textContent === getString('thinking-card-title'));
    assert.isFalse(activity.hasAttribute('data-open'));
    chunks.pushReasoningEnd('r-mid');
    chunks.pushTextDelta('pending-1', '接着核对样本数量。');
    chunks.endText('pending-1');
    await waitFor(
      () => pop.querySelector('.chat-message > .chat-tool-pending-text') && status.textContent === getString('chat-tool-activity-commentary')
    );
    chunks.push({ type: 'tool-input-available', toolCallId: 'second', toolName: 'grep', input: {}, dynamic: true });
    await waitFor(
      () => activity.textContent?.includes('接着核对样本数量。') && status.textContent === `grep · ${getString('tool-call-status-running')}`
    );
    assert.isFalse(activity.hasAttribute('data-open'));
    chunks.push({ type: 'tool-output-available', toolCallId: 'second', output: { error: 'no matching page' }, dynamic: true });
    await waitFor(() => status.textContent === `grep · ${getString('tool-call-status-error')}`);

    chunks.pushTextDelta('ans-1', '最终回复。', 'final_answer');
    chunks.endText('ans-1');
    await waitFor(
      () =>
        status.textContent === '' &&
        pop.querySelector('.chat-message > .chat-message-content')?.textContent?.trim() === '最终回复。' &&
        !pop.querySelector('.chat-message > .chat-tool-pending-text')
    );
    assert.isFalse(activity.hasAttribute('data-open'));
    await activeDisplay!.finish({});

    const nextTurn = createTurn({ coalesceMs: 16 });
    nextTurn.runner.chunks.push({ type: 'tool-input-available', toolCallId: 'next-turn', toolName: 'read', input: {}, dynamic: true });
    const nextActivity = await waitFor(() => pop.querySelector('.chat-tool-activity'));
    assert.isTrue(nextActivity.hasAttribute('data-open'));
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
      activeDisplay!.runner.chunks.push({ type: 'tool-input-available', ...call, input: {}, dynamic: true });
      activeDisplay!.runner.chunks.push({ type: 'tool-output-available', toolCallId: call.toolCallId, output: { text: '工具结果' }, dynamic: true });
    }
    foldScroller = createAutoScrollController(container);
    activeDisplay!.runner.chunks.pushTextDelta('scroll-answer', '正在阅读的回答');
    await waitFor(() => pop.querySelector('.chat-message > .chat-message-content')?.textContent?.includes('正在阅读'));
    await Zotero.Promise.delay(240);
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
    foldScroller!.setUserPaused(true);
    container.scrollTop = offset() + 80;
    const before = offset();
    assert.closeTo(before, -80, 1, 'start in the middle of the answer');
    await activeDisplay!.finish();
    await settled();
    assert.closeTo(offset(), before, 1, 'folding above the viewport must not shift the answer');
  });

  it('holds the beginning of a long answer when automatic following has paused', async function () {
    const { container, answer, offset, settled } = await scrollableToolReply();
    answer.style.minHeight = '900px';
    container.scrollTop = offset() - 5;

    foldScroller!.follow(answer);
    assert.isTrue(foldScroller!.getState().lengthPaused);
    const before = offset();
    await activeDisplay!.finish();
    await settled();
    assert.closeTo(offset(), before, 1);
  });

  it('preserves the reading position on a native final phase without waiting for stream end', async function () {
    const { container, answer, panel, offset, settled } = await scrollableToolReply();
    panel.style.transition = 'none';
    answer.style.minHeight = '900px';
    foldScroller!.setUserPaused(true);
    container.scrollTop = offset() + 30;
    const before = offset();
    activeDisplay!.runner.chunks.endText('scroll-answer', 'final_answer');
    await waitFor(() => !panel.parentElement?.hasAttribute('data-open'));
    await settled();
    assert.closeTo(offset(), before, 1);
    assert.isTrue(foldScroller!.getState().userPaused);
  });

  it('keeps the bottom pinned when a short answer finishes after tool calls', async function () {
    const { container, offset, settled } = await scrollableToolReply();

    container.scrollTop = container.scrollHeight;
    assert.isAbove(container.scrollTop, 0);
    const before = offset();
    await activeDisplay!.finish();
    await settled();
    assert.closeTo(container.scrollTop + container.clientHeight, container.scrollHeight, 1);
    assert.closeTo(offset(), before, 1, 'revealing the action bar should not displace the answer');
  });

  it('transitions the tool activity panel between its actual content height and zero', async function () {
    const doc = wrapper.ownerDocument;
    const host = doc.createElement('div');
    wrapper.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'chrome://zaibar/content/scripts/ui.css';
    const loaded = new Promise<void>((resolve, reject) => {
      link.onload = () => resolve();
      link.onerror = () => reject(new Error('Chat stylesheet failed to load'));
    });
    const mountPoint = doc.createElement('div');
    mountPoint.style.width = '320px';
    shadow.append(link, mountPoint);
    await loaded;

    const box = ChatBox({
      doc,
      response: 'streaming',
      snapshot: {
        revision: 1,
        message: {
          id: 'anim-1',
          role: 'assistant',
          parts: [
            { type: 'dynamic-tool', toolCallId: 'anim-tc', toolName: 'read', state: 'input-available', input: {} } as any,
            { type: 'text', text: 'Pending progress', state: 'done' },
          ],
          metadata: { sessionId: session.id, requestId: 1, messageId: 'anim-1', backend: 'api' },
        },
        answerMarkdown: '',
        started: true,
        complete: false,
        aborted: false,
      },
    });
    mountPoint.appendChild(box);
    try {
      const root = box.querySelector<HTMLElement>('.chat-tool-activity')!;
      const panel = root.querySelector<HTMLElement>('.chat-tool-activity-panel')!;
      const toggle = root.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!;
      const toolCard = root.querySelector<HTMLElement>('.tool-call-box')!;
      const pending = box.querySelector<HTMLElement>('.chat-tool-pending-text')!;
      const initialHeight = panel.getBoundingClientRect().height;
      const reducedMotion = doc.defaultView!.matchMedia('(prefers-reduced-motion: reduce)').matches;
      assert.isAbove(initialHeight, 20);
      assert.closeTo(toolCard.getBoundingClientRect().width, root.getBoundingClientRect().width, 1, 'the group does not narrow its cards');

      for (const expanded of [false, true]) {
        toggle.click();
        assert.equal(toggle.getAttribute('aria-expanded'), String(expanded));
        assert.equal(panel.hasAttribute('inert'), !expanded);
        assert.equal(doc.defaultView!.getComputedStyle(pending).display, expanded ? 'block' : 'none');
        const transitions = panel.getAnimations();
        if (!reducedMotion) assert.isNotEmpty(transitions);
        await Promise.all(transitions.map((animation) => animation.finished));
        assert.closeTo(panel.getBoundingClientRect().height, expanded ? initialHeight : 0, 1);
      }
    } finally {
      disposeChatMessage(box);
      host.remove();
    }
  });

  it('keeps the error visible outside the folded tool activity when streaming fails', async function () {
    const { chunks } = activeDisplay!.runner;
    chunks.pushTextDelta('pre-err', '读取论文正文。');
    chunks.endText('pre-err');
    chunks.push({ type: 'tool-input-available', toolCallId: 'test-error', toolName: 'read', input: {}, dynamic: true });
    await activeDisplay!.finish({ error: 'test error' });
    const activity = await waitFor(() => pop.querySelector('.chat-tool-activity'));
    assert.isFalse(activity.hasAttribute('data-open'));
    assert.isNotNull(activity.querySelector('.tool-call-box'));
    assert.include(activity.textContent!, '读取论文正文。');
    assert.include(pop.querySelector('.chat-message > .ai-bar-error-text')!.textContent!, 'test error');
  });

  it('preserves text order around reasoning and cancels all pending updates on stop', async function () {
    const outcome = await pumpStream([
      { type: 'text-delta', text: '前文' },
      { type: 'reasoning-start' },
      { type: 'reasoning-delta', text: '思考' },
      { type: 'reasoning-end' },
      { type: 'text-delta', text: '后文' },
    ]);
    assert.isFalse(outcome.failed);
    await waitFor(() => pop.querySelectorAll('.chat-message-content').length === 2 && pop.textContent?.includes('后文'));
    assert.deepEqual(
      [...pop.querySelectorAll('.chat-message-content')].map((node) => node.textContent!.trim()),
      ['前文', '后文']
    );

    const stopTurn = createTurn({ coalesceMs: 16 });
    const stopped = await pumpStream(
      (async function* () {
        yield { type: 'text-delta', text: '部分回答' };
        await waitFor(() => pop.dataset.markdown === '部分回答');
        stopTurn.token.abortController!.abort();
        yield { type: 'text-delta', text: '丢弃' };
      })()
    );
    assert.isTrue(stopped.failed);
    assert.equal(pop.dataset.markdown, '部分回答');
    const html = pop.innerHTML;
    await Zotero.Promise.delay(40);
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
      const result = await pumpStream(
        (async function* () {
          for (let i = 0; i < 30; i++) {
            yielded++;
            yield { type: 'text-delta', text: i === 0 ? '[cite:999999:L1] ' : '正文' };
            await Zotero.Promise.delay(2);
          }
          releasePdf!();
        })()
      );
      assert.isFalse(result.failed);
      await waitFor(() => pop.innerHTML.includes('data-page="1"') && pop.textContent?.includes('正文'.repeat(29)));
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

  it('clears the thinking placeholder and restores input when stopped before any output', async function () {
    assert.isOk(pop.querySelector('.zaibar-thinking-placeholder'));
    const states: boolean[] = [];
    const unregister = registerInputAreaController(wrapper, { setStreaming: (_id: string, streaming: boolean) => states.push(streaming) });
    try {
      await activeDisplay!.finish({ aborted: true });
      await waitFor(() => !pop.querySelector('.zaibar-thinking-placeholder'));
      assert.isNull(pop.querySelector('.zaibar-thinking-placeholder'));
      assert.include(pop.textContent, getString('thinking-card-stopped'));
      assert.deepEqual(states, [false]);
      assert.isEmpty(session.pending);
    } finally {
      unregister();
    }
  });

  it('finishes a reasoning card on Stop and handles SDK abort events without saving a turn', async function () {
    activeDisplay!.runner.chunks.pushReasoningStart('r-abort');
    const card = await waitFor(() => pop.querySelector<HTMLElement>('.chat-reasoning'));
    const title = card.querySelector('.tool-call-summary')!.textContent;
    session.pending.userMessage = { role: 'user', content: 'Question' };
    const outcome = await pumpStream([{ type: 'abort' }]);
    assert.isTrue(outcome.failed);
    await waitFor(() => card.querySelector('.tool-call-summary')?.textContent !== title);
    assert.notEqual(card.querySelector('.tool-call-summary')!.textContent, title);
    assert.isTrue(card.querySelector('.tool-call-details')!.classList.contains('max-h-0'));
    assert.isEmpty(session.conversationHistory);
    assert.isEmpty(session.pending);
  });

  it('chunks large full-text read cards on expand and lazily mounts get_figure images with async decoding', async function () {
    const hugeText = Array.from({ length: 1600 }, (_, i) => `[Line ${i + 1}] ` + 'abcdefghij'.repeat(12)).join('\n');
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const outcome = await pumpStream([
      { type: 'tool-call', toolCallId: 'big-read', toolName: 'read', input: { fullText: true } },
      { type: 'tool-result', toolCallId: 'big-read', toolName: 'read', output: { text: hugeText, totalCharacters: hugeText.length } },
      { type: 'tool-call', toolCallId: 'big-fig', toolName: 'get_figure', input: { figureNumber: '1' } },
      {
        type: 'tool-result',
        toolCallId: 'big-fig',
        toolName: 'get_figure',
        output: {
          figureNumber: '1',
          pageNumbers: [3],
          attachmentId: 1,
          caption: 'Figure 1. Test diagram.',
          images: [{ pageNumber: 3, width: 1248, height: 624, dataUrl: tinyPng }],
        },
      },
      { type: 'finish-step', finishReason: 'tool-calls' },
      { type: 'start-step' },
      { type: 'text-delta', text: '分析完成。' },
      { type: 'finish-step', finishReason: 'stop' },
    ]);
    assert.isFalse(outcome.failed);

    const activity = pop.querySelector('.chat-tool-activity')!;
    activity.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!.click();
    const cards = [...activity.querySelectorAll<HTMLElement>('.tool-call-box')];
    assert.lengthOf(cards, 2);
    const [readCard, figCard] = cards;

    // Collapsed get_figure card must not keep <img> mounted in the DOM.
    assert.isTrue(figCard.querySelector('.tool-call-details')!.classList.contains('max-h-0'));
    assert.isNull(figCard.querySelector('img'), 'collapsed figure card should not mount img');

    // Expanding get_figure lazily mounts async-decoded image with intrinsic dimensions; collapsing unmounts it.
    const figHeader = figCard.querySelector<HTMLButtonElement>('.tool-call-header')!;
    figHeader.click();
    const img = figCard.querySelector<HTMLImageElement>('img')!;
    assert.exists(img);
    assert.equal(img.getAttribute('decoding'), 'async');
    assert.equal(img.getAttribute('width'), '1248');
    assert.equal(img.getAttribute('height'), '624');
    figHeader.click();
    assert.isNull(figCard.querySelector('img'), 'collapsing figure card unmounts img');

    // Expanding a 200k-char full-text card renders only the bounded initial chunk, not the entire string.
    const readHeader = readCard.querySelector<HTMLButtonElement>('.tool-call-header')!;
    readHeader.click();
    const details = readCard.querySelector<HTMLElement>('.tool-call-details')!;
    const textEl = details.querySelector<HTMLElement>('.whitespace-pre-wrap')!;
    const initialLen = textEl.textContent!.length;
    assert.isAtMost(initialLen, 8_000);
    assert.isAbove(initialLen, 7_000);
    assert.exists(details.querySelector('.tool-call-truncation-bar'));

    // Clicking "Load more" appends the next chunk smoothly.
    details.querySelector<HTMLButtonElement>('.tool-call-load-more')!.click();
    const expandedLen = textEl.textContent!.length;
    assert.isAbove(expandedLen, initialLen + 20_000);
    assert.isAtMost(expandedLen, 32_000);

    // Collapsing and reopening resets back to the fast initial chunk.
    readHeader.click();
    readHeader.click();
    assert.equal(readCard.querySelector<HTMLElement>('.whitespace-pre-wrap')!.textContent!.length, initialLen);

    // Styled DOM (with app.css + ui.css) smoothly animates grid-template-rows on expand & collapse and cleans up heavy img after closing.
    const shadow = await mountStyledChat();
    const appLink = wrapper.ownerDocument.createElement('link');
    appLink.rel = 'stylesheet';
    appLink.href = 'chrome://zaibar/content/app.css';
    await new Promise<void>((resolve, reject) => {
      appLink.onload = () => resolve();
      appLink.onerror = () => reject(new Error('app.css failed to load'));
      shadow.appendChild(appLink);
    });
    const mount = wrapper.ownerDocument.createElement('div');
    mount.style.width = '340px';
    shadow.appendChild(mount);
    mount.appendChild(pop);
    const reducedMotion = wrapper.ownerDocument.defaultView!.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const figDetails = figCard.querySelector<HTMLElement>('.tool-call-details')!;
    // Ensure initial collapsed layout is established before toggling so Gecko triggers the CSS transition.
    void figDetails.getBoundingClientRect();
    figHeader.click();
    assert.exists(figCard.querySelector('img'));
    const openAnims = figDetails.getAnimations();
    if (!reducedMotion) assert.isNotEmpty(openAnims, 'expanding tool card should animate smoothly');
    await Promise.all(openAnims.map((a) => a.finished));
    assert.isAbove(figDetails.getBoundingClientRect().height, 40);

    figHeader.click();
    const closeAnims = figDetails.getAnimations();
    if (!reducedMotion) {
      assert.isNotEmpty(closeAnims, 'collapsing tool card should animate smoothly');
      assert.exists(figCard.querySelector('img'), 'img stays visible while sliding shut');
    }
    await Promise.all(closeAnims.map((a) => a.finished));
    await waitFor(() => !figCard.querySelector('img'));
    assert.closeTo(figDetails.getBoundingClientRect().height, 0, 1);
    assert.isNull(figCard.querySelector('img'), 'img unmounts once collapse animation ends');
  });
});
