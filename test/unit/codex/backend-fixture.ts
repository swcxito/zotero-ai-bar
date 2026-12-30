import { createTurnFinisher } from '../../../src/modules/turnLifecycle';
import { z } from 'zod';
import { CodexRpc } from '../../../src/modules/codex/protocol';
import { createUnifiedStreamRunner } from '../../../src/modules/uiMessageStream';
import type { ChatBackendKind, ChatMessageSnapshot, ChatUIMessageChunk } from '../../../src/types/chatUIMessage';

export const state: any = { errors: [], ends: [], updates: [], calls: [], outputs: [], reasoning: [], events: [], writes: 0 };

export function onTokenUsageUpdateV2(session: any, usage: any) {
  session.lastUsage = usage;
}

export function beginTurnDisplay(session: any, backend: ChatBackendKind, token?: any) {
  const requestId = token?.requestId ?? session.pending?.requestId ?? 1;
  const messageId = `msg:${session.id}:${requestId}`;
  let lastAnswer = '';
  const runner = createUnifiedStreamRunner({
    sessionId: session.id,
    requestId,
    messageId,
    backend,
    onSnapshot(snapshot: ChatMessageSnapshot) {
      if (snapshot.answerMarkdown && snapshot.answerMarkdown !== lastAnswer) {
        lastAnswer = snapshot.answerMarkdown;
        state.updates.push(snapshot.answerMarkdown);
      }
    },
  });

  // Intercept raw chunks pushed by the backend to observe tool/reasoning/translation payloads
  // before DisplayPayloadStore compaction, while still flowing every chunk through the real
  // AI SDK 7 `createOrderedUIChunkStream -> readUIMessageStream` pipeline.
  const origPush = runner.chunks.push.bind(runner.chunks);
  const origPushTranslation = runner.chunks.pushTranslation.bind(runner.chunks);
  const origPushReasoningStart = runner.chunks.pushReasoningStart.bind(runner.chunks);
  const origPushReasoningDelta = runner.chunks.pushReasoningDelta.bind(runner.chunks);
  const origPushReasoningEnd = runner.chunks.pushReasoningEnd.bind(runner.chunks);

  runner.chunks.push = (chunk: ChatUIMessageChunk) => {
    if (runner.chunks.closed) return;
    if (chunk.type === 'tool-input-available') {
      state.calls.push({ toolCallId: chunk.toolCallId, toolName: chunk.toolName, input: chunk.input });
    } else if (chunk.type === 'tool-output-available') {
      state.outputs.push({ toolCallId: chunk.toolCallId, output: chunk.output });
    } else if (chunk.type === 'tool-output-error') {
      state.outputs.push({ toolCallId: chunk.toolCallId, output: { error: chunk.errorText } });
    } else if (chunk.type === 'reasoning-start') {
      state.reasoning.push({ type: 'start' });
    } else if (chunk.type === 'reasoning-delta') {
      state.reasoning.push({ type: 'delta', text: chunk.delta });
    } else if (chunk.type === 'reasoning-end') {
      state.reasoning.push({ type: 'end' });
    } else if (chunk.type === 'data-translation') {
      state.translation = chunk.data.data;
    }
    origPush(chunk);
  };
  runner.chunks.pushTranslation = (id, data) => {
    if (!runner.chunks.closed) state.translation = data.data;
    origPushTranslation(id, data);
  };
  runner.chunks.pushReasoningStart = (id) => {
    if (!runner.chunks.closed) state.reasoning.push({ type: 'start' });
    origPushReasoningStart(id);
  };
  runner.chunks.pushReasoningDelta = (id, delta) => {
    if (!runner.chunks.closed) state.reasoning.push({ type: 'delta', text: delta });
    origPushReasoningDelta(id, delta);
  };
  runner.chunks.pushReasoningEnd = (id) => {
    if (!runner.chunks.closed) state.reasoning.push({ type: 'end' });
    origPushReasoningEnd(id);
  };

  const finish = runner.chunks.finish;
  runner.chunks.finish = (metadata) => {
    finish(metadata);
    state.onDrain?.();
  };
  session.pending.streamRunner = runner;
  const finishTurn = createTurnFinisher(session, token, runner, (snapshot, usage) => {
    for (const part of snapshot.message.parts) {
      if (part.type === 'text' && part.text) {
        const meta = part.providerMetadata?.zaibarUI;
        const phase = snapshot.message.metadata?.textEdits?.[String(meta?.segment)] ?? meta?.phase;
        state.events.push({ type: 'text', text: part.text, isToolCommentary: phase === 'commentary', isFinalAnswer: phase === 'final_answer' });
      } else if (part.type === 'reasoning') state.events.push({ type: 'reasoning' });
      else if (part.type === 'dynamic-tool') state.events.push({ type: 'tool', name: part.toolName });
    }
    if (snapshot.error !== undefined) {
      state.errors.push(snapshot.error);
    } else {
      state.ends.push({ aborted: snapshot.aborted, usage });
      if (usage) onTokenUsageUpdateV2(session, usage);
    }
    session.pending = {};
  });
  return { messageId, token, runner, finish: finishTurn };
}

export function requestAskUser(_session: any, payload: any, signal?: AbortSignal) {
  state.userInputQuestions = payload.questions;
  if (signal?.aborted) return Promise.reject(new DOMException('Cancelled', 'AbortError'));
  const answers =
    state.userInputAnswers ||
    payload.questions.map((question: any) => ({
      question: question.question,
      selectedOptions: question.options?.length ? [question.options[0].label] : [],
      customInput: question.options === null ? 'Free-text answer' : undefined,
    }));
  return Promise.resolve(answers);
}

export function getSharedToolDefinitions() {
  return {
    ask_user: { description: 'Ask', inputSchema: z.object({}), execute: async () => [] },
    read: { description: 'Read', inputSchema: z.object({ itemId: z.number().int() }), execute: async () => ({ text: 'attachment text' }) },
    add_paper: { description: 'Add', inputSchema: z.object({ doi: z.string() }), execute: async () => ({ id: ++state.writes }) },
    capture_page: {
      description: 'Image',
      inputSchema: z.object({ pageNumber: z.number().int().positive() }),
      execute: async () => ({ pageNumber: 1, dataUrl: 'data:image/png;base64,AAAA' }),
    },
  };
}

export function createAgentToolsContext(session: any, options?: { imageSupport?: boolean }) {
  const doc = { sessionKind: session.kind ?? 'article', ...(session.itemId ? { defaultItemId: session.itemId } : {}) };
  return {
    ask_user: { askUser: async () => [] },
    grep: doc,
    read: { ...doc, sessionId: session.id },
    capture_page: { ...doc, imageSupport: options?.imageSupport ?? true },
    add_paper: {},
  };
}

export async function executeSharedTool(definition: any, rawInput: unknown, options: any) {
  const input = definition.inputSchema.parse(rawInput);
  const context = definition.contextSchema ? definition.contextSchema.parse(options.context) : options.context;
  return definition.execute(input, {
    context,
    abortSignal: options.abortSignal,
    toolCallId: options.toolCallId ?? '',
    messages: options.messages ?? [],
  });
}

export class FakeServer {
  requests: any[] = [];
  replies: any[] = [];
  tools: { tool: string; args: any; id?: string }[] = [];
  account: any = { type: 'chatgpt', email: 'test@example.org' };
  reply = 'Hello';
  prefixReply?: string;
  finalOnly = false;
  reasoningSummary?: string;
  webSearch = false;
  userInputQuestions?: any[];
  userInputResponse?: any;
  runtimeError?: { error: any; willRetry?: boolean };
  status = 'completed';
  disconnect = false;
  resumeFailure = false;
  onTurn?: () => void;
  tokenUsageUpdates: any[] = [];
  installedApps: any[] = [{ id: 'notion', enabled: true, callable: true }];
  appItems: any[] = [];
  elicitations: any[] = [];
  elicitationReplies: any[] = [];
  private threads = 0;
  private turns = 0;
  private serverRequests = new Map<string, (message: any) => void>();
  rpc = new CodexRpc(async (text) => {
    const message = JSON.parse(text);
    if (!message.method) {
      this.replies.push(message);
      this.serverRequests.get(message.id)?.(message);
      return;
    }
    this.requests.push(message);
    let result: any = {};
    if (message.method === 'account/read') result = { account: this.account };
    else if (message.method === 'app/installed') result = { apps: this.installedApps };
    else if (message.method === 'config/read') result = { config: { mcp_servers: { unwanted: { command: 'must-not-run' } } } };
    else if (message.method === 'thread/resume' && this.resumeFailure) {
      this.rpc.feed(JSON.stringify({ id: message.id, error: { code: -32600, message: 'not found' } }) + '\n');
      return;
    } else if (['thread/start', 'thread/resume', 'thread/fork'].includes(message.method))
      result = { thread: { id: message.method === 'thread/resume' ? message.params.threadId : `thread_${++this.threads}` } };
    else if (message.method === 'turn/start') {
      result = { turn: { id: `turn_${++this.turns}` } };
      this.emit('turn/started', { threadId: message.params.threadId, turn: result.turn });
      queueMicrotask(() => {
        void this.generate(message.params.threadId, result.turn.id);
      });
    }
    this.rpc.feed(JSON.stringify({ id: message.id, result }) + '\n');
  });
  emit(method: string, params: any) {
    this.rpc.feed(JSON.stringify({ method, params }) + '\n');
  }
  async generate(threadId: string, turnId: string) {
    this.onTurn?.();
    if (this.disconnect) {
      this.rpc.close();
      return;
    }
    if (this.prefixReply) {
      this.emit('item/started', { threadId, turnId, item: { id: 'preface', type: 'agentMessage', phase: 'commentary' } });
      for (const delta of this.prefixReply) this.emit('item/agentMessage/delta', { threadId, turnId, itemId: 'preface', delta });
      this.emit('item/completed', { threadId, turnId, item: { id: 'preface', type: 'agentMessage', text: this.prefixReply } });
    }
    if (this.reasoningSummary) {
      const item = { id: 'reasoning_1', type: 'reasoning', summary: [{ type: 'summary_text', text: this.reasoningSummary }] };
      this.emit('item/started', { threadId, turnId, item });
      this.emit('item/reasoning/summaryTextDelta', { threadId, turnId, itemId: item.id, delta: this.reasoningSummary });
      this.emit('item/completed', { threadId, turnId, item });
    }
    if (this.webSearch) {
      const item = { id: 'web_1', type: 'webSearch', action: { type: 'search', query: 'Codex' } };
      this.emit('item/started', { threadId, turnId, item });
      this.emit('item/completed', { threadId, turnId, item });
    }
    if (this.runtimeError) this.emit('error', { threadId, ...this.runtimeError });
    for (const [i, params] of this.elicitations.entries()) {
      const id = `elicit_${i}`;
      const reply = new Promise<any>((resolve) => this.serverRequests.set(id, resolve));
      this.rpc.feed(
        JSON.stringify({ id, method: 'mcpServer/elicitation/request', params: { threadId, turnId, serverName: 'codex_apps', ...params } }) + '\n'
      );
      this.elicitationReplies.push(await reply);
    }
    for (const item of this.appItems) {
      this.emit('item/started', { threadId, turnId, item: { ...item, status: 'inProgress' } });
      this.emit('item/completed', { threadId, turnId, item });
      this.emit('item/completed', { threadId, turnId, item });
    }
    if (this.userInputQuestions) {
      const id = 'request_user_input_1';
      const reply = new Promise<any>((resolve) => this.serverRequests.set(id, resolve));
      this.rpc.feed(
        JSON.stringify({
          id,
          method: 'item/tool/requestUserInput',
          params: { threadId, turnId, itemId: 'item_user_input_1', questions: this.userInputQuestions, isBlocking: true, autoResolutionMs: null },
        }) + '\n'
      );
      this.userInputResponse = await reply;
    }
    for (const [i, tool] of this.tools.entries()) {
      const id = `request_${i}`;
      const reply = new Promise((resolve) => this.serverRequests.set(id, resolve));
      this.rpc.feed(
        JSON.stringify({
          id,
          method: 'item/tool/call',
          params: { threadId, turnId, callId: tool.id || `call_${i}`, tool: tool.tool, arguments: tool.args },
        }) + '\n'
      );
      await reply;
    }
    if (!this.finalOnly) this.emit('item/agentMessage/delta', { threadId, turnId, itemId: 'answer', delta: this.reply });
    this.emit('item/completed', { threadId, turnId, item: { id: 'answer', type: 'agentMessage', text: this.reply, phase: 'final_answer' } });
    for (const tokenUsage of this.tokenUsageUpdates) this.emit('thread/tokenUsage/updated', { threadId, turnId, tokenUsage });
    this.emit('turn/completed', {
      threadId,
      turn: { id: turnId, status: this.status, error: this.status === 'failed' ? { codexErrorInfo: 'usageLimitExceeded' } : null },
    });
  }
}

export const codexRuntime: any = {
  models: [
    {
      id: 'model',
      model: 'model',
      displayName: 'Model',
      inputModalities: ['text', 'image'],
      supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }],
      defaultReasoningEffort: 'low',
    },
  ],
  info: { policy: {} },
  connect: async () => state.server.rpc,
};
export function codexDirectory() {
  return '/isolated-codex';
}

export function resetFixture() {
  Object.assign(state, {
    errors: [],
    ends: [],
    updates: [],
    calls: [],
    outputs: [],
    reasoning: [],
    events: [],
    writes: 0,
    translation: undefined,
    userInputAnswers: undefined,
    userInputQuestions: undefined,
    selectedApps: [],
    onDrain: undefined,
    server: new FakeServer(),
  });
  Object.assign(globalThis, {
    Zotero: {
      Prefs: {
        get: (key: string) => (key.endsWith('codex.apps.selection') ? JSON.stringify({ 'test@example.org': state.selectedApps }) : 'minimum'),
      },
    },
    PathUtils: { join: (...parts: string[]) => parts.join('/') },
    addon: {
      data: { userProviderConfigV2: { active: { providerId: 'codex-subscription', modelId: 'model' } } },
      chatManager: { persistActiveContext: () => {} },
    },
  });
}

export function sessionFixture() {
  const session: any = {
    id: 'session',
    sequence: 0,
    ensureRequestToken() {
      return {
        sessionId: this.id,
        requestId: (this.pending.requestId ??= ++this.sequence),
        pending: this.pending,
        abortController: this.pending.abortController,
      };
    },
    conversationHistory: [],
    effectiveChatMode: 'agent',
    thinkingEffort: 'none',
    lastTurnSnapshot: {},
    pending: {},
  };
  prepareTurn(session);
  return session;
}
export function prepareTurn(session: any, retry = false) {
  session.pending = {
    userMessage: { role: 'user', content: 'Question' },
    abortController: new AbortController(),
    codexRetry: retry,
  };
  if (!retry) session.lastTurnSnapshot = {};
}
export function messagesFor(session: any): any[] {
  return [{ role: 'system', content: 'Literature assistant' }, ...session.conversationHistory, session.pending.userMessage];
}
