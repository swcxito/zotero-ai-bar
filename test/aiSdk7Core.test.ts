import { assert } from 'chai';
import {
  APICallError,
  LoadAPIKeyError,
  NoOutputGeneratedError,
  RetryError,
  TypeValidationError,
  asSchema,
  isSummaryMessage,
  simulateReadableStream,
  streamText,
  tool,
  type ModelMessage,
} from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { z } from 'zod';
import { executeApiTurn } from '../src/modules/llm/execution';
import { chatStreamStore } from '../src/modules/chatStreamStore';
import { ChatManager, Session } from '../src/modules/chatManager';
import {
  buildPromptTransportOptions,
  buildRequestSettings,
  buildTimeoutConfig,
  classifyLLMError,
  clearStructuredOutputUnsupportedCache,
  consumeTranslationStream,
  createProvider,
  executeAgentTurn,
  executeTranslationTurn,
  resolveReasoningConfig,
} from '../src/modules/llm';
import {
  askUserTool,
  capturePageOutputToModelOutput,
  createAgentToolsContext,
  documentToolContextSchema,
  executeSharedTool,
  getSharedToolDefinitions,
} from '../src/modules/agentTools';
import {
  calculateContextBudget,
  createCheckpointMessage,
  extractCheckpointSummary,
  extractLatestCheckpoint,
  isCheckpointMessage,
  isContextOverflowError,
  planContextCompaction,
  pruneHistoricalToolResults,
  sanitizeMessagesForCompaction,
} from '../src/modules/contextCompaction';
import { commitTurnHistory, isCurrentRequest, sanitizePersistedContextMessages } from '../src/modules/turnHistory';
import { buildApiTurnTokenUsage, contextTokenInfo, createSessionUsageTracker, normalizeTokenCounts } from '../src/utils/tokenUsage';
import { mergeHistoryFiles, sanitizeHistoryFile, type PersistedChatHistoryFile } from '../src/modules/chatHistoryStore';
import { buildClaudeInput } from '../src/modules/claudeCode/protocol';
import { buildAgyPrompt } from '../src/modules/agy/protocol';

function v4Usage(
  inputTotal: number | undefined,
  outputTotal: number | undefined,
  details?: { cacheRead?: number; cacheWrite?: number; reasoning?: number }
) {
  return {
    inputTokens: {
      total: inputTotal,
      noCache: inputTotal !== undefined && details?.cacheRead !== undefined ? Math.max(0, inputTotal - details.cacheRead) : undefined,
      cacheRead: details?.cacheRead,
      cacheWrite: details?.cacheWrite,
    },
    outputTokens: {
      total: outputTotal,
      text: outputTotal !== undefined && details?.reasoning !== undefined ? Math.max(0, outputTotal - details.reasoning) : undefined,
      reasoning: details?.reasoning,
    },
  };
}

function createHeadlessSession(id: string, kind: 'article' | 'global-agent' | 'translation' = 'article'): Session {
  const session = new Session(id, { kind, lockedChatMode: kind === 'global-agent' ? 'agent' : undefined });
  session.chatMode = kind === 'translation' ? 'normal' : 'agent';
  session.itemId = kind === 'article' ? 42 : undefined;
  return session;
}

describe('AI SDK 7 core migration and business logic', function () {
  const scope = globalThis as any;
  let originalZotero: any;
  let originalAddon: any;
  let originalZtoolkit: any;
  let installedStubs = false;

  before(function () {
    if (typeof scope.Zotero === 'undefined') {
      installedStubs = true;
      originalZotero = scope.Zotero;
      originalAddon = scope.addon;
      originalZtoolkit = scope.ztoolkit;
      scope.Zotero = {
        debug() {},
        Prefs: {
          get() {
            return undefined;
          },
        },
        Utilities: {
          randomString: () => 'fixture123',
        },
      };
      scope.ztoolkit = {
        log() {},
      };
      scope.addon = {
        data: {
          config: { addonRef: 'zaibar', prefsPrefix: 'extensions.zotero.zaibar' },
          userProviderConfigV2: { active: { providerId: 'openai', modelId: 'gpt-5' }, env: {}, recentUsed: [], addedModels: [], addedProviders: {} },
          commonProviders: {},
        },
        chatManager: {
          persistActiveContext() {},
          recordCompletedTurn() {},
          notifyHistoryStateChanged() {},
        },
      };
    }
  });

  after(function () {
    if (installedStubs) {
      scope.Zotero = originalZotero;
      scope.addon = originalAddon;
      scope.ztoolkit = originalZtoolkit;
    }
  });

  beforeEach(function () {
    clearStructuredOutputUnsupportedCache();
  });

  describe('two-step Agent history, separated usage, next turn, and retry deduplication', function () {
    it('tracks 320 total vs 210 final-step occupancy, preserves assistant -> tool -> assistant order, passes tool results to next turn, and deduplicates retries', async function () {
      const session = createHeadlessSession('two-step-agent', 'article');
      const userMessage: ModelMessage = { role: 'user', content: 'Check figure 2 in this paper.' };
      session.pending = {
        abortController: new AbortController(),
        userMessage: userMessage as any,
      };
      const token = session.ensureRequestToken();
      let stepCall = 0;
      const toolCallsSeen: Array<{ itemId?: number; context: any }> = [];

      const lookupTool = tool({
        description: 'Read a synthetic excerpt.',
        inputSchema: asSchema(z.object({ query: z.string() })),
        contextSchema: asSchema(documentToolContextSchema),
        execute: async (input, { context }) => {
          toolCallsSeen.push({ itemId: context.defaultItemId, context });
          return { itemId: context.defaultItemId, pageNumber: 4, line: 12, text: `Found evidence for ${input.query}` };
        },
      });

      const model = new MockLanguageModelV4({
        doStream: async () => {
          stepCall++;
          if (stepCall === 1) {
            return {
              stream: simulateReadableStream({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  { type: 'tool-call', toolCallId: 'call_step_1', toolName: 'lookup', input: JSON.stringify({ query: 'figure 2' }) },
                  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: v4Usage(100, 10) },
                ],
              }),
            };
          }
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: 'txt-1' },
                { type: 'text-delta', id: 'txt-1', delta: 'Figure 2 shows a 95% gain on page 4.' },
                { type: 'text-end', id: 'txt-1' },
                { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(200, 10) },
              ],
            }),
          };
        },
      });

      const ended: Array<{ usage: any; aborted: any }> = [];
      const toolsContext = {
        ...createAgentToolsContext(session, { imageSupport: true }),
        lookup: { sessionKind: 'article' as const, defaultItemId: 42 },
      };

      const outcome = await executeAgentTurn({
        model,
        selection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [{ role: 'system', content: 'You are an assistant.' }, userMessage],
        session,
        token,
        tools: { lookup: lookupTool },
        toolsContext: toolsContext as any,
        providerOptions: {},
        contextLimit: 100000,
        onEnd: (_s, usage, aborted) => {
          ended.push({ usage, aborted });
        },
        onError: ({ error }) => {
          throw new Error(`Unexpected error: ${error}`);
        },
      });

      assert.isFalse(outcome.failed);
      assert.equal(outcome.finalText, 'Figure 2 shows a 95% gain on page 4.');
      assert.lengthOf(toolCallsSeen, 1);
      assert.equal(toolCallsSeen[0].itemId, 42);

      // Separated usage assertions: total = 320, final step = 210, cumulative = 320.
      assert.equal(outcome.usage?.totalTokens, 320);
      assert.equal(outcome.usage?.promptTokens, 300);
      assert.equal(outcome.usage?.completionTokens, 20);
      assert.equal(outcome.usage?.context?.totalTokens, 210);
      assert.equal(outcome.usage?.context?.promptTokens, 200);
      assert.equal(outcome.usage?.context?.completionTokens, 10);
      assert.equal(outcome.usage?.cumulative?.totalTokens, 320);
      assert.lengthOf(ended, 1);
      assert.include(contextTokenInfo(outcome.usage, 1000).text, '210 / 1.0K · 21%');

      // History order must be: user -> assistant (tool-call) -> tool (tool-result) -> assistant (text).
      assert.deepEqual(
        session.conversationHistory.map((m) => m.role),
        ['user', 'assistant', 'tool', 'assistant']
      );
      assert.include(JSON.stringify(session.conversationHistory[2]), 'Found evidence for figure 2');

      // Persisted context strips raw tool outputs / tool messages cleanly.
      const persisted = sanitizePersistedContextMessages(session.conversationHistory);
      assert.deepEqual(
        persisted.map((m) => m.role),
        ['user', 'assistant']
      );
      assert.notInclude(JSON.stringify(persisted), 'Found evidence for figure 2');

      // Duplicate commit for the same request token is a no-op.
      const beforeDuplicate = session.conversationHistory.length;
      assert.isFalse(
        commitTurnHistory(session, {
          token,
          userMessage: userMessage as any,
          responseMessages: outcome.responseMessages,
        })
      );
      assert.equal(session.conversationHistory.length, beforeDuplicate);

      // Next turn receives the full assistant -> tool -> assistant history including complete tool result.
      const followUpUser: ModelMessage = { role: 'user', content: 'Which page was that on?' };
      session.pending = {
        abortController: new AbortController(),
        userMessage: followUpUser as any,
      };
      const turn2Token = session.ensureRequestToken();
      const nextModel = new MockLanguageModelV4({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 'txt-2' },
              { type: 'text-delta', id: 'txt-2', delta: 'Page 4, line 12.' },
              { type: 'text-end', id: 'txt-2' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(250, 8) },
            ],
          }),
        }),
      });

      await executeAgentTurn({
        model: nextModel,
        selection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [{ role: 'system', content: 'You are an assistant.' }, ...session.conversationHistory, followUpUser],
        session,
        token: turn2Token,
        tools: { lookup: lookupTool },
        toolsContext: toolsContext as any,
        providerOptions: {},
        contextLimit: 100000,
        onEnd: () => {},
        onError: ({ error }) => {
          throw new Error(`Unexpected error: ${error}`);
        },
      });

      assert.lengthOf(nextModel.doStreamCalls, 1);
      const sentPromptJson = JSON.stringify(nextModel.doStreamCalls[0].prompt);
      assert.include(sentPromptJson, 'call_step_1');
      assert.include(sentPromptJson, 'Found evidence for figure 2');
      // Cumulative totals across turn 1 (320) + turn 2 (258) = 578, while context is turn 2 (258).
      assert.equal(session.usageTracker.totals?.totalTokens, 578);
      assert.equal(session.usageTracker.lastChatStep?.totalTokens, 258);

      // Simulate Retry rollback of turn 2 and re-committing cleanly without duplicating user or tool messages.
      session.conversationHistory.length = 4;
      session.pending = { abortController: new AbortController(), userMessage: followUpUser as any };
      const retryToken = session.ensureRequestToken();
      assert.isTrue(
        commitTurnHistory(session, {
          token: retryToken,
          userMessage: followUpUser as any,
          responseMessages: [{ role: 'assistant', content: 'Retried page 4 answer.' }],
        })
      );
      assert.equal(session.conversationHistory.filter((m) => m.role === 'user').length, 2);
      assert.equal(session.conversationHistory.at(-1)?.content, 'Retried page 4 answer.');
    });
  });

  describe('tool context isolation, global assistant itemId, parallel tools, cancellations, side effects, and stale callbacks', function () {
    it('enforces schema-validated tool contexts, global explicit itemId, and v7 file tool output for capture_page', async function () {
      const globalDefs = getSharedToolDefinitions('global-agent');
      assert.isFalse(globalDefs.read.inputSchema.safeParse({ pageNumber: 1 }).success);
      assert.isFalse(globalDefs.grep.inputSchema.safeParse({ pattern: 'abc' }).success);
      assert.isFalse(globalDefs.capture_page.inputSchema.safeParse({ pageNumber: 1 }).success);

      // Missing/invalid context fails contextSchema validation.
      let rejected = false;
      try {
        await executeSharedTool(globalDefs.grep, { itemId: 10, pattern: 'abc' }, { context: { sessionKind: 'invalid' } });
      } catch {
        rejected = true;
      }
      assert.isTrue(rejected);

      // capture_page converts dataUrl into v7 tagged `file` content output without base64 in JSON text.
      const modelOutput = capturePageOutputToModelOutput({
        pageNumber: 3,
        itemId: 99,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      });
      assert.equal(modelOutput.type, 'content');
      if (modelOutput.type === 'content') {
        assert.equal(modelOutput.value[0].type, 'text');
        assert.notInclude((modelOutput.value[0] as any).text, 'iVBORw0KGgo');
        assert.deepEqual(modelOutput.value[1], {
          type: 'file',
          mediaType: 'image/png',
          data: { type: 'data', data: 'iVBORw0KGgo=' },
        });
      }
    });

    it('runs multiple parallel tools and deduplicates identical add_paper writes in one turn', async function () {
      const session = createHeadlessSession('parallel-tools', 'article');
      session.pending = { abortController: new AbortController(), userMessage: { role: 'user', content: 'Run parallel' } };
      const token = session.ensureRequestToken();
      const ran: string[] = [];
      let writeExecutions = 0;
      const baseToolsCtx = createAgentToolsContext(session, { imageSupport: false });

      const toolA = tool({
        description: 'Tool A',
        inputSchema: asSchema(z.object({ id: z.string() })),
        execute: async ({ id }) => {
          ran.push(`a:${id}`);
          return { ok: 'a', id };
        },
      });
      const toolB = tool({
        description: 'Tool B',
        inputSchema: asSchema(z.object({ id: z.string() })),
        execute: async ({ id }) => {
          ran.push(`b:${id}`);
          return { ok: 'b', id };
        },
      });
      const dedupAdd = tool({
        description: 'Add paper',
        inputSchema: asSchema(z.object({ doi: z.string(), title: z.string() })),
        execute: async (input, { context }: any) => {
          const key = JSON.stringify({ doi: input.doi.toLowerCase(), title: input.title });
          return context.deduplicateWrite(key, async () => {
            writeExecutions++;
            return { status: 'added', count: writeExecutions };
          });
        },
      });

      let step = 0;
      const model = new MockLanguageModelV4({
        doStream: async () => {
          step++;
          if (step === 1) {
            return {
              stream: simulateReadableStream({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  { type: 'tool-call', toolCallId: 'c1', toolName: 'tool_a', input: JSON.stringify({ id: '1' }) },
                  { type: 'tool-call', toolCallId: 'c2', toolName: 'tool_b', input: JSON.stringify({ id: '2' }) },
                  { type: 'tool-call', toolCallId: 'c3', toolName: 'add_paper', input: JSON.stringify({ doi: '10.1000/ABC', title: 'Paper' }) },
                  { type: 'tool-call', toolCallId: 'c4', toolName: 'add_paper', input: JSON.stringify({ doi: '10.1000/abc', title: 'Paper' }) },
                  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: v4Usage(50, 20) },
                ],
              }),
            };
          }
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: 't1' },
                { type: 'text-delta', id: 't1', delta: 'Done parallel.' },
                { type: 'text-end', id: 't1' },
                { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(80, 10) },
              ],
            }),
          };
        },
      });

      const outcome = await executeAgentTurn({
        model,
        selection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [{ role: 'user', content: 'Run parallel' }],
        session,
        token,
        tools: { tool_a: toolA, tool_b: toolB, add_paper: dedupAdd },
        toolsContext: baseToolsCtx,
        providerOptions: {},
        contextLimit: 100000,
        onEnd: () => {},
        onError: ({ error }) => {
          throw new Error(`Unexpected error: ${error}`);
        },
      });

      assert.isFalse(outcome.failed);
      assert.sameMembers(ran, ['a:1', 'b:2']);
      assert.equal(writeExecutions, 1, 'identical parallel add_paper calls must execute once');
    });

    it('cancels pending ask_user cleanly and deduplicates overlapping approval/toolCall IDs on resume', async function () {
      const session = createHeadlessSession('ask-cancel', 'article');
      const controller = new AbortController();
      session.pending = { abortController: controller, userMessage: { role: 'user', content: 'Ask me' } };
      const token = session.ensureRequestToken();
      let askStarted!: () => void;
      const asked = new Promise<void>((resolve) => (askStarted = resolve));

      const toolsContext = createAgentToolsContext(session, {
        imageSupport: false,
        turnSignal: controller.signal,
        askUser: (_payload, signal) =>
          new Promise((_resolve, reject) => {
            askStarted();
            const onAbort = () => reject(new DOMException('Cancelled', 'AbortError'));
            if (signal?.aborted) return onAbort();
            signal?.addEventListener('abort', onAbort, { once: true });
          }),
      });

      const model = new MockLanguageModelV4({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              {
                type: 'tool-call',
                toolCallId: 'ask_1',
                toolName: 'ask_user',
                input: JSON.stringify({
                  questions: [
                    {
                      question: 'Proceed?',
                      options: [
                        { label: 'Yes', description: 'Continue running the step.' },
                        { label: 'No', description: 'Stop and cancel.' },
                      ],
                    },
                  ],
                }),
              },
              { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: v4Usage(40, 10) },
            ],
          }),
        }),
      });

      let endAborted: boolean | undefined;
      const running = executeAgentTurn({
        model,
        selection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [{ role: 'user', content: 'Ask me' }],
        session,
        token,
        tools: { ask_user: askUserTool },
        toolsContext,
        providerOptions: {},
        contextLimit: 100000,
        onEnd: (_s, _u, aborted) => {
          endAborted = aborted;
        },
        onError: () => {},
      });

      await asked;
      controller.abort();
      const outcome = await running;
      assert.isTrue(outcome.aborted);
      assert.isTrue(endAborted);
      assert.isEmpty(session.conversationHistory, 'aborted ask_user turn must not commit partial history');

      // Overlapping resume + approval + response messages commit each toolCallId & approvalId once.
      const resumeSession = createHeadlessSession('approval-dedup', 'article');
      const u: ModelMessage = { role: 'user', content: 'Approve and finish' };
      resumeSession.pending = { abortController: new AbortController(), userMessage: u as any };
      const resumeToken = resumeSession.ensureRequestToken();
      const assistantCall: ModelMessage = {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: 'tc_dup', toolName: 'read', input: { pageNumber: 1 } },
          { type: 'tool-approval-request', approvalId: 'ap_1', toolCallId: 'tc_dup' },
        ],
      };
      const toolResult: ModelMessage = {
        role: 'tool',
        content: [
          { type: 'tool-approval-response', approvalId: 'ap_1', approved: true },
          { type: 'tool-result', toolCallId: 'tc_dup', toolName: 'read', output: { type: 'text', value: 'page 1' } },
        ],
      };
      commitTurnHistory(resumeSession, {
        token: resumeToken,
        userMessage: u as any,
        resumeMessages: [assistantCall, toolResult],
        responseMessages: [{ ...assistantCall }, { ...toolResult }, { role: 'assistant', content: 'Final answer after approval.' }],
      });
      assert.deepEqual(
        resumeSession.conversationHistory.map((m) => m.role),
        ['user', 'assistant', 'tool', 'assistant']
      );
    });

    it('never silently replays after side-effect tool execution fails, and isolates stale callbacks after session/request switch', async function () {
      const session = createHeadlessSession('side-effect-guard', 'article');
      session.pending = { abortController: new AbortController(), userMessage: { role: 'user', content: 'Add paper' } };
      const token = session.ensureRequestToken();
      let addRuns = 0;
      let calls = 0;

      const addPaperMock = tool({
        description: 'Add paper side effect',
        inputSchema: asSchema(z.object({ doi: z.string() })),
        execute: async () => {
          addRuns++;
          return { status: 'added' };
        },
      });

      const model = new MockLanguageModelV4({
        doStream: async () => {
          calls++;
          if (calls === 1) {
            return {
              stream: simulateReadableStream({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  { type: 'tool-call', toolCallId: 'add_1', toolName: 'add_paper', input: JSON.stringify({ doi: '10.1000/1' }) },
                  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: v4Usage(100, 10) },
                ],
              }),
            };
          }
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'error', error: new Error('maximum context length exceeded') },
              ],
            }),
          };
        },
      });

      const errors: string[] = [];
      const outcome = await executeAgentTurn({
        model,
        selection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [{ role: 'user', content: 'Add paper' }],
        session,
        token,
        tools: { add_paper: addPaperMock },
        toolsContext: createAgentToolsContext(session, { imageSupport: false }),
        providerOptions: {},
        contextLimit: 100000,
        onEnd: () => {},
        onError: ({ error }) => errors.push(error),
      });

      assert.isTrue(outcome.failed);
      assert.equal(addRuns, 1, 'side-effect tool runs once');
      assert.equal(calls, 2, 'must not trigger overflow retry attempt after add_paper ran');
      assert.lengthOf(errors, 1);

      // Stale callback isolation across request replacement & session switch.
      const sessionA = createHeadlessSession('session-A', 'article');
      sessionA.pending = { abortController: new AbortController(), userMessage: { role: 'user', content: 'Old Q' } };
      const staleToken = sessionA.ensureRequestToken();
      sessionA.pending = { abortController: new AbortController(), userMessage: { role: 'user', content: 'New Q' } };
      const freshToken = sessionA.ensureRequestToken();
      assert.isFalse(isCurrentRequest(sessionA, staleToken));
      assert.isTrue(isCurrentRequest(sessionA, freshToken));
      assert.isFalse(commitTurnHistory(sessionA, { token: staleToken, assistantText: 'Stale reply' }));
      assert.isEmpty(sessionA.conversationHistory);

      const sessionB = createHeadlessSession('session-B', 'article');
      sessionB.pending = sessionA.pending;
      assert.isFalse(isCurrentRequest(sessionB, freshToken), 'token bound to session-A must be rejected by session-B');
    });
  });

  describe('context compaction, tool result pruning, usage details, overflow rollback, and legacy history sync', function () {
    it('prunes oversized historical tool outputs via mapToolResults without mutating originals or latest exchange', function () {
      const hugeText = 'A'.repeat(6000);
      const original: ModelMessage[] = [
        { role: 'user', content: 'Analyze both papers' },
        {
          role: 'assistant',
          content: [
            { type: 'tool-call', toolCallId: 'old_read', toolName: 'read', input: { itemId: 101, pageNumber: 2 } },
            {
              type: 'tool-call',
              toolCallId: 'old_provider',
              toolName: 'web_search',
              input: { q: 'test' },
              providerExecuted: true,
            },
            {
              type: 'tool-result',
              toolCallId: 'old_provider',
              toolName: 'web_search',
              output: { type: 'text', value: 'W'.repeat(5000) },
            } as any,
          ],
        },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'old_read',
              toolName: 'read',
              output: {
                type: 'json',
                value: { itemId: 101, attachmentId: 202, pageNumber: 2, startLine: 10, endLine: 80, text: hugeText },
              },
            },
            {
              type: 'tool-result',
              toolCallId: 'old_capture',
              toolName: 'capture_page',
              output: {
                type: 'content',
                value: [
                  { type: 'text', text: '{"itemId":101,"pageNumber":2}' },
                  { type: 'file', mediaType: 'image/png', data: { type: 'data', data: 'iVBORw0KGgo=' } },
                ],
              },
            },
          ],
        },
        { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'latest_read', toolName: 'read', input: { itemId: 101, pageNumber: 3 } }] },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: 'latest_read',
              toolName: 'read',
              output: { type: 'json', value: { itemId: 101, pageNumber: 3, text: hugeText } },
            },
          ],
        },
      ];

      const pruned = pruneHistoricalToolResults(original, { maxChars: 500, keepRecentToolExchanges: 1 });
      // Original messages remain untouched.
      assert.equal(((original[2].content as any)[0].output.value as any).text.length, 6000);
      // Latest tool exchange (index 4) stays verbatim by original reference.
      assert.strictEqual(pruned[4], original[4]);
      // Older client tool output is trimmed while retaining provenance metadata.
      const prunedOldRead = (pruned[2].content as any)[0].output.value;
      assert.equal(prunedOldRead.itemId, 101);
      assert.equal(prunedOldRead.attachmentId, 202);
      assert.equal(prunedOldRead.pageNumber, 2);
      assert.equal(prunedOldRead.startLine, 10);
      assert.isBelow(prunedOldRead.text.length, 600);
      // Older file content part is replaced with omission notice.
      assert.equal((pruned[2].content as any)[1].output.value[1].type, 'text');
      assert.include((pruned[2].content as any)[1].output.value[1].text, 'media omitted');
      // Provider-executed tool result inside assistant message is also trimmed.
      assert.isBelow(((pruned[1].content as any)[2].output.value as string).length, 600);
    });

    it('splits ultra-long single Agent turns along atomic exchange boundaries and upgrades legacy summaries without duplication', function () {
      const ultraLong: ModelMessage[] = [{ role: 'user', content: 'Deeply inspect all sections' }];
      for (let i = 0; i < 6; i++) {
        ultraLong.push(
          { role: 'assistant', content: [{ type: 'tool-call', toolCallId: `tc_${i}`, toolName: 'read', input: { pageNumber: i + 1 } }] },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: `tc_${i}`,
                toolName: 'read',
                output: { type: 'text', value: `Page ${i + 1}: ` + 'x'.repeat(12000) },
              },
            ],
          }
        );
      }

      const plan = planContextCompaction(ultraLong, { mode: 'agent', contextLimit: 32000 });
      assert.exists(plan);
      assert.isTrue(plan!.intraTurn);
      assert.equal(plan!.tail[0].role, 'user');
      // Every tool-call in tail has its matching tool-result (atomic exchange preserved).
      const tailRoles = plan!.tail.slice(1).map((m) => m.role);
      assert.isAtLeast(tailRoles.length, 2);
      assert.equal(tailRoles[0], 'assistant');
      assert.equal(tailRoles.at(-1), 'tool');

      // Legacy summary (no `summary: true` property) is upgraded and repeated compaction leaves exactly one summary.
      const legacyCheckpoint = { role: 'assistant', content: '<context-checkpoint>\nOld legacy summary\n</context-checkpoint>' } as ModelMessage;
      assert.isTrue(isCheckpointMessage(legacyCheckpoint));
      assert.isFalse(isSummaryMessage(legacyCheckpoint));
      assert.equal(extractCheckpointSummary(legacyCheckpoint), 'Old legacy summary');

      const v7Checkpoint = createCheckpointMessage('Second summary');
      assert.isTrue(isSummaryMessage(v7Checkpoint));
      assert.equal(v7Checkpoint.role, 'assistant');

      const extracted = extractLatestCheckpoint([legacyCheckpoint, v7Checkpoint, { role: 'user', content: 'Next' }]);
      assert.equal(extracted.previousSummary, 'Second summary');
      assert.lengthOf(extracted.messages, 1);
      assert.equal(extracted.messages[0].role, 'user');

      // Sanitize handles v7 file and reasoning-file parts without mutating source.
      const mediaMessages: ModelMessage[] = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Look' },
            { type: 'file', data: 'data:image/png;base64,SECRET_BYTES', mediaType: 'image/png' },
          ],
        },
        {
          role: 'assistant',
          content: [{ type: 'reasoning-file', data: 'SECRET_REASONING', mediaType: 'image/png' } as any],
        },
      ];
      const sanitized = sanitizeMessagesForCompaction(mediaMessages, 200);
      assert.notInclude(JSON.stringify(sanitized), 'SECRET_BYTES');
      assert.notInclude(JSON.stringify(sanitized), 'SECRET_REASONING');
      assert.isAbove(calculateContextBudget({ messages: mediaMessages, contextLimit: 10000 }).estimatedInputTokens, 2000);
    });

    it('separates cache/reasoning token details, distinguishes unreported vs reported zero, isolates compaction usage, and estimates unknown usage', function () {
      const unreported = normalizeTokenCounts({
        inputTokens: 100,
        outputTokens: 20,
        inputTokenDetails: { noCacheTokens: undefined, cacheReadTokens: undefined, cacheWriteTokens: undefined },
        outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
      });
      assert.isUndefined(unreported.cacheReadTokens);
      assert.isUndefined(unreported.cacheWriteTokens);
      assert.isUndefined(unreported.reasoningTokens);

      const reportedZero = normalizeTokenCounts({
        inputTokens: 100,
        outputTokens: 20,
        inputTokenDetails: { noCacheTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
        outputTokenDetails: { textTokens: 20, reasoningTokens: 0 },
      });
      assert.strictEqual(reportedZero.cacheReadTokens, 0);
      assert.strictEqual(reportedZero.cacheWriteTokens, 0);
      assert.strictEqual(reportedZero.reasoningTokens, 0);

      const tracker = createSessionUsageTracker();
      tracker.onStepEnd({
        stepNumber: 0,
        usage: {
          inputTokens: 500,
          outputTokens: 50,
          totalTokens: 550,
          inputTokenDetails: { noCacheTokens: 300, cacheReadTokens: 150, cacheWriteTokens: 50 },
          outputTokenDetails: { textTokens: 30, reasoningTokens: 20 },
        },
      });
      tracker.recordCompaction({
        inputTokens: 1200,
        outputTokens: 200,
        totalTokens: 1400,
        inputTokenDetails: { noCacheTokens: 1200, cacheReadTokens: 0, cacheWriteTokens: 0 },
        outputTokenDetails: { textTokens: 200, reasoningTokens: 0 },
      });

      // Compaction adds to cumulative totals but never replaces lastChatStep occupancy.
      assert.equal(tracker.totals?.totalTokens, 1950);
      assert.equal(tracker.totals?.cacheReadTokens, 150);
      assert.equal(tracker.totals?.cacheWriteTokens, 50);
      assert.equal(tracker.totals?.reasoningTokens, 20);
      assert.equal(tracker.lastChatStep?.totalTokens, 550);

      // Unknown provider usage falls back to local estimation instead of cumulative totals.
      const freshTracker = createSessionUsageTracker();
      const estimatedUsage = buildApiTurnTokenUsage({
        totalUsage: {
          inputTokens: undefined,
          outputTokens: undefined,
          totalTokens: undefined,
          inputTokenDetails: { noCacheTokens: undefined, cacheReadTokens: undefined, cacheWriteTokens: undefined },
          outputTokenDetails: { textTokens: undefined, reasoningTokens: undefined },
        },
        finalStepUsage: undefined,
        tracker: freshTracker,
        currentMessages: [{ role: 'user', content: 'Hello world! '.repeat(20) }],
      });
      assert.isTrue(estimatedUsage?.context?.estimated);
      assert.isAbove(estimatedUsage?.context?.totalTokens ?? 0, 0);
      const info = contextTokenInfo(estimatedUsage, 10000);
      assert.include(info.usageText!, '~');
      // ContextRing never falls back to cumulative billing totals when context is absent.
      const onlyCumulative = contextTokenInfo({ cumulative: { promptTokens: 900, completionTokens: 100, totalTokens: 1000 } }, 1000);
      assert.include(onlyCumulative.usageText!, '— / 1.0K');
    });

    it('bounds recent usage without losing totals, unreported fields or the latest non-compaction step', function () {
      const tracker = createSessionUsageTracker();
      for (let i = 1; i <= 1000; i++) {
        const usage = {
          inputTokens: i,
          outputTokens: 1,
          totalTokens: i + 1,
          inputTokenDetails: { cacheReadTokens: i === 1 ? 12 : undefined, cacheWriteTokens: undefined, noCacheTokens: undefined },
          outputTokenDetails: { reasoningTokens: 0, textTokens: 1 },
        };
        if (i % 5 === 0) tracker.recordCompaction(usage);
        else tracker.onStepEnd({ usage, stepNumber: i });
      }
      assert.equal(tracker.recordCount, 200);
      assert.deepEqual(tracker.totals, {
        promptTokens: 500500,
        completionTokens: 1000,
        totalTokens: 501500,
        cacheReadTokens: 12,
        reasoningTokens: 0,
      });
      assert.equal(tracker.lastChatStep?.promptTokens, 999);
      tracker.reset();
      assert.equal(tracker.recordCount, 0);
      assert.isUndefined(tracker.totals);
      assert.isUndefined(tracker.lastChatStep);
    });

    async function runOverflowRetry(retry: 'fail' | 'abort' | 'success', agent = true) {
      const session = createHeadlessSession('overflow-rollback', 'article');
      if (!agent) session.chatMode = 'normal';
      session.conversationHistory = [
        { role: 'user', content: 'Round 1 ' + 'a'.repeat(500) },
        { role: 'assistant', content: 'Answer 1 ' + 'b'.repeat(500) },
        { role: 'user', content: 'Round 2 ' + 'c'.repeat(500) },
        { role: 'assistant', content: 'Answer 2 ' + 'd'.repeat(500) },
        { role: 'user', content: 'Round 3 ' + 'e'.repeat(500) },
        { role: 'assistant', content: 'Answer 3 ' + 'f'.repeat(500) },
      ];
      const originalHistorySnapshot = JSON.stringify(session.conversationHistory);
      session.lastTurnSnapshot = {
        userMessage: { role: 'user', content: 'Current question' },
        systemMessage: { role: 'system', content: 'System' },
        historyLengthBeforeTurn: session.conversationHistory.length,
      };
      const currentUser: ModelMessage = { role: 'user', content: 'Current question' };
      session.pending = { abortController: new AbortController(), userMessage: currentUser as any };
      const token = session.ensureRequestToken();

      let callIndex = 0;
      const model = new MockLanguageModelV4({
        doStream: async (options) => {
          callIndex++;
          const promptStr = JSON.stringify(options.prompt);
          // Compaction summary call succeeds.
          if (promptStr.includes('Create a faithful context checkpoint')) {
            return {
              stream: simulateReadableStream({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  { type: 'text-start', id: 'sum' },
                  { type: 'text-delta', id: 'sum', delta: '- User goal\nCompacted summary' },
                  { type: 'text-end', id: 'sum' },
                  { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(400, 40) },
                ],
              }),
            };
          }
          if (callIndex > 1) {
            assert.equal(session.lastTurnSnapshot?.historyLengthBeforeTurn, 6, 'retry cannot move the boundary before success');
            assert.isUndefined(session.contextCheckpoint);
            if (retry === 'abort') token.abortController!.abort();
            if (retry === 'success') {
              return {
                stream: simulateReadableStream({
                  chunks: [
                    { type: 'stream-start', warnings: [] },
                    { type: 'text-start', id: 'answer' },
                    { type: 'text-delta', id: 'answer', delta: 'Recovered' },
                    { type: 'text-end', id: 'answer' },
                    { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(200, 10) },
                  ],
                }),
              };
            }
          }
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'error', error: new Error(callIndex === 1 ? 'prompt is too long: maximum context length' : 'upstream failure on retry') },
              ],
            }),
          };
        },
      });

      const errors: string[] = [];
      const outcome = await executeApiTurn(
        {
          model,
          selection: { providerId: 'openai', modelId: 'gpt-5' },
          messages: [{ role: 'system', content: 'System' }, ...session.conversationHistory, currentUser],
          session,
          token,
          tools: {},

          providerOptions: {},
          contextLimit: 200000,
          onEnd: () => {},
          onError: ({ error }) => errors.push(error),
        },
        agent ? createAgentToolsContext(session, { imageSupport: false }) : undefined
      );

      assert.equal(callIndex, 3);
      return { session, outcome, errors, originalHistorySnapshot };
    }

    it('preserves history, checkpoint and retry boundary after a failed overflow retry', async function () {
      const { session, outcome, errors, originalHistorySnapshot } = await runOverflowRetry('fail');
      assert.isTrue(outcome.failed);
      assert.isFalse(outcome.aborted);
      assert.lengthOf(errors, 1);
      assert.include(errors[0], 'upstream failure on retry');
      assert.equal(JSON.stringify(session.conversationHistory), originalHistorySnapshot);
      assert.isUndefined(session.contextCheckpoint);
      assert.equal(session.lastTurnSnapshot?.historyLengthBeforeTurn, session.conversationHistory.length);
    });

    it('discards the speculative checkpoint when the overflow retry is cancelled', async function () {
      const { session, outcome, errors, originalHistorySnapshot } = await runOverflowRetry('abort');
      assert.isTrue(outcome.aborted);
      assert.isEmpty(errors);
      assert.equal(JSON.stringify(session.conversationHistory), originalHistorySnapshot);
      assert.isUndefined(session.contextCheckpoint);
      assert.equal(session.lastTurnSnapshot?.historyLengthBeforeTurn, session.conversationHistory.length);
    });

    it('commits the compressed retry boundary exactly once after overflow recovery', async function () {
      const { session, outcome } = await runOverflowRetry('success');
      assert.isFalse(outcome.failed);
      assert.equal(outcome.finalText, 'Recovered');
      assert.include(session.contextCheckpoint?.summary, 'Compacted summary');
      assert.equal(session.lastTurnSnapshot?.historyLengthBeforeTurn, 3);
      assert.deepEqual(
        session.conversationHistory.map((message) => message.role),
        ['assistant', 'user', 'assistant', 'user', 'assistant']
      );
      assert.isTrue(isCheckpointMessage(session.conversationHistory[0]));
      assert.equal(session.conversationHistory.at(-2)?.content, 'Current question');
    });

    for (const result of ['success', 'abort', 'fail'] as const) {
      const title = 'keeps ordinary chat history consistent after overflow retry: ' + result;

      it(title, async function () {
        const { session, outcome, originalHistorySnapshot } = await runOverflowRetry(result, false);
        assert.equal(outcome.failed, result !== 'success');
        assert.equal(outcome.aborted, result === 'abort');
        if (result === 'success') {
          assert.isTrue(isCheckpointMessage(session.conversationHistory[0]));
          assert.equal(session.lastTurnSnapshot?.historyLengthBeforeTurn, session.conversationHistory.length - 2);
          assert.deepEqual(session.conversationHistory.slice(-2), [
            { role: 'user', content: 'Current question' },
            { role: 'assistant', content: 'Recovered' },
          ]);
        } else {
          assert.equal(JSON.stringify(session.conversationHistory), originalHistorySnapshot);
          assert.isUndefined(session.contextCheckpoint);
        }
      });
    }

    it('preserves compatibility with legacy history sync and v7+legacy image formats across subscription protocols', function () {
      const legacyFile: PersistedChatHistoryFile = {
        version: 2,
        activeByScope: {},
        conversations: [
          {
            id: 'conv-legacy',
            scope: 'global-agent',
            kind: 'global-agent',
            title: 'Legacy',
            favorite: false,
            createdAt: 100,
            lastMessageAt: 200,
            turns: [{ id: 't1', createdAt: 200, userText: 'Hi', assistantMarkdown: 'Hello' }],
            contextMessages: [
              { role: 'assistant', content: '<context-checkpoint>\nOld summary\n</context-checkpoint>' } as ModelMessage,
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'Inspect legacy image' },
                  { type: 'image', image: 'data:image/png;base64,YQ==' },
                ],
              } as ModelMessage,
            ],
            checkpoint: {
              summary: 'Old summary',
              createdAt: 150,
              recentTail: [{ role: 'user', content: 'Hi' }],
            },
          },
        ],
      };

      const sanitized = sanitizeHistoryFile(legacyFile);
      assert.notEqual(sanitized, null);
      assert.notEqual(sanitized, 'unsupported');
      const merged = mergeHistoryFiles(legacyFile, legacyFile);
      assert.lengthOf(merged.merged.conversations, 1);
      assert.equal(merged.merged.conversations[0].checkpoint?.summary, 'Old summary');

      // Both Claude Code and Antigravity protocols accept v7 FilePart and legacy ImagePart and ignore reasoning-file.
      const mixedMessages: any[] = [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Compare' },
            { type: 'file', data: 'data:image/png;base64,iVBORw0KGgo/AAA=', mediaType: 'image/png' },
            { type: 'image', image: 'data:image/jpeg;base64,YQ==' },
          ],
        },
        {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'thinking' },
            { type: 'reasoning-file', data: 'abc', mediaType: 'image/png' },
            { type: 'text', text: 'Compared.' },
          ],
        },
      ];
      const claudePayload = JSON.parse(buildClaudeInput(mixedMessages));
      const claudeImages = claudePayload.message.content.filter((b: any) => b.type === 'image');
      assert.lengthOf(claudeImages, 2);
      assert.equal(claudeImages[0].source.data, 'iVBORw0KGgo/AAA=');
      assert.equal(claudeImages[1].source.media_type, 'image/jpeg');

      const agyBlocks = buildAgyPrompt(mixedMessages);
      const agyImages = agyBlocks.filter((b) => b.type === 'image');
      assert.lengthOf(agyImages, 2);
      assert.equal((agyImages[0] as any).data, 'iVBORw0KGgo/AAA=');

      // Local file paths inside v7 file parts remain blocked.
      assert.throws(() => buildClaudeInput([{ role: 'user', content: [{ type: 'file', data: '/etc/passwd', mediaType: 'image/png' }] }]));
      assert.throws(() => buildAgyPrompt([{ role: 'user', content: [{ type: 'file', data: 'file:///etc/passwd', mediaType: 'image/png' }] }]));
    });

    it('persists prepareStep message pruning across subsequent Agent steps without duplicating instructions or re-compacting', async function () {
      const session = createHeadlessSession('prep-step-persist', 'article');
      session.chatMode = 'agent';
      const currentUser: ModelMessage = { role: 'user', content: 'Inspect page 1, then run two follow-up checks' };
      session.pending = { abortController: new AbortController(), userMessage: currentUser as any };
      const token = session.ensureRequestToken();

      const seenPrompts: any[] = [];
      let stepNum = 0;
      const echoTool = tool({
        description: 'Echo',
        inputSchema: asSchema(z.object({ n: z.number() })),
        execute: async ({ n }) =>
          n === 1 ? { itemId: 42, pageNumber: 1, text: 'STEP1_HUGE:' + 'Z'.repeat(45000) } : { itemId: 42, pageNumber: n, text: `small step ${n}` },
      });

      const model = new MockLanguageModelV4({
        doStream: async (options) => {
          seenPrompts.push(options.prompt);
          stepNum++;
          if (stepNum <= 3) {
            return {
              stream: simulateReadableStream({
                chunks: [
                  { type: 'stream-start', warnings: [] },
                  { type: 'tool-call', toolCallId: `echo_${stepNum}`, toolName: 'echo', input: JSON.stringify({ n: stepNum }) },
                  { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: v4Usage(120, 15) },
                ],
              }),
            };
          }
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: 'fin' },
                { type: 'text-delta', id: 'fin', delta: 'All steps done.' },
                { type: 'text-end', id: 'fin' },
                { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(150, 10) },
              ],
            }),
          };
        },
      });

      const outcome = await executeAgentTurn({
        model,
        selection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [{ role: 'system', content: 'Unique Agent Instructions' }, currentUser],
        session,
        token,
        tools: { echo: echoTool },
        toolsContext: createAgentToolsContext(session, { imageSupport: false }),
        providerOptions: {},
        contextLimit: 12000,
        onEnd: () => {},
        onError: ({ error }) => {
          throw new Error(`Unexpected error: ${error}`);
        },
      });

      assert.isFalse(outcome.failed);
      assert.equal(stepNum, 4, 'should execute 4 model calls (3 tool steps + final answer) without spurious summarization');
      // Step 2 sees Step 1's most recent tool output intact; Steps 3 & 4 both see Step 1 pruned by prepareStep.
      assert.include(JSON.stringify(seenPrompts[1]), 'Z'.repeat(5000), 'most recent tool output stays intact on step 2');
      assert.notInclude(JSON.stringify(seenPrompts[2]), 'Z'.repeat(5000), 'prepareStep prunes step 1 output before step 3');
      assert.notInclude(JSON.stringify(seenPrompts[3]), 'Z'.repeat(5000), 'pruned step 1 output persists to step 4');
      assert.include(JSON.stringify(seenPrompts[3]), '"itemId":42', 'provenance itemId preserved after pruning');
      assert.notInclude(JSON.stringify(session.conversationHistory), 'Z'.repeat(5000), 'committed context keeps the pruned result');
      assert.include(JSON.stringify(outcome.responseMessages), 'Z'.repeat(5000), 'SDK responses remain intact');
      for (const prompt of seenPrompts) {
        const systemMsgs = prompt.filter((m: any) => m.role === 'system');
        assert.equal(systemMsgs.length, 1, 'system instructions must never stack across steps');
        assert.equal(systemMsgs[0].content, 'Unique Agent Instructions');
      }
    });
  });

  describe('translation (structured Output.object + partialOutputStream, fallback, Qwen-MT, malformed/incomplete)', function () {
    it('cancels a stalled translation branch when its sibling fails', async function () {
      for (const failEvents of [true, false]) {
        const session = createHeadlessSession('failed-branch', 'translation');
        session.pending = { abortController: new AbortController() };
        const failure = new Error('branch failed');
        const broken = new ReadableStream({
          start(controller) {
            controller.error(failure);
          },
        });
        let cancelled = false;
        const stalled = new ReadableStream({
          cancel() {
            cancelled = true;
          },
        });
        let caught;
        try {
          await consumeTranslationStream(
            { stream: failEvents ? broken : stalled, partialOutputStream: failEvents ? stalled : broken },
            {
              model: new MockLanguageModelV4(),
              modelSelection: { providerId: 'openai', modelId: 'fixture' },
              messages: [],
              session,
              providerOptions: {},
              strict: false,
              selectedText: 'source',
            },
            true
          );
        } catch (error) {
          caught = error;
        }
        assert.strictEqual(caught, failure);
        assert.isTrue(cancelled);
      }
    });

    it('streams reasoning and structured partialOutputStream concurrently in a single model call and validates final output', async function () {
      const session = createHeadlessSession('tr-structured', 'translation');
      session.pending = { abortController: new AbortController() };
      const wireJson = JSON.stringify({
        textType: 'word',
        originalText: 'ephemeral',
        translatedText: '短暂的',
        pronunciation: '/ɪˈfem.ər.əl/',
        pos: 'adj.',
        explanation: '持续时间很短',
        fullForm: '',
        otherMeanings: [{ pos: 'n.', translatedText: ['短命事物'] }],
      });

      const model = new MockLanguageModelV4({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'reasoning-start', id: 'r1' },
              { type: 'reasoning-delta', id: 'r1', delta: 'Check lexical sense.' },
              { type: 'reasoning-end', id: 'r1' },
              { type: 'text-start', id: 't1' },
              { type: 'text-delta', id: 't1', delta: wireJson.slice(0, 48) },
              { type: 'text-delta', id: 't1', delta: wireJson.slice(48) },
              { type: 'text-end', id: 't1' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(60, 45, { reasoning: 15 }) },
            ],
          }),
        }),
      });

      const results: any[] = [];
      const ends: any[] = [];
      const final = await executeTranslationTurn({
        model,
        modelSelection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [
          { role: 'system', content: 'You are a dedicated translation engine.' },
          { role: 'user', content: 'Translate ephemeral to zh-CN' },
        ],
        session,
        request: { selectedText: 'ephemeral', targetLanguage: 'zh-CN' },
        onResult: (_s, out) => results.push(out),
        onEnd: (_s, usage, aborted) => ends.push({ usage, aborted }),
      });

      assert.lengthOf(model.doStreamCalls, 1, 'must not call model twice for reasoning + partialOutputStream');
      assert.equal(model.doStreamCalls[0].responseFormat?.type, 'json');
      assert.equal(final.textType, 'word');
      assert.equal(final.originalText, 'ephemeral');
      assert.equal(final.targetLanguage, 'zh-CN');
      assert.equal(final.translatedText, '短暂的');
      assert.equal((final as any).pos, 'adj.');
      assert.equal((final as any).pronunciation, '/ɪˈfem.ər.əl/');
      assert.equal(ends[0].usage.reasoningTokens, 15);
      assert.lengthOf(results, 1);
    });

    it('falls back to JSON-text streaming and caches unsupported response_format models', async function () {
      const session = createHeadlessSession('tr-fallback', 'translation');
      session.pending = { abortController: new AbortController() };
      const formats: Array<string | undefined> = [];

      const model = new MockLanguageModelV4({
        doStream: async (options) => {
          formats.push(options.responseFormat?.type);
          if (options.responseFormat?.type === 'json') {
            throw new APICallError({
              message: 'response_format json_schema is not supported by this model',
              url: 'https://example.invalid/v1/chat/completions',
              requestBodyValues: {},
              statusCode: 400,
              isRetryable: false,
            });
          }
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: 't1' },
                { type: 'text-delta', id: 't1', delta: '```json\n{"textType":"text","translatedText":"已回退译文"}\n```' },
                { type: 'text-end', id: 't1' },
                { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(30, 20) },
              ],
            }),
          };
        },
      });

      const selection = { providerId: 'custom-compat', modelId: 'no-json-schema-model' };
      const first = await executeTranslationTurn({
        model,
        modelSelection: selection,
        messages: [{ role: 'user', content: 'Translate hello' }],
        session,
        request: { selectedText: 'hello', targetLanguage: 'zh-CN' },
        onResult: () => {},
        onEnd: () => {},
      });
      assert.equal(first.translatedText, '已回退译文');
      assert.deepEqual(formats, ['json', undefined]);

      // Second request hits the cached fallback directly without trying json response_format again.
      session.pending = { abortController: new AbortController() };
      await executeTranslationTurn({
        model,
        modelSelection: selection,
        messages: [{ role: 'user', content: 'Translate hello again' }],
        session,
        request: { selectedText: 'hello', targetLanguage: 'zh-CN' },
        onResult: () => {},
        onEnd: () => {},
      });
      assert.deepEqual(formats, ['json', undefined, undefined]);
    });

    it('cancels translation during final SDK delivery without publishing a result or history', async function () {
      const session = createHeadlessSession('translation-drain', 'translation');
      const controller = new AbortController();
      session.pending = { abortController: controller };
      const model = new MockLanguageModelV4({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 't' },
              { type: 'text-delta', id: 't', delta: '译文' },
              { type: 'text-end', id: 't' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(10, 5) },
            ],
          }),
        }),
      });
      const events: string[] = [];
      let caught: unknown;
      try {
        await executeTranslationTurn({
          model,
          modelSelection: { providerId: 'alibaba-cn', modelId: 'qwen-mt-plus' },
          messages: [],
          session,
          request: { selectedText: 'source', targetLanguage: 'zh-CN' },
          onSnapshot(snapshot) {
            if (snapshot.complete) controller.abort();
          },
          onResult() {
            events.push('result');
          },
          onEnd(_session, _usage, aborted) {
            events.push(aborted ? 'cancelled' : 'done');
          },
        });
      } catch (error) {
        caught = error;
      }
      assert.equal((caught as Error)?.name, 'AbortError');
      assert.deepEqual(events, ['cancelled']);
      assert.isEmpty(session.conversationHistory);
    });

    it('routes Qwen-MT as user-only plain text with cumulative chunk detection and recovers from malformed/incomplete outputs', async function () {
      const qwenSession = createHeadlessSession('tr-qwen-mt', 'translation');
      qwenSession.pending = { abortController: new AbortController() };
      const qwenModel = new MockLanguageModelV4({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 'q1' },
              { type: 'text-delta', id: 'q1', delta: '量子' },
              { type: 'text-delta', id: 'q1', delta: '量子力学' },
              { type: 'text-end', id: 'q1' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(20, 10) },
            ],
          }),
        }),
      });

      const qwenResult = await executeTranslationTurn({
        model: qwenModel,
        modelSelection: { providerId: 'alibaba-cn', modelId: 'qwen-mt-plus' },
        messages: [
          { role: 'system', content: 'Should not be sent' },
          { role: 'user', content: 'Quantum mechanics' },
        ],
        session: qwenSession,
        request: { selectedText: 'Quantum mechanics', targetLanguage: 'zh-CN' },
        onResult: () => {},
        onEnd: () => {},
      });
      assert.equal(qwenResult.translatedText, '量子力学');
      assert.lengthOf(qwenModel.doStreamCalls[0].prompt, 1);
      assert.equal(qwenModel.doStreamCalls[0].prompt[0].role, 'user');

      // Malformed / truncated JSON recovers translatedText via strict retry / partial fallback without leaking raw JSON.
      const brokenSession = createHeadlessSession('tr-broken', 'translation');
      brokenSession.pending = { abortController: new AbortController() };
      let tries = 0;
      const brokenModel = new MockLanguageModelV4({
        doStream: async () => {
          tries++;
          return {
            stream: simulateReadableStream({
              chunks: [
                { type: 'stream-start', warnings: [] },
                { type: 'text-start', id: `b${tries}` },
                {
                  type: 'text-delta',
                  id: `b${tries}`,
                  delta: tries === 1 ? '{"textType":"word","translatedText":"恢复释义"' : '{"textType":"text","translatedText":"完整重试译文"}',
                },
                { type: 'text-end', id: `b${tries}` },
                { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(25, 15) },
              ],
            }),
          };
        },
      });

      const recovered = await executeTranslationTurn({
        model: brokenModel,
        modelSelection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [{ role: 'user', content: 'Translate' }],
        session: brokenSession,
        request: { selectedText: 'recover', targetLanguage: 'zh-CN' },
        onResult: () => {},
        onEnd: () => {},
      });
      assert.equal(tries, 2);
      assert.equal(recovered.translatedText, '完整重试译文');

      // Mid-stream cancellation while both reasoning (result.stream) and partialOutputStream are active cancels cleanly without hang.
      const cancelSession = createHeadlessSession('tr-cancel', 'translation');
      const cancelController = new AbortController();
      cancelSession.pending = { abortController: cancelController };
      let cancelCalls = 0;
      const slowCancelModel = new MockLanguageModelV4({
        doStream: async () => {
          cancelCalls++;
          return {
            stream: new ReadableStream({
              start(streamController) {
                streamController.enqueue({ type: 'stream-start', warnings: [] });
                streamController.enqueue({ type: 'reasoning-start', id: 'rc1' });
                streamController.enqueue({ type: 'reasoning-delta', id: 'rc1', delta: 'Thinking before abort...' });
                streamController.enqueue({ type: 'text-start', id: 'tc1' });
                streamController.enqueue({ type: 'text-delta', id: 'tc1', delta: '{"textType":"text","translatedText":"半截译文' });
                // Abort while stream is still open so both stream & partialOutputStream branches must cancel together.
                setTimeout(() => cancelController.abort(), 15);
              },
            }),
          };
        },
      });
      let endAborted: boolean | undefined;
      let threwAbort = false;
      try {
        await executeTranslationTurn({
          model: slowCancelModel,
          modelSelection: { providerId: 'openai', modelId: 'gpt-5' },
          messages: [{ role: 'user', content: 'Translate' }],
          session: cancelSession,
          request: { selectedText: 'cancel me', targetLanguage: 'zh-CN' },
          onResult: () => {},
          onEnd: (_s, _u, aborted) => {
            endAborted = aborted;
          },
        });
      } catch (error: any) {
        threwAbort = classifyLLMError(error, cancelController.signal).kind === 'aborted';
      }
      assert.equal(cancelCalls, 1);
      assert.isTrue(threwAbort || endAborted === true, 'cancelled dual-stream translation must abort cleanly');
    });
  });

  describe('simulated providers (reasoning, system prompt, v7 file format, endpoints) and SDK error classification', function () {
    function capturingFetch(capture: { url?: string; headers?: Record<string, string>; body?: any }) {
      const err = new Error('CAPTURED_REQUEST');
      const fakeFetch: typeof fetch = async (input: any, init?: RequestInit) => {
        capture.url = typeof input === 'string' ? input : input.url;
        const headers: Record<string, string> = {};
        if (init?.headers) {
          for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
            headers[k.toLowerCase()] = v;
          }
        }
        capture.headers = headers;
        capture.body = typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body;
        throw err;
      };
      return fakeFetch;
    }

    async function captureRequestBody(params: {
      npm: string;
      providerId: string;
      modelId: string;
      providerEnv: Record<string, string>;
      baseUrl?: string;
      effort: 'none' | 'low' | 'medium' | 'high' | 'xhigh';
      withFile?: boolean;
      withCache?: boolean;
    }) {
      const captured: { url?: string; headers?: Record<string, string>; body?: any } = {};
      const model = await createProvider(params.npm, {
        providerId: params.providerId,
        modelId: params.modelId,
        providerEnv: params.providerEnv,
        baseUrl: params.baseUrl,
        supportsStructuredOutputs: true,
        fetch: capturingFetch(captured),
      });
      const fakeSession = params.withCache ? createHeadlessSession('cache-sess', 'article') : undefined;
      const settings = buildRequestSettings({ providerId: params.providerId, modelId: params.modelId }, params.effort, fakeSession);
      const rawMessages: ModelMessage[] = [
        { role: 'system', content: 'Stable system instructions.' },
        params.withFile
          ? {
              role: 'user',
              content: [
                { type: 'text', text: 'Describe this figure.' },
                { type: 'file', data: 'data:image/png;base64,iVBORw0KGgo=', mediaType: 'image/png' },
              ],
            }
          : { role: 'user', content: 'Hello provider.' },
      ];
      const promptTransport = buildPromptTransportOptions(rawMessages, params.npm);
      try {
        const res = streamText({
          model,
          ...promptTransport,
          ...(settings.reasoning !== undefined ? { reasoning: settings.reasoning } : {}),
          providerOptions: settings.providerOptions,
          maxRetries: 0,
          onError: () => {},
        });
        for await (const _part of res.stream) {
          // Will throw CAPTURED_REQUEST before streaming.
        }
      } catch {
        // Expected capture abort.
      }
      return captured;
    }

    it('sends expected v7 endpoints, reasoning, system instructions, prompt cache, and file parts across providers', async function () {
      // 1. OpenAI: /responses + reasoning.effort + auto reasoning.summary='detailed' + prompt_cache_key + v7 file part
      const openai = await captureRequestBody({
        npm: '@ai-sdk/openai',
        providerId: 'openai',
        modelId: 'gpt-5',
        providerEnv: { OPENAI_API_KEY: 'sk-test-openai' },
        effort: 'high',
        withFile: true,
        withCache: true,
      });
      assert.include(openai.url!, 'https://api.openai.com/v1/responses');
      assert.equal(openai.body.reasoning?.effort, 'high');
      assert.equal(openai.body.reasoning?.summary, 'detailed');
      assert.equal(openai.body.prompt_cache_key, 'cache-sess:openai:gpt-5');
      assert.include(JSON.stringify(openai.body.input), 'Stable system instructions.');
      assert.include(JSON.stringify(openai.body.input), 'data:image/png;base64,iVBORw0KGgo=');

      // 2. xAI v5: /responses default endpoint + reasoning.effort
      const xai = await captureRequestBody({
        npm: '@ai-sdk/xai',
        providerId: 'xai',
        modelId: 'grok-3-mini',
        providerEnv: { XAI_API_KEY: 'xai-test-key' },
        effort: 'high',
      });
      assert.include(xai.url!, 'https://api.x.ai/v1/responses');
      assert.equal(xai.body.reasoning?.effort, 'high');

      // 3. Anthropic v4: /messages + adaptive/budget thinking from top-level reasoning + cache_control
      const anthropic = await captureRequestBody({
        npm: '@ai-sdk/anthropic',
        providerId: 'anthropic',
        modelId: 'claude-sonnet-4-6',
        providerEnv: { ANTHROPIC_API_KEY: 'sk-ant-test' },
        effort: 'high',
        withCache: true,
      });
      assert.include(anthropic.url!, '/messages');
      assert.equal(anthropic.body.thinking?.type, 'adaptive');
      assert.equal(anthropic.body.output_config?.effort, 'high');
      assert.deepEqual(anthropic.body.cache_control, { type: 'ephemeral' });

      // 4. Google v4: Gemini 3 thinkingLevel + includeThoughts=true (no budget conflict)
      const google = await captureRequestBody({
        npm: '@ai-sdk/google',
        providerId: 'google',
        modelId: 'gemini-3-pro-preview',
        providerEnv: { GEMINI_API_KEY: 'AIzaTestFakeKey1234567890' },
        effort: 'high',
      });
      assert.equal(google.body.generationConfig?.thinkingConfig?.thinkingLevel, 'high');
      assert.equal(google.body.generationConfig?.thinkingConfig?.includeThoughts, true);
      assert.isUndefined(google.body.generationConfig?.thinkingConfig?.thinkingBudget);

      // 5. Google Vertex v5: Vertex endpoint + apiKey auth + thinkingConfig
      const vertex = await captureRequestBody({
        npm: '@ai-sdk/google-vertex',
        providerId: 'google-vertex',
        modelId: 'gemini-2.5-flash',
        providerEnv: { GOOGLE_VERTEX_PROJECT: 'demo-proj', GOOGLE_VERTEX_LOCATION: 'us-central1', GOOGLE_VERTEX_API_KEY: 'vertex-key' },
        effort: 'low',
      });
      assert.include(vertex.url!, 'aiplatform.googleapis.com');
      assert.equal(vertex.body.generationConfig?.thinkingConfig?.includeThoughts, true);
      assert.isNumber(vertex.body.generationConfig?.thinkingConfig?.thinkingBudget);

      // 6. Azure v4: resourceName + api-key header + Responses URL
      const azure = await captureRequestBody({
        npm: '@ai-sdk/azure',
        providerId: 'azure',
        modelId: 'gpt-5',
        providerEnv: { AZURE_RESOURCE_NAME: 'my-resource', AZURE_API_KEY: 'azure-secret' },
        effort: 'medium',
      });
      assert.include(azure.url!, 'https://my-resource.openai.azure.com/openai/v1/responses');
      assert.equal(azure.headers?.['api-key'], 'azure-secret');

      // 7. Amazon Bedrock v5: Bearer token auth + Bedrock Converse endpoint
      const bedrock = await captureRequestBody({
        npm: '@ai-sdk/amazon-bedrock',
        providerId: 'amazon-bedrock',
        modelId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
        providerEnv: { AWS_REGION: 'us-east-1', AWS_BEARER_TOKEN_BEDROCK: 'bedrock-bearer' },
        effort: 'medium',
      });
      assert.include(bedrock.url!, 'bedrock-runtime.us-east-1.amazonaws.com');
      assert.equal(bedrock.headers?.authorization, 'Bearer bedrock-bearer');

      // 8. OpenRouter v3: /chat/completions + reasoning.effort via providerOptions.openrouter + include_usage
      const openrouter = await captureRequestBody({
        npm: '@openrouter/ai-sdk-provider',
        providerId: 'openrouter',
        modelId: 'openai/gpt-5',
        providerEnv: { OPENROUTER_API_KEY: 'or-test-key' },
        baseUrl: 'https://openrouter.ai/api/v1',
        effort: 'high',
      });
      assert.include(openrouter.url!, 'https://openrouter.ai/api/v1/chat/completions');
      assert.deepEqual(openrouter.body.reasoning, { effort: 'high' });
      assert.deepEqual(openrouter.body.stream_options, { include_usage: true });

      // 9. OpenAI-compatible (Alibaba domestic + custom base URL): trusted system message + enable_thinking without conflicting reasoning_effort
      const alibaba = await captureRequestBody({
        npm: '@ai-sdk/openai-compatible',
        providerId: 'alibaba-cn',
        modelId: 'qwen-plus',
        providerEnv: { DASHSCOPE_API_KEY: 'sk-dashscope' },
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        effort: 'high',
      });
      assert.include(alibaba.url!, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions');
      assert.equal(alibaba.body.messages[0].role, 'system');
      assert.equal(alibaba.body.messages[0].content, 'Stable system instructions.');
      assert.strictEqual(alibaba.body.enable_thinking, true);
      assert.isUndefined(alibaba.body.reasoning_effort);
    });

    it('classifies SDK errors, redacts secrets, and keeps ask_user / read / add_paper free from forced tool timeouts', function () {
      const api401 = new APICallError({
        message: 'Invalid auth Bearer secret-token-123 sk-1234567890abcdef',
        url: 'https://api.example.invalid',
        requestBodyValues: {},
        statusCode: 401,
        isRetryable: false,
      });
      const auth = classifyLLMError(api401);
      assert.equal(auth.kind, 'auth');
      assert.equal(auth.statusCode, 401);
      assert.notInclude(auth.message, 'secret-token-123');
      assert.notInclude(auth.message, 'sk-1234567890abcdef');

      const rateLimitApiErr = new APICallError({
        message: 'Too many requests',
        url: 'https://api.example.invalid',
        requestBodyValues: {},
        statusCode: 429,
        isRetryable: true,
      });
      const rateLimit = classifyLLMError(
        new RetryError({
          message: 'Failed after 2 retries',
          reason: 'maxRetriesExceeded',
          errors: [rateLimitApiErr],
        })
      );
      assert.equal(rateLimit.kind, 'rate-limit');
      assert.isTrue(rateLimit.retryable);

      assert.equal(classifyLLMError(new LoadAPIKeyError({ message: 'Missing key' })).kind, 'auth');
      assert.equal(classifyLLMError(new NoOutputGeneratedError()).kind, 'empty-output');
      assert.equal(classifyLLMError(new TypeValidationError({ value: {}, cause: new Error('bad') })).kind, 'invalid-format');
      assert.equal(classifyLLMError(new DOMException('Timed out', 'TimeoutError')).kind, 'timeout');
      const ac = new AbortController();
      ac.abort();
      assert.equal(classifyLLMError(new DOMException('Cancelled', 'AbortError'), ac.signal).kind, 'aborted');

      // Timeouts separate network waiting/chunking from interactive tools.
      const agentTimeout = buildTimeoutConfig({ kind: 'agent', effort: 'high' }) as any;
      assert.isUndefined(agentTimeout.totalMs);
      assert.isUndefined(agentTimeout.stepMs);
      assert.isUndefined(agentTimeout.toolMs);
      assert.isNumber(agentTimeout.firstChunkMs);
      assert.isNumber(agentTimeout.chunkMs);
      assert.isUndefined(agentTimeout.tools.ask_userMs);
      assert.isUndefined(agentTimeout.tools.readMs);
      assert.isUndefined(agentTimeout.tools.add_paperMs);
      assert.isNumber(agentTimeout.tools.search_papersMs);

      // Verify reasoning matrix never sends conflicting fields for Zhipu or non-reasoning OpenAI-compatible none.
      const zhipu = resolveReasoningConfig({ providerId: 'zhipuai', modelId: 'glm-4.5' }, 'high');
      assert.isUndefined(zhipu.reasoning);
      assert.deepEqual(zhipu.providerOptions.zhipuai, { thinking: { type: 'adaptive' } });
      const customNone = resolveReasoningConfig({ providerId: 'my-vllm', modelId: 'llama-3' }, 'none');
      assert.isUndefined(customNone.reasoning);
      assert.deepEqual(customNone.providerOptions, {});
    });
  });

  describe('historical conversation activation', function () {
    const turns = [
      { id: 't1', createdAt: 100, userText: 'First', assistantMarkdown: 'First answer' },
      { id: 't2', createdAt: 200, referenceText: 'Selected text', assistantMarkdown: 'Second answer' },
    ];
    function restore(version: number, overrides: object) {
      const file = sanitizeHistoryFile({
        version,
        activeByScope: {},
        conversations: [
          {
            id: 'old',
            kind: 'global-agent',
            scope: 'global-agent',
            favorite: true,
            title: 'Old',
            createdAt: 100,
            lastMessageAt: 200,
            turns,
            ...overrides,
          },
        ],
      });
      if (!file || file === 'unsupported') throw new Error('History rejected');
      const manager = new ChatManager('legacy-tab');
      (manager.historyStore as any).readOnly = true;
      manager.historyStore.upsert(file.conversations[0]);
      const session = createHeadlessSession('legacy-reopen', 'global-agent');
      manager.sessionsMap.set(session.id, session);
      assert.isTrue(manager.activateConversation(session, 'old'));
      assert.lengthOf(session.persistedTurns, 2);
      assert.isTrue(session.favorite);
      return session.conversationHistory;
    }

    afterEach(function () {
      chatStreamStore.deleteSession('legacy-reopen');
    });

    it('recovers v1 turns without context and respects later source changes', function () {
      assert.deepEqual(
        restore(1, {}).map((m) => m.content),
        ['First', 'First answer', 'Selected text', 'Second answer']
      );
      assert.deepEqual(
        restore(1, { turns: [turns[0], { ...turns[1], sourceLabel: 'New document' }] }).map((m) => m.content),
        ['Selected text', 'Second answer']
      );
    });

    it('sends old questions, their selections and replies to the SDK exactly once on continuation', async function () {
      const messages = restore(1, { turns: [turns[0], { ...turns[1], userText: 'Explain this' }] });
      const model = new MockLanguageModelV4({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: 'stream-start', warnings: [] },
              { type: 'text-start', id: 'reply' },
              { type: 'text-delta', id: 'reply', delta: 'Continued' },
              { type: 'text-end', id: 'reply' },
              { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: v4Usage(100, 10) },
            ],
          }),
        }),
      });
      const result = streamText({ model, messages: [...messages, { role: 'user', content: 'Follow-up' }], maxRetries: 0 });
      assert.equal(await result.text, 'Continued');
      assert.lengthOf(model.doStreamCalls, 1);
      const prompt = model.doStreamCalls[0].prompt;
      assert.deepEqual(
        prompt.map((m) => m.role),
        ['user', 'assistant', 'user', 'assistant', 'user']
      );
      assert.deepEqual(
        prompt.map((m) => (typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? p.text : '')).join(''))),
        ['First', 'First answer', '<selection>\nSelected text\n</selection>\n\nExplain this', 'Second answer', 'Follow-up']
      );
    });

    it('replays only the unsummarized tail and never duplicates the checkpoint', function () {
      const checkpoint = { summary: 'Older summary', createdAt: 150, coveredThroughTurnId: 't1', recentTail: [] };
      const messages = restore(2, { checkpoint });
      assert.equal(extractCheckpointSummary(messages[0]), 'Older summary');
      assert.deepEqual(
        messages.slice(1).map((m) => m.content),
        ['Selected text', 'Second answer']
      );
      assert.lengthOf(restore(2, { checkpoint: { ...checkpoint, coveredThroughTurnId: 'pruned' } }), 1);
      assert.deepEqual(restore(2, { checkpoint: { ...checkpoint, recentTail: messages } }), messages);
    });

    it('keeps valid legacy media but strips incompatible tool results from model input', function () {
      const media = { role: 'user', content: [{ type: 'image', image: 'data:image/png;base64,YQ==' }] };
      assert.deepEqual(restore(1, { contextMessages: [media] }), [media]);
      const contextMessages = [
        { role: 'user', content: 'Original prompt' },
        { role: 'tool', content: [{ type: 'tool-result', toolName: 'old', toolCallId: 'c', result: 'internal' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'Reply' }] },
      ];
      assert.deepEqual(
        restore(1, { contextMessages }).map((m) => m.content),
        ['Original prompt', 'Reply']
      );
    });
  });

  describe('WebDAV transcript updates', function () {
    const first = { id: 'a', assistantMarkdown: 'initial', createdAt: 1 };
    const second = { id: 'b', assistantMarkdown: 'remote', createdAt: 2 };
    function setupSync() {
      const manager = new ChatManager('review-tab');
      // Exercise the real merge logic without scheduling profile writes.
      (manager.historyStore as any).readOnly = true;
      const session = createHeadlessSession('review-sync', 'global-agent');
      session.conversationId = 'same';
      session.conversationLastMessageAt = 1;
      session.persistedTurns = [first];
      manager.sessionsMap.set(session.id, session);
      const store = manager.streamStore;
      store.hydratePersistedTurns(session.id, 'same', [first], true);
      const initial = {
        id: 'same',
        kind: 'global-agent' as const,
        scope: 'global-agent' as const,
        favorite: false,
        title: 'Original',
        createdAt: 1,
        turns: [first],
        lastMessageAt: 1,
        contextMessages: [],
      };
      manager.historyStore.upsert(initial);
      function sync(turns = [first, second]) {
        manager.applyRemoteHistoryMerge({
          version: 2,
          activeByScope: { 'global-agent': 'same' },
          conversations: [{ ...initial, title: 'Renamed', favorite: true, updatedAt: 3, turns, lastMessageAt: turns.at(-1)!.createdAt }],
        });
      }
      return { session, store, sync };
    }

    afterEach(function () {
      chatStreamStore.deleteSession('review-sync');
    });

    it('refreshes idle subscribers after a merge into the same conversation', function () {
      const { session, store, sync } = setupSync();
      const lengths: number[] = [];
      const unsubscribe = store.subscribe(session.id, (state) => lengths.push(state.entries.length));
      try {
        sync();
        sync();
        assert.deepEqual(lengths, [1, 2]);
        assert.lengthOf(session.persistedTurns, 2);
        assert.equal(store.getLatestAssistantSnapshot(session.id)?.answerMarkdown, 'remote');
      } finally {
        unsubscribe();
      }
    });

    it('preserves the local transcript on title and favorite changes', function () {
      const { session, store, sync } = setupSync();
      const entries = store.getState(session.id).entries;
      sync([first]);
      assert.equal(session.conversationTitle, 'Renamed');
      assert.isTrue(session.favorite);
      assert.strictEqual(store.getState(session.id).entries, entries);
    });

    it('keeps the active question and accepts later chunks when remote turns arrive mid-stream', function () {
      const { session, store, sync } = setupSync();
      const { messageId, snapshot } = store.startAssistantTurn({
        sessionId: session.id,
        conversationId: 'same',
        requestId: 1,
        backend: 'api',
        userBubble: { text: 'local' },
      });
      session.pending = { abortController: new AbortController(), requestId: 1, messageId };
      const localQuestion = store.getState(session.id).entries.at(-2);
      sync();
      const state = store.getState(session.id);
      assert.isTrue(state.streaming);
      assert.deepEqual(
        state.entries.map((entry) => entry.id),
        ['saved:a', 'saved:b', localQuestion?.id, messageId]
      );
      assert.isTrue(store.updateAssistantSnapshot(session.id, 1, { ...snapshot, revision: 1, answerMarkdown: 'continued', complete: true }));
      assert.equal(store.getLatestAssistantSnapshot(session.id)?.answerMarkdown, 'continued');
      assert.isFalse(store.getState(session.id).streaming);
    });
  });

  describe('Agent tool recovery and committed context', function () {
    async function runLookupAgent(scenario: 'recovery' | 'compaction') {
      const session = createHeadlessSession('review-' + scenario);
      const user = { role: 'user' as const, content: 'Check the evidence' };
      session.pending = { abortController: new AbortController(), userMessage: user };
      const token = session.ensureRequestToken();
      let calls = 0;
      let summaries = 0;
      const tools = {
        lookup: tool({
          inputSchema: asSchema(z.object({})),
          execute: async () => {
            if (scenario === 'recovery') throw new Error('not found, token=fixture-sensitive-value');
            return 'lookup-' + calls + '-' + 'x'.repeat(28000);
          },
        }),
      };
      const model = new MockLanguageModelV4({
        doStream: async (opts) => {
          const isSummary = JSON.stringify(opts.prompt).includes('Create a faithful context checkpoint');
          if (isSummary) summaries++;
          else calls++;
          const isTool = !isSummary && calls <= (scenario === 'recovery' ? 1 : 3);
          const chunks: any[] = [{ type: 'stream-start', warnings: [] }];
          if (isTool) chunks.push({ type: 'tool-call', toolCallId: 't' + calls, toolName: 'lookup', input: '{}' });
          else
            chunks.push(
              { type: 'text-start', id: 'txt-0' },
              { type: 'text-delta', id: 'txt-0', delta: isSummary ? 'summary' : 'final' },
              { type: 'text-end', id: 'txt-0' }
            );
          chunks.push({ type: 'finish', finishReason: { unified: isTool ? 'tool-calls' : 'stop', raw: 'stop' }, usage: v4Usage(100, 10) });
          return { stream: simulateReadableStream({ chunks }) };
        },
      });
      const outcome = await executeAgentTurn({
        model,
        selection: { providerId: 'openai', modelId: 'gpt-5' },
        messages: [user],
        session,
        token,
        tools,
        toolsContext: createAgentToolsContext(session, { imageSupport: false }),
        providerOptions: {},
        contextLimit: scenario === 'compaction' ? 11000 : 100000,
      });
      return { outcome, session, summaries, model };
    }

    it('commits a successful answer after a recoverable local tool error', async function () {
      const { outcome, session } = await runLookupAgent('recovery');
      const toolError = outcome.snapshot?.message.parts.find((part) => 'state' in part && part.state === 'output-error');
      assert.isDefined(toolError);
      assert.include(JSON.stringify(toolError), 'not found');
      assert.notInclude(JSON.stringify(toolError), 'fixture-sensitive-value');
      assert.isUndefined(outcome.snapshot?.error);
      assert.equal(outcome.finalText, 'final');
      assert.isFalse(outcome.failed);
      assert.deepEqual(
        session.conversationHistory.map((m) => m.role),
        ['user', 'assistant', 'tool', 'assistant']
      );
    });

    it('keeps summarized tool exchanges out of the committed model context', async function () {
      const { outcome, session, summaries, model } = await runLookupAgent('compaction');
      assert.isFalse(outcome.failed);
      assert.isAbove(summaries, 0);
      const finalPrompt = JSON.stringify(model.doStreamCalls.at(-1)!.prompt);
      assert.notInclude(finalPrompt, 'lookup-1-');
      assert.include(finalPrompt, 'lookup-3-');
      const committed = JSON.stringify(session.conversationHistory);
      assert.include(committed, 'lookup-3-');
      assert.deepEqual(
        session.conversationHistory.map((message) => message.role),
        ['assistant', 'user', 'assistant', 'tool', 'assistant']
      );
      assert.isTrue(isCheckpointMessage(session.conversationHistory[0]));
      assert.include(JSON.stringify(outcome.responseMessages), 'lookup-1-');
      assert.isFalse(committed.includes('lookup-1-'), 'the first tool result was summarized and must not be reintroduced');
    });
  });
});
