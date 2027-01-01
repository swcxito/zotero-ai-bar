// SPDX-License-Identifier: AGPL-3.0-only
import { assert } from 'chai';
import { simulateReadableStream, streamText, type ModelMessage } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { capturePageOutputToModelOutput } from '../../../src/modules/agentTools';
import { buildUserContent } from '../../../src/modules/chatReferences';
import { ChatManager } from '../../../src/modules/chatManager';
import { chatStreamStore } from '../../../src/modules/chatStreamStore';
import { classifyLLMError, compactRequestMessages, consumeTranslationStream, createProvider } from '../../../src/modules/llm';
import { createUnifiedStreamRunner, sharedAskUserRegistry, sharedDisplayPayloadStore } from '../../../src/modules/uiMessageStream';
import { beginTurnDisplay } from '../../../src/ui/hosts/chat/chatUI';
import { createHeadlessSession, installSdkTestEnvironment, v4Usage } from './aiSdk7Fixtures';

describe('SDK 7 migration boundaries', function () {
  const scope = globalThis as any;
  let restoreEnvironment: () => void;

  beforeEach(function () {
    restoreEnvironment = installSdkTestEnvironment();
  });

  afterEach(function () {
    restoreEnvironment();
  });

  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const selection = { providerId: 'openai', modelId: 'gpt-5' };

  it('keeps page captures out of the next conversation while preserving explicit attachments', async function () {
    const original = scope.addon.data;
    const requests: ModelMessage[][] = [];
    const manager = new ChatManager('tab', async (messages) => {
      requests.push(await messages);
    });
    (manager as any).showChatHost = async () => {};
    (manager as any).buildSystemContent = async () => 'system';
    (manager as any).getSessionMessageContainer = () => null;
    const id = 'capture-session';
    try {
      scope.addon.data = {
        ...original,
        inputImages: new Map(),
        selection: {},
        commonProviders: { openai: { models: { 'gpt-5': { id: 'gpt-5', modalities: { input: ['text', 'image'] } } } } },
      };
      const session = manager.getOrCreateSession({ sessionId: id, kind: 'global-agent' });
      const request = { sessionKind: 'global-agent' as const, sessionId: id, globalReaderContext: null, userPrompt: 'unrelated' };
      for (const attachments of [[], [{ src: image, caption: 'explicit' }]]) {
        session.pending = { abortController: new AbortController(), userMessage: { role: 'user', content: 'capture' } };
        const display = beginTurnDisplay(session, 'api');
        display.runner.chunks.push({
          type: 'tool-input-available',
          toolName: 'capture_page',
          toolCallId: 'c',
          input: { pageNumber: 2 },
          dynamic: true,
        });
        display.runner.chunks.push({ type: 'tool-output-available', toolCallId: 'c', output: { pageNumber: 2, dataUrl: image }, dynamic: true });
        display.runner.chunks.pushTextDelta('t', 'done');
        await display.finish();
        assert.isTrue(manager.startNewConversation(session));
        await manager.sendChatRequest({ ...request, images: attachments });
      }
      assert.equal(requests[0].at(-1)!.content, 'unrelated');
      const parts = requests[1].at(-1)!.content as any[];
      assert.lengthOf(
        parts.filter((part) => part.type === 'file'),
        1
      );
      assert.include(parts[0].text, 'explicit');
      assert.include(parts[1], { type: 'file', data: image });
      assert.deepEqual(parts[2], { type: 'text', text: 'unrelated' });
    } finally {
      scope.addon.data = original;
      chatStreamStore.deleteSession(id);
      sharedDisplayPayloadStore.deleteByPrefix(id + ':');
    }
  });

  it('releases evicted reader transcripts, pending questions and payloads without disturbing other sessions', async function () {
    const manager = new ChatManager('tab');
    const open = (i: number) => manager.getOrCreateSession({ sessionId: 'translation:evict' + i, kind: 'translation', sourceTabId: 'evict' + i });
    const busy = open(0);
    const controller = new AbortController();
    busy.pending = { abortController: controller };
    const first = open(1);
    const ask = sharedAskUserRegistry.register({ sessionId: first.id, turnRequestId: 1, questions: [] });
    const answer = ask.promise.catch((e) => e);
    const key = sharedDisplayPayloadStore.put(first.id + ':1:test', image);
    chatStreamStore.appendUserEntry(first.id, { text: 'old' });
    chatStreamStore.appendUserEntry(busy.id, { text: 'keep' });
    try {
      for (let i = 2; i <= 12; i++) open(i);
      assert.isFalse(manager.sessionsMap.has(first.id));
      assert.isEmpty(chatStreamStore.getState(first.id).entries);
      assert.strictEqual(manager.sessionsMap.get(busy.id), busy);
      assert.lengthOf(chatStreamStore.getState(busy.id).entries, 1);
      assert.isUndefined(sharedDisplayPayloadStore.get(key));
      assert.isFalse(controller.signal.aborted);
      assert.isFalse(sharedAskUserRegistry.has(ask.requestId));
      assert.equal((await answer).name, 'AbortError');
    } finally {
      ask.cancel();
      sharedDisplayPayloadStore.deleteByPrefix(first.id + ':');
      for (let i = 0; i <= 12; i++) chatStreamStore.deleteSession('translation:evict' + i);
    }
  });

  for (const scenario of ['error', 'length', 'other', 'recover'] as const) {
    const title =
      scenario === 'recover'
        ? 'uses only the successful summary when retrying a truncated checkpoint'
        : 'rejects partial checkpoints ending in ' + scenario + ' and preserves the prior boundary';

    it(title, async function () {
      const session = createHeadlessSession('partial-summary');
      session.pending = { abortController: new AbortController() };
      const history: ModelMessage[] = Array.from({ length: 5 }, (_, i) => [
        { role: 'user' as const, content: 'Q' + i },
        { role: 'assistant' as const, content: 'A' + i },
      ]).flat();
      const recent = buildUserContent({ references: [{ text: 'Recent', comment: 'Keep with quote', context: { before: 'Left' } }], prompt: 'Why?' });
      history[history.length - 2] = { role: 'user', content: recent };
      session.conversationHistory = history;
      const previous = { summary: 'old', createdAt: 1, recentTail: [] };
      session.contextCheckpoint = previous;
      let attempts = 0;
      const model = new MockLanguageModelV4({
        doStream: async () => {
          attempts++;
          const reason = scenario === 'recover' ? (attempts === 1 ? 'length' : 'stop') : scenario;
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: 'a' },
                { type: 'text-delta', id: 'a', delta: reason === 'stop' ? 'complete' : 'partial' },
                { type: 'text-end', id: 'a' },
                ...(reason === 'error' ? [{ type: 'error' as const, error: new Error('incomplete summary') }] : []),
                { type: 'finish', finishReason: { unified: reason, raw: reason }, usage: v4Usage(100, 1) },
              ],
            }),
          };
        },
      });
      const result = await compactRequestMessages({
        session,
        model,
        force: true,
        contextLimit: 64000,
        messages: [...history, { role: 'user', content: 'next' }],
      }).catch((e) => e);
      if (scenario === 'recover') {
        assert.equal(result.preparedCheckpoint.checkpoint.summary, 'complete');
        assert.deepEqual(result.preparedCheckpoint.checkpoint.recentTail.at(-2).content, recent);
        assert.deepEqual(result.messages.at(-3).content, recent);
      } else assert.instanceOf(result, Error);
      assert.equal(attempts, 2);
      assert.strictEqual(session.contextCheckpoint, previous);
      assert.strictEqual(session.conversationHistory, history);
    });
  }

  it('does not serialize unsupported image data as a tool text response', function () {
    const output = capturePageOutputToModelOutput({ pageNumber: 1, dataUrl: 'data:image/unknown;base64,iVBORw0KGgo=' });
    assert.notInclude(JSON.stringify(output), 'iVBOR');
    assert.include(JSON.stringify(output), 'pageNumber');
  });

  for (const npm of ['@ai-sdk/openai-compatible', 'ai-gateway-provider', '@ai-sdk/openai']) {
    const title = 'delivers parallel captures as images through ' + npm + ' without changing history';

    it(title, async function () {
      let body: any;
      const model = await createProvider(npm, {
        providerId: npm === '@ai-sdk/openai' ? 'openai' : 'custom',
        modelId: 'gpt-5',
        baseUrl: 'https://fixture.invalid/v1',
        providerEnv: { OPENAI_API_KEY: 'dummy', CLOUDFLARE_ACCOUNT_ID: 'test', CLOUDFLARE_GATEWAY_ID: 'test', CLOUDFLARE_API_TOKEN: 'dummy' },
        fetch: async (_url, init) => {
          body = JSON.parse(String(init!.body));
          throw new Error('captured');
        },
      });
      const calls = [1, 2].map((pageNumber) => ({
        type: 'tool-call' as const,
        toolCallId: 'c' + pageNumber,
        toolName: pageNumber === 1 ? 'capture_page' : 'get_figure',
        input: pageNumber === 1 ? { pageNumber } : { figureNumber: '4-20' },
      }));
      const results = calls.map(({ toolCallId, toolName, input }) => ({
        type: 'tool-result' as const,
        toolCallId,
        toolName,
        output: capturePageOutputToModelOutput(
          toolName === 'capture_page'
            ? { ...input, dataUrl: image }
            : {
                ...input,
                images: [
                  { pageNumber: 116, dataUrl: image },
                  { pageNumber: 117, dataUrl: image },
                ],
              }
        ),
      }));
      const messages: ModelMessage[] = [
        {
          role: 'user',
          content: buildUserContent({
            references: [{ text: 'First', context: { after: 'Right' }, comment: 'Check' }, { text: 'Second' }],
            prompt: 'inspect',
          }),
        },
        { role: 'assistant', content: calls },
        ...results.map((result) => ({ role: 'tool' as const, content: [result] })),
      ];
      const before = JSON.stringify(messages);
      const response = streamText({ model, messages, maxRetries: 0, onError: () => {} });
      for await (const _part of response.stream) {
        /* capture only */
      }
      assert.equal(JSON.stringify(messages), before);
      const user = (body.input ?? body.messages).find((m: any) => m.role === 'user');
      assert.lengthOf(user.content, 3);
      assert.include(user.content[0].text, '<context_after>Right</context_after>');
      assert.include(user.content[0].text, '<comment>Check</comment>');
      assert.include(user.content[1].text, '<selection>Second</selection>');
      assert.equal(user.content[2].text, 'inspect');
      if (npm === '@ai-sdk/openai') {
        const replies = body.input.filter((entry: any) => entry.type === 'function_call_output');
        assert.deepEqual(
          replies.map((reply: any) => reply.call_id),
          ['c1', 'c2']
        );
        assert.lengthOf(replies[1].output, 3);
        for (const reply of replies) {
          assert.notInclude(reply.output[0].text, 'iVBOR');
          assert.include(reply.output[1], { type: 'input_image', image_url: image });
        }
        return;
      }
      assert.deepEqual(
        body.messages.map((m: any) => m.role),
        ['user', 'assistant', 'tool', 'tool', 'user']
      );
      for (const [i, reply] of body.messages.slice(2, 4).entries()) {
        assert.equal(reply.tool_call_id, calls[i].toolCallId);
        assert.include(reply.content, 'pageNumber');
        assert.notInclude(reply.content, 'iVBOR');
      }
      const images = body.messages.at(-1).content.filter((p: any) => p.type === 'image_url');
      assert.deepEqual(
        images.map((p: any) => p.image_url.url),
        [image, image, image]
      );
    });
  }

  it('retains the serialized timeout when replaying a stream without SDK callbacks', async function () {
    const runner = createUnifiedStreamRunner({ sessionId: 'replay', requestId: 1, messageId: 'm', backend: 'api' });
    const pumped = await runner.pumpSdkStream({
      stream: simulateReadableStream({ chunks: [{ type: 'abort', reason: 'TimeoutError: First chunk timeout' }] }),
    });
    runner.chunks.fail('timeout');
    await runner.done;
    assert.equal(classifyLLMError(pumped.error).kind, 'timeout');
  });

  for (const kind of ['chat', 'translation']) {
    const title = 'preserves SDK timeout errors during ' + kind + ' streaming';

    it(title, async function () {
      const session = createHeadlessSession('timeout-' + kind);
      const controller = new AbortController();
      session.pending = { abortController: controller };
      const model = new MockLanguageModelV4({
        doStream: async () => ({
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'stream-start', warnings: [] });
              c.enqueue({ type: 'text-start', id: 'a' });
              c.enqueue({ type: 'text-delta', id: 'a', delta: 'unfinished' });
            },
          }),
        }),
      });
      let reason: unknown;
      const result = streamText({
        model,
        prompt: 'test',
        timeout: { chunkMs: 25 },
        abortSignal: controller.signal,
        maxRetries: 0,
        onAbort: (event) => {
          reason = event.reason;
        },
      });
      if (kind === 'chat') {
        const runner = createUnifiedStreamRunner({ sessionId: session.id, requestId: 1, messageId: 'm', backend: 'api' });
        const pumped = await runner.pumpSdkStream({ stream: result.stream, abortSignal: controller.signal, getAbortReason: () => reason });
        runner.chunks.fail('timeout');
        await runner.done;
        assert.isFalse(pumped.aborted);
        assert.strictEqual(pumped.error, reason);
        assert.equal(classifyLLMError(pumped.error).kind, 'timeout');
      } else {
        const error = await consumeTranslationStream(
          result,
          { session, model, modelSelection: selection, messages: [], selectedText: 'text', providerOptions: {}, strict: false },
          false,
          () => reason
        ).catch((e) => e);
        assert.strictEqual(error, reason);
        assert.equal(classifyLLMError(error).kind, 'timeout');
      }
      assert.isFalse(controller.signal.aborted);
    });
  }
});
