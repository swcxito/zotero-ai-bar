import { assert } from 'chai';
import { streamCodex } from '../../../src/modules/codex/backend';
import { messagesFor, prepareTurn, resetFixture, sessionFixture, state, codexRuntime } from './backend-fixture';

describe('Codex chat backend', function () {
  const counters = (inputTokens: number, outputTokens: number, cachedInputTokens = 20) => ({
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    cachedInputTokens,
    reasoningOutputTokens: 10,
  });

  beforeEach(function () {
    resetFixture();
  });

  afterEach(function () {
    state.server.rpc.close();
  });

  it('enables selected apps only in Agent mode and checks thread callability', async function () {
    state.selectedApps = ['notion'];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.isEmpty(state.errors);
    const start = state.server.requests.find((r: any) => r.method === 'thread/start');
    assert.isTrue(start.params.config['features.apps']);
    assert.isTrue(start.params.config['apps.notion.enabled']);
    assert.isFalse(start.params.config['apps._default.enabled']);
    assert.equal(start.params.approvalPolicy, 'on-request');
    assert.include(
      state.server.requests.map((r: any) => r.method),
      'app/installed'
    );
    state.selectedApps = [];
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(state.server.requests.filter((r: any) => r.method === 'thread/start').length, 2);
    state.selectedApps = ['notion'];
    session.effectiveChatMode = 'full-text';
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.isFalse(state.server.requests.filter((r: any) => r.method === 'thread/start').at(-1).params.config['features.apps']);
  });

  it('does not start a model turn when a selected app is unavailable', async function () {
    state.selectedApps = ['notion'];
    state.server.installedApps = [{ id: 'notion', enabled: true, callable: false }];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.lengthOf(state.errors, 1);
    assert.notInclude(
      state.server.requests.map((r: any) => r.method),
      'turn/start'
    );
    assert.isUndefined(session.codex);
  });

  it('renders app successes and failures once and redacts credentials', async function () {
    state.selectedApps = ['notion'];
    state.server.appItems = [
      {
        id: 'app_1',
        type: 'mcpToolCall',
        server: 'codex_apps',
        tool: 'update_page',
        status: 'completed',
        appContext: { appName: 'Notion' },
        arguments: { page: 'notes', token: 'secret-token' },
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ status: 'Updated', meta: JSON.stringify({ refresh_token: 'fixture-private-value', count: 1 }) }),
            },
          ],
        },
      },
      { id: 'app_2', type: 'mcpToolCall', server: 'codex_apps', tool: 'update_page', status: 'failed', error: { message: 'Permission denied' } },
    ];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.isEmpty(state.errors);
    assert.lengthOf(state.calls, 2);
    assert.lengthOf(state.outputs, 2);
    assert.equal(state.calls[0].toolName, 'Notion: update_page');
    assert.notInclude(JSON.stringify(state.calls), 'secret-token');
    assert.notInclude(JSON.stringify(state.outputs), 'fixture-private-value');
    const output = JSON.parse(state.outputs[0].output.content[0].text);
    assert.deepEqual(JSON.parse(output.meta), { refresh_token: '[redacted]', count: 1 });
    assert.equal(output.status, 'Updated');
    assert.property(state.outputs[1].output, 'error');
  });

  it('answers app forms through the user UI and declines them when apps are disabled', async function () {
    state.selectedApps = ['notion'];
    state.server.elicitations = [
      {
        mode: 'form',
        message: 'Confirm update',
        requestedSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
      },
    ];
    state.userInputAnswers = [{ selectedOptions: ['false'] }];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.deepEqual(state.server.elicitationReplies[0].result, { action: 'accept', content: { approved: false } });
    state.selectedApps = [];
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(state.server.elicitationReplies[1].result.action, 'decline');
  });

  it('never accepts stale app forms from a different turn', async function () {
    state.selectedApps = ['notion'];
    state.server.elicitations = [{ turnId: 'stale_turn', mode: 'form', message: 'Update', requestedSchema: { type: 'object', properties: {} } }];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.property(state.server.elicitationReplies[0], 'error');
    assert.isUndefined(state.userInputQuestions);
  });

  it('renders final-only messages and does not duplicate streamed text', async function () {
    state.server.finalOnly = true;
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.isEmpty(state.errors);
    assert.equal(state.updates.at(-1), 'Hello');
    prepareTurn(session);
    state.server.finalOnly = false;
    await streamCodex(messagesFor(session), session);
    assert.equal(state.updates.at(-1), 'Hello');
  });

  it('reports empty completion instead of leaving an empty reply', async function () {
    state.server.reply = '';
    await streamCodex(messagesFor(sessionFixture()), sessionFixture());
    assert.include(state.errors[0], '没有返回文字');
  });

  it('coalesces separate text items around reasoning and tools while saving only the native final reply', async function () {
    const prefix = 'prefix '.repeat(100);
    state.server.prefixReply = prefix;
    state.server.reasoningSummary = 'Reasoning';
    state.server.webSearch = true;
    state.server.tools = [{ tool: 'zotero_read', args: { itemId: 1 } }];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.isEmpty(state.errors);
    assert.deepEqual(
      state.events.map((event: any) => event.type),
      ['text', 'reasoning', 'tool', 'tool', 'text']
    );
    assert.equal(state.events[0].text, prefix);
    assert.isTrue(state.events[0].isToolCommentary);
    assert.isFalse(state.events[0].isFinalAnswer);
    assert.equal(state.events.at(-1).text, 'Hello');
    assert.isTrue(state.events.at(-1).isFinalAnswer);
    assert.equal(session.conversationHistory.at(-1).content, 'Hello');
    assert.isBelow(state.updates.length, 10, 'a burst must not enqueue a render for every delta');
  });

  it('reports cumulative consumption and counts all model steps once per turn', async function () {
    const session = sessionFixture();
    const first = { total: counters(100, 30), last: counters(100, 30), modelContextWindow: 200000 };
    state.server.tokenUsageUpdates = [first, first];
    await streamCodex(messagesFor(session), session);
    assert.deepEqual(state.ends[0].usage, {
      promptTokens: 100,
      completionTokens: 30,
      totalTokens: 130,
      cachedTokens: 20,
      cumulative: { promptTokens: 100, completionTokens: 30, totalTokens: 130, cachedTokens: 20 },
      context: { promptTokens: 100, completionTokens: 30, totalTokens: 130, cachedTokens: 20 },
      contextWindow: 200000,
    });
    prepareTurn(session);
    state.server.tokenUsageUpdates = [
      { total: counters(250, 70, 70), last: counters(150, 40, 50) },
      { total: counters(450, 120, 170), last: counters(200, 50, 100) },
    ];
    await streamCodex(messagesFor(session), session);
    assert.deepEqual(state.ends[1].usage, {
      promptTokens: 350,
      completionTokens: 90,
      totalTokens: 440,
      cachedTokens: 150,
      cumulative: { promptTokens: 450, completionTokens: 120, totalTokens: 570, cachedTokens: 170 },
      context: { promptTokens: 200, completionTokens: 50, totalTokens: 250, cachedTokens: 100 },
      contextWindow: 200000,
    });
    assert.deepEqual(session.lastUsage, state.ends[1].usage);
  });

  it('establishes a resumed thread baseline and ignores unrelated or invalid usage', async function () {
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    prepareTurn(session);
    state.server.onTurn = () => {
      state.server.emit('thread/tokenUsage/updated', { threadId: 'other', turnId: 'turn_2', tokenUsage: { total: counters(9999, 9999) } });
      state.server.emit('thread/tokenUsage/updated', { threadId: 'thread_1', turnId: 'turn_1', tokenUsage: { total: counters(9999, 9999) } });
    };
    state.server.tokenUsageUpdates = [
      { total: counters(500, 100), last: counters(200, 40) },
      { total: counters(600, 120), last: counters(100, 20) },
      { total: { totalTokens: -10 } },
      { total: { totalTokens: Infinity } },
      null,
    ];
    await streamCodex(messagesFor(session), session);
    assert.deepEqual(state.ends[1].usage, {
      promptTokens: 300,
      completionTokens: 60,
      totalTokens: 360,
      cachedTokens: 20,
      cumulative: { promptTokens: 600, completionTokens: 120, totalTokens: 720, cachedTokens: 20 },
      context: { promptTokens: 100, completionTokens: 20, totalTokens: 120, cachedTokens: 20 },
    });
  });

  it('retains reported consumption on Stop and ignores late usage updates', async function () {
    const session = sessionFixture();
    const controller = session.pending.abortController;
    state.server.onTurn = () => {
      state.server.emit('thread/tokenUsage/updated', {
        threadId: 'thread_1',
        turnId: 'turn_1',
        tokenUsage: { total: counters(100, 20), last: counters(100, 20) },
      });
      assert.equal(session.lastUsage.cumulative.totalTokens, 120, 'Update before completion');
      controller.abort();
      state.server.emit('thread/tokenUsage/updated', { threadId: 'thread_1', turnId: 'turn_1', tokenUsage: { total: counters(999, 999) } });
    };
    await streamCodex(messagesFor(session), session);
    assert.isTrue(state.ends[0].aborted);
    assert.equal(state.ends[0].usage.cumulative.totalTokens, 120);
    assert.equal(session.lastUsage.cumulative.totalTokens, 120);
    assert.isEmpty(session.conversationHistory);
    state.server.onTurn = undefined;
    state.server.tokenUsageUpdates = [{ total: counters(50, 10), last: counters(50, 10) }];
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(state.ends[1].usage.totalTokens, 60);
    assert.equal(state.ends[1].usage.cumulative.totalTokens, 180, 'A new remote thread must retain consumption from the stopped turn');
  });

  it('streams and persists a binding, then resumes without replaying history', async function () {
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.isEmpty(state.errors);
    assert.isFalse(state.server.requests.find((r: any) => r.method === 'thread/start').params.config['mcp_servers.unwanted.enabled']);
    assert.equal(session.codex.turnId, 'turn_1');
    assert.lengthOf(session.conversationHistory, 2);
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.include(
      state.server.requests.map((r: any) => r.method),
      'thread/resume'
    );
    const turns = state.server.requests.filter((r: any) => r.method === 'turn/start');
    assert.lengthOf(turns[1].params.input, 1);
  });

  it('starts a new thread when the reply style changes, since a resumed thread keeps its first instructions', async function () {
    addon.data.userPrompts = [
      { id: 'storyteller', name: 'Storyteller', description: '', prompt: 'Open with a story.' },
      { id: 'engineer', name: 'Engineer', description: '', prompt: 'Start with TL;DR.' },
    ];
    const starts = () => state.server.requests.filter((r: any) => r.method === 'thread/start').length;
    const session = sessionFixture();
    session.replyStyleId = 'storyteller';
    await streamCodex(messagesFor(session), session);
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(starts(), 1, 'an unchanged style resumes the thread');
    session.replyStyleId = 'engineer';
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(starts(), 2, 'switching the style starts a new thread');
    addon.data.userPrompts[1].prompt = 'End with EOF.';
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(starts(), 3, 'editing the active style starts a new thread');
    session.replyStyleId = '';
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(starts(), 4, 'turning the style off starts a new thread');
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(starts(), 4);
    assert.isEmpty(state.errors);
  });

  it('retries by forking before the replaced turn', async function () {
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    session.conversationHistory.length = 2;
    prepareTurn(session, true);
    await streamCodex(messagesFor(session), session);
    const fork = state.server.requests.find((r: any) => r.method === 'thread/fork');
    assert.equal(fork.params.lastTurnId, 'turn_1');
    assert.notEqual(session.codex.threadId, 'thread_1');
  });

  it('rebuilds missing threads and changed accounts from text, without executing historical tools', async function () {
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    state.server.resumeFailure = true;
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(session.codex.threadId, 'thread_2');
    state.server.account.email = 'other@example.org';
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(session.codex.account, 'other@example.org');
    assert.equal(state.writes, 0);
    const turn = state.server.requests.filter((r: any) => r.method === 'turn/start').at(-1);
    assert.include(turn.params.input[0].text, 'previous-dialogue');
  });

  it('validates tool arguments and refuses unknown tools', async function () {
    state.server.tools = [
      { tool: 'zotero_read', args: { itemId: 'invalid' } },
      { tool: 'zotero_exec_command', args: { cmd: 'must not run' } },
    ];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.isFalse(state.server.replies[0].result.success);
    assert.equal(state.server.replies[1].error.code, -32601);
    assert.equal(state.writes, 0);
  });

  it('deduplicates repeated write requests, even when the runtime changes call IDs', async function () {
    state.server.tools = [
      { tool: 'zotero_add_paper', args: { doi: '10.1/example' }, id: 'one' },
      { tool: 'zotero_add_paper', args: { doi: '10.1/example' }, id: 'two' },
    ];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.equal(state.writes, 1);
    assert.lengthOf(state.server.replies, 2);
  });

  it('normal mode exposes document readers but no library writes', async function () {
    const session = sessionFixture();
    session.effectiveChatMode = 'normal';
    state.server.tools = [{ tool: 'zotero_add_paper', args: { doi: '10.1/example' } }];
    await streamCodex(messagesFor(session), session);
    const names = state.server.requests.find((r: any) => r.method === 'thread/start').params.dynamicTools.map((t: any) => t.name);
    assert.include(names, 'zotero_read');
    assert.notInclude(names, 'zotero_add_paper');
    assert.equal(state.writes, 0);
  });

  it('Agent mode exposes the registered Zotero tools through the dynamic bridge', async function () {
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    const start = state.server.requests.find((r: any) => r.method === 'thread/start');
    const names = start.params.dynamicTools.map((t: any) => t.name);
    assert.includeMembers(names, ['zotero_read', 'zotero_add_paper', 'zotero_capture_page']);
    assert.notInclude(names, 'zotero_ask_user');
    assert.include(start.params.developerInstructions, 'Codex-native request_user_input tool is not prefixed');
  });

  it('handles native request_user_input with choices and free text', async function () {
    state.server.userInputQuestions = [
      {
        id: 'scope',
        header: 'Scope',
        question: 'Which scope should be used?',
        options: [
          { label: 'Current item', description: 'Use only the open item.' },
          { label: 'Library', description: 'Search the whole library.' },
        ],
        isOther: true,
        isSecret: false,
      },
      {
        id: 'topic',
        header: 'Topic',
        question: 'What topic should be searched?',
        options: null,
        isOther: false,
        isSecret: false,
      },
    ];
    state.userInputAnswers = [
      { question: 'Which scope should be used?', selectedOptions: ['Library'] },
      { question: 'What topic should be searched?', selectedOptions: [], customInput: 'Memory consolidation' },
    ];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.deepEqual(state.userInputQuestions[0].options[1], {
      label: 'Library',
      description: 'Search the whole library.',
    });
    assert.deepEqual(state.server.userInputResponse.result, {
      answers: {
        scope: { answers: ['Library'] },
        topic: { answers: ['Memory consolidation'] },
      },
    });
  });

  it('renders reasoning summaries before hosted web search and the final reply', async function () {
    state.server.reasoningSummary = '先搜索相关信息，再整理答案。';
    state.server.webSearch = true;
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.deepInclude(state.reasoning, { type: 'delta', text: '先搜索相关信息，再整理答案。' });
    assert.equal(state.reasoning.at(-1).type, 'end');
    assert.equal(state.calls[0].toolName, 'web_search');
    assert.equal(state.updates.at(-1), 'Hello');
  });

  it('waits through transient app-server errors and exposes permanent diagnostics', async function () {
    state.server.runtimeError = { error: { codexErrorInfo: 'networkError', message: 'temporary upstream failure' }, willRetry: true };
    let session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.isEmpty(state.errors);
    assert.equal(state.updates.at(-1), 'Hello');

    state.errors.length = 0;
    state.server.runtimeError = { error: { codexErrorInfo: 'invalidRequest', message: 'host is disabled', httpStatusCode: 400 } };
    session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.include(state.errors[0], 'invalidRequest');
    assert.include(state.errors[0], 'host is disabled');
    assert.include(state.errors[0], '400');
  });

  it('returns PDF page images through dynamic tool content, never a local path', async function () {
    state.server.tools = [{ tool: 'zotero_capture_page', args: { pageNumber: 1 } }];
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.equal(state.server.replies[0].result.contentItems[1].type, 'inputImage');
    assert.match(state.server.replies[0].result.contentItems[1].imageUrl, /^data:image/);
  });

  it('translation uses a standalone structured turn without tools or web search', async function () {
    state.server.reply = JSON.stringify({ textType: 'text', translatedText: '你好' });
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session, { selectedText: 'Hello', targetLanguage: 'zh', modelKey: 'codex-subscription::model' } as any);
    assert.equal(state.translation.translatedText, '你好');
    assert.isUndefined(session.codex);
    const start = state.server.requests.find((r: any) => r.method === 'thread/start');
    assert.isTrue(start.params.ephemeral);
    assert.isEmpty(start.params.dynamicTools);
    assert.equal(start.params.config.web_search, 'disabled');
    assert.isDefined(state.server.requests.find((r: any) => r.method === 'turn/start').params.outputSchema);
  });

  it('does not fall back to an API key, unavailable model or another account', async function () {
    state.server.account = { type: 'apiKey' };
    const session = sessionFixture();
    await streamCodex(messagesFor(session), session);
    assert.include(state.errors[0], 'ChatGPT');
    assert.notInclude(
      state.server.requests.map((r: any) => r.method),
      'turn/start'
    );
  });

  it('does not bind a cancelled Codex thread while the last SDK chunks drain', async function () {
    const session = sessionFixture();
    state.onDrain = () => session.pending.abortController.abort();
    await streamCodex(messagesFor(session), session);
    assert.isUndefined(session.codex);
    assert.isEmpty(session.conversationHistory);
    assert.isTrue(state.ends[0].aborted);
  });

  for (const phase of ['drain', 'abort']) {
    const title = 'preserves the replacement request and its Codex thread during ' + phase;

    it(title, async function () {
      const session = sessionFixture();
      const old = session.pending.abortController;
      const binding = { threadId: 'new-thread' };
      let replacement: any;
      const replace = () => {
        prepareTurn(session);
        replacement = session.pending;
        session.codex = binding;
      };
      if (phase === 'drain') state.onDrain = replace;
      else
        state.server.onTurn = () => {
          replace();
          old.abort();
        };
      await streamCodex(messagesFor(session), session);
      assert.isDefined(replacement);
      assert.strictEqual(session.codex, binding);
      assert.strictEqual(session.pending, replacement);
      assert.isEmpty(session.conversationHistory);
    });
  }

  it('cancellation interrupts without persisting partial output or executing queued writes', async function () {
    const session = sessionFixture();
    state.server.onTurn = () => session.pending.abortController.abort();
    state.server.tools = [{ tool: 'zotero_add_paper', args: { doi: '10.1/example' } }];
    await streamCodex(messagesFor(session), session);
    assert.isUndefined(session.codex);
    assert.isEmpty(session.conversationHistory);
    assert.equal(state.writes, 0);
    assert.isTrue(state.ends[0].aborted);
    assert.include(
      state.server.requests.map((r: any) => r.method),
      'turn/interrupt'
    );
  });

  it('stops during reasoning without waiting for a final answer and ignores late events', async function () {
    const session = sessionFixture();
    const controller = session.pending.abortController;
    let reasoningStarted!: () => void;
    const ready = new Promise<void>((resolve) => (reasoningStarted = resolve));
    state.server.generate = async (threadId: string, turnId: string) => {
      state.server.emit('item/started', { threadId, turnId, item: { id: 'thinking', type: 'reasoning', summary: [] } });
      state.server.emit('item/reasoning/summaryTextDelta', { threadId, turnId, delta: 'Still thinking' });
      reasoningStarted();
    };
    const request = streamCodex(messagesFor(session), session);
    await ready;
    // Rendering is serialized behind text boundaries; wait for the UI event loop before Stop.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(state.reasoning.at(-1).text, 'Still thinking');
    controller.abort();
    state.server.emit('item/reasoning/summaryTextDelta', { threadId: 'thread_1', turnId: 'turn_1', delta: 'Late reasoning' });
    await request;
    assert.isTrue(state.ends[0].aborted);
    assert.isEmpty(state.errors);
    assert.isEmpty(session.pending);
    assert.isEmpty(session.conversationHistory);
    assert.isUndefined(session.codex);
    assert.notInclude(
      state.reasoning.map((part: any) => part.text),
      'Late reasoning'
    );
    assert.isEmpty(state.updates);
    assert.isDefined(state.server.requests.find((r: any) => r.method === 'turn/interrupt' && r.params.turnId === 'turn_1'));
    state.server.generate = Object.getPrototypeOf(state.server).generate;
    prepareTurn(session);
    await streamCodex(messagesFor(session), session);
    assert.equal(state.updates.at(-1), 'Hello', 'A fresh turn must work after Stop');
  });

  it('clears bindings on disconnection and does not replay turn/start', async function () {
    const session = sessionFixture();
    state.server.disconnect = true;
    await streamCodex(messagesFor(session), session);
    assert.isUndefined(session.codex);
    assert.lengthOf(state.errors, 1);
    assert.lengthOf(
      state.server.requests.filter((r: any) => r.method === 'turn/start'),
      1
    );
  });

  it('reports quota errors and chooses only runtime-supported reasoning efforts', async function () {
    const session = sessionFixture();
    session.codexThinkingEffort = 'ultra';
    state.server.status = 'failed';
    await streamCodex(messagesFor(session), session);
    assert.include(state.errors[0], '额度不足');
    assert.isUndefined(session.codex);
    assert.equal(state.server.requests.find((r: any) => r.method === 'turn/start').params.effort, codexRuntime.models[0].defaultReasoningEffort);
  });
});
