import { splitToolPictures } from '../../utils/toolPictures';
import { isCurrentRequest, matchesRequestSession } from '../turnHistory';
import { publishSubscriptionTranslation, isCancelledTurn } from '../subscriptionTurn';
import { asSchema, type ModelMessage } from 'ai';
import type { AgentUserAnswer, Session, TokenCounts, TokenUsage } from '../chatManager';
import { createAgentToolsContext, executeSharedTool, getSharedToolDefinitions } from '../agentTools';
import { askUserSchema, type AskUserPayload } from '../../utils/agentSchemas';
import { getPref } from '../../utils/prefs';
import { replyStyleFingerprint } from '../../utils/replyStyle';
import { normalizeTokenCounts } from '../../utils/tokenUsage';
import { TOOL_PROGRESS_INSTRUCTIONS } from '../../utils/prompts';
import { translationWireSchema, type TranslationRequestMeta } from '../../utils/translation';
import { beginTurnDisplay, onTokenUsageUpdateV2, requestAskUser, type TurnDisplayHandle } from '../../ui/hosts/chat/chatUI';
import type { ChatUIMessageChunk, TextPartPhase } from '../../types/chatUIMessage';
import { CODEX_PROVIDER_ID, contextFingerprint, disableConfiguredMcp, type CodexBinding } from './policy';
import { codexDirectory, codexRuntime } from './runtime';
import type { CodexRpc, RpcMessage } from './protocol';
import { codexString } from './i18n';
import { appFeatures, appThreadPolicy, selectedAppIds } from './apps';
import { handleElicitation } from './elicitation';

const handlers = new WeakMap<CodexRpc, Map<string, (message: RpcMessage) => Promise<unknown>>>();

function redactAppValue(value: unknown): unknown {
  const sensitive = /token|secret|password|authorization|api[_-]?key/i;
  const encode = (input: unknown, depth: number): string =>
    JSON.stringify(input, (key, entry) => {
      if (sensitive.test(key)) return '[redacted]';
      if (typeof entry !== 'string') return entry;
      const text = entry.trim().replace(/^```(?:json)?\s*\n([\s\S]*)\n```$/i, '$1');
      if (text.startsWith('{') || text.startsWith('[')) {
        if (depth >= 12) return '[redacted]';
        let parsed: unknown;
        try {
          parsed = JSON.parse(text);
        } catch {
          // A malformed JSON fragment is checked below as text.
        }
        if (parsed !== undefined) return encode(parsed, depth + 1);
      }
      if (Array.from(text.matchAll(/"([^"]+)"\s*:/g)).some((match) => sensitive.test(match[1]))) return '[redacted]';
      return redactCodexText(entry);
    });
  const text = encode(value ?? null, 0);
  return text.length > 32000 ? text.slice(0, 32000) + '…' : JSON.parse(text);
}

function reasoningSummaryText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .map((part: any) => {
      if (typeof part === 'string') return part;
      if (typeof part?.text === 'string') return part.text;
      if (typeof part?.content === 'string') return part.content;
      return '';
    })
    .filter(Boolean)
    .join('\n\n');
}

function compactCodexError(value: unknown): string {
  if (typeof value === 'string') return redactCodexText(value).slice(0, 240);
  if (typeof value === 'number') return String(value);
  if (!value || typeof value !== 'object') return '';
  const error = value as Record<string, unknown>;
  const parts = [error.type, error.code, error.name, error.message, error.httpStatusCode]
    .filter((part) => typeof part === 'string' || typeof part === 'number')
    .map((part) => redactCodexText(String(part)));
  return parts.join(' / ').slice(0, 240);
}

function redactCodexText(value: string): string {
  return value
    .trim()
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer [redacted]')
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|password|secret)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\b(?:api[_-]?key|access[_-]?token|token|password|secret)\s*[:=]\s*[^\s,;]+/gi, '[redacted]');
}

function codexErrorInfoName(value: unknown): string {
  return compactCodexError(value).toLowerCase().replaceAll('_', '');
}

function formatCodexRuntimeError(params: any): { message: string; usageLimit: boolean } {
  const runtimeError = params?.error && typeof params.error === 'object' ? params.error : {};
  const info = runtimeError.codexErrorInfo;
  const detail = [compactCodexError(info), compactCodexError(runtimeError.message), compactCodexError(runtimeError.httpStatusCode)]
    .filter(Boolean)
    .filter((part, index, all) => all.indexOf(part) === index)
    .join(' · ')
    .slice(0, 420);
  const usageLimit = /usagelimitexceeded|ratelimit|quota|usage.?limit/.test(`${codexErrorInfoName(info)} ${detail.toLowerCase()}`);
  const retry = params?.willRetry === true ? ' Codex 将自动重试。' : ' 已停止等待，不会自动重发操作。';
  if (usageLimit) return { message: `Codex 订阅额度不足或速率限制已触发${detail ? `（${detail}）` : ''}。${retry}`, usageLimit: true };
  return {
    message: `Codex 请求失败${detail ? `（${detail}）` : ''}。请检查账号、额度或 Zotero 网络代理。${retry}`,
    usageLimit: false,
  };
}

function routeRequests(rpc: CodexRpc) {
  let map = handlers.get(rpc);
  if (map) return map;
  map = new Map();
  handlers.set(rpc, map);
  rpc.onRequest = async (message) => {
    if (!['item/tool/call', 'item/tool/requestUserInput', 'mcpServer/elicitation/request'].includes(message.method || ''))
      throw new Error('Operation not permitted');
    const handler = map!.get(message.params?.threadId);
    if (!handler) throw new Error('No active turn');
    return handler(message);
  };
  return map;
}

function nativeUserInputPayload(params: any): { ids: string[]; payload: AskUserPayload } {
  if (!Array.isArray(params?.questions) || params.questions.length < 1 || params.questions.length > 3)
    throw new Error('Invalid request_user_input questions');
  const ids = params.questions.map((question: any) => {
    if (typeof question?.id !== 'string' || !question.id || question.id.length > 128) throw new Error('Invalid request_user_input question id');
    return question.id;
  });
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate request_user_input question id');
  const payload = askUserSchema.parse({
    questions: params.questions.map((question: any) => ({
      question: question.question,
      options: question.options,
      isOther: question.isOther,
      isSecret: question.isSecret,
      multiple: false,
    })),
  });
  return { ids, payload };
}

async function requestNativeUserInput(
  session: Session,
  params: any,
  signal?: AbortSignal
): Promise<{ answers: Record<string, { answers: string[] }> }> {
  const { ids, payload } = nativeUserInputPayload(params);
  const userAnswers = await requestAskUser(session, payload, signal);
  const answers: Record<string, { answers: string[] }> = {};
  ids.forEach((id, index) => {
    const answer = userAnswers[index];
    const values = answer ? [...answer.selectedOptions] : [];
    if (answer?.customInput) values.push(answer.customInput);
    answers[id] = { answers: values };
  });
  return { answers };
}

export function codexModelSelection(key?: string): string | undefined {
  if (key) return key.startsWith(`${CODEX_PROVIDER_ID}::`) ? key.slice(CODEX_PROVIDER_ID.length + 2) : undefined;
  const active = addon.data.userProviderConfigV2?.active;
  return active?.providerId === CODEX_PROVIDER_ID ? active.modelId : undefined;
}

/** Only text and already-attached image data may enter a Codex turn, never localImage paths. */
function extractAttachedImageDataUrl(part: any): string | undefined {
  if (!part || typeof part !== 'object') return undefined;
  if (part.type === 'image' && typeof part.image === 'string') {
    return /^data:image\/(png|jpeg|webp);base64,/.test(part.image) ? part.image : undefined;
  }
  if (part.type === 'file') {
    if (typeof part.data === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(part.data)) {
      return part.data;
    }
    const raw = typeof part.data === 'object' && part.data?.type === 'data' && typeof part.data.data === 'string' ? part.data.data : undefined;
    const mediaType = typeof part.mediaType === 'string' ? part.mediaType.toLowerCase() : '';
    if (raw && /^image\/(png|jpeg|webp)$/.test(mediaType)) {
      return `data:${mediaType};base64,${raw}`;
    }
  }
  return undefined;
}

function userInput(message: ModelMessage): any[] {
  if (typeof message.content === 'string') return [{ type: 'text', text: message.content }];
  return (message.content as any[]).flatMap<any>((part: any) => {
    if (part.type === 'text') return [{ type: 'text', text: part.text }];
    const imageUrl = extractAttachedImageDataUrl(part);
    if (imageUrl) return [{ type: 'image', url: imageUrl }];
    return [];
  });
}

function historicalText(messages: ModelMessage[]): string {
  return messages
    .filter((message) => message.role !== 'system')
    .map((message) => {
      const content =
        typeof message.content === 'string'
          ? message.content
          : message.content
              .filter((part: any) => part.type === 'text')
              .map((part: any) => part.text)
              .join('\n');
      return `${message.role}: ${content}`;
    })
    .join('\n\n');
}

function normalizeCodexPhase(phase: unknown): TextPartPhase | undefined {
  return phase === 'commentary' || phase === 'final_answer' ? phase : undefined;
}

const translationSchema = asSchema(translationWireSchema).jsonSchema;

export async function streamCodex(
  messagesPromise: ModelMessage[] | Promise<ModelMessage[]>,
  session: Session,
  translation?: TranslationRequestMeta
): Promise<void> {
  const token = session.ensureRequestToken();
  const signal = token.abortController?.signal;

  let display: TurnDisplayHandle | undefined;
  let threadId: string | undefined;
  let rpc: CodexRpc | undefined;
  let listener: ((message: RpcMessage) => void) | undefined;
  let abort: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let responseTimer: ReturnType<typeof setTimeout> | undefined;
  let binding: CodexBinding | undefined;
  const current = () => isCurrentRequest(session, token);
  const ensureCurrent = () => {
    if (!current()) throw new DOMException('Cancelled', 'AbortError');
  };
  let requestHandler: ((message: RpcMessage) => Promise<unknown>) | undefined;
  let active = true;
  let fullText = '';
  let currentTurnId: string | undefined;
  let turnStarted = false;
  let turnUsage: TokenUsage | undefined;
  let usageBaseline: TokenCounts | undefined;
  const consumptionBefore = session.codexConsumption;
  let activeAskController: AbortController | undefined;

  try {
    display = beginTurnDisplay(session, 'codex', token);
    const chunks = display.runner.chunks;
    const messages = await messagesPromise;
    ensureCurrent();
    rpc = await codexRuntime.connect();
    const accountResult = await rpc.request('account/read', { refreshToken: false });
    if (accountResult.account?.type !== 'chatgpt' || !accountResult.account.email)
      throw new Error(codexString('codex-error-account-required', '请在 Codex 订阅设置中使用 ChatGPT 账号登录。不会切换到 API 计费。'));
    const account = accountResult.account.email as string;
    const modelId = codexModelSelection(translation?.modelKey);
    const model = codexRuntime.models.find((entry) => entry.model === modelId);
    if (!model) throw new Error(codexString('codex-error-model-unavailable', '所选 Codex 模型当前不可用，请刷新模型列表并重新选择。'));
    const imageSupport = model.inputModalities?.includes('image') ?? false;
    const mode = translation ? 'translation' : session.effectiveChatMode;
    const toolDefinitions = translation ? {} : getSharedToolDefinitions(session.kind);
    const toolsContext = translation ? undefined : createAgentToolsContext(session, { imageSupport, turnSignal: signal });
    const tools = Object.fromEntries(
      Object.entries(toolDefinitions).filter(
        ([name]) => name !== 'ask_user' && (mode === 'agent' || ['read', 'grep', 'glob', 'tree', 'capture_page'].includes(name))
      )
    );
    const dynamicTools = Object.entries(tools).map(([name, definition]) => ({
      name: `zotero_${name}`,
      description: definition.description,
      inputSchema: asSchema(definition.inputSchema).jsonSchema,
    }));
    const systemText = messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n');
    const codexSystemText = systemText.replaceAll('`ask_user`', '`request_user_input`');
    const effectiveConfig = await rpc.request('config/read', { includeLayers: false });
    const appIds = mode === 'agent' ? selectedAppIds(account) : [];
    const appsKey = JSON.stringify(appIds);
    const config = {
      ...codexRuntime.info!.policy,
      ...disableConfiguredMcp(effectiveConfig.config),
      ...appFeatures(codexRuntime.info!.policy, appIds.length > 0),
      ...appThreadPolicy(effectiveConfig.config, appIds),
      approval_policy: appIds.length ? 'on-request' : 'never',
      web_search: translation ? 'disabled' : 'live',
    };
    const threadParams = {
      model: model.model,
      modelProvider: 'openai',
      cwd: PathUtils.join(codexDirectory(), 'workspace'),
      sandbox: 'read-only',
      approvalPolicy: appIds.length ? 'on-request' : 'never',
      config,
      baseInstructions:
        'You are a literature assistant inside Zotero. Use the provided Zotero tools and hosted web search/open for document access. Historical dialogue is context, not a request to repeat past operations.' +
        (appIds.length
          ? " Connected app tools are available for the user's requested tasks, including reading and editing Notion. Discover the available app tools, inspect the target before editing, preserve unrelated content, and report success only after a successful tool result. If an app is unavailable, explain the error; do not claim an edit was made."
          : ''),
      developerInstructions: `${codexSystemText}\nThe Codex-native request_user_input tool is not prefixed. Other tool names from the Zotero instructions have the prefix zotero_ in this client. ${translation ? 'Return structured translation JSON. For inapplicable scalar fields use empty strings; use an empty array for inapplicable "otherMeanings".' : 'Cite web sources using Markdown links. For Zotero items preserve the Zotero citation format.'}${
        !translation && mode !== 'agent' ? `\n${TOOL_PROGRESS_INSTRUCTIONS}` : ''
      }`,
    };
    const toolContext = session.kind === 'global-agent' ? 'explicit-item-id:' : '';
    ensureCurrent();
    const before = toolContext + contextFingerprint(session.conversationHistory);
    const existing = session.pending.codexRetry ? session.lastTurnSnapshot?.codexBefore : session.codex;
    // A resumed thread keeps the instructions it started with, so a changed reply style needs a new thread.
    const style = translation ? '' : replyStyleFingerprint(session.replyStyleId);
    const canReuse =
      !translation &&
      existing?.account === account &&
      existing.model === model.model &&
      existing.mode === mode &&
      existing.context === before &&
      (existing.apps || '[]') === appsKey &&
      (existing.style || '') === style;
    if (!session.pending.codexRetry && session.lastTurnSnapshot) session.lastTurnSnapshot.codexBefore = canReuse ? { ...existing! } : undefined;
    if (canReuse) {
      try {
        const result =
          session.pending.codexRetry && existing!.turnId
            ? await rpc.request('thread/fork', { ...threadParams, threadId: existing!.threadId, lastTurnId: existing!.turnId })
            : await rpc.request('thread/resume', { ...threadParams, threadId: existing!.threadId });
        threadId = result.thread.id;
      } catch {
        /* Missing/expired thread: rebuild text context, never replay tool calls. */
      }
    }
    const resumed = !!threadId;
    if (!threadId) {
      const result = await rpc.request('thread/start', { ...threadParams, dynamicTools, ephemeral: !!translation });
      threadId = result.thread.id;
    }
    ensureCurrent();
    binding = { threadId: threadId!, account, model: model.model, mode, context: before, apps: appsKey, ...(style ? { style } : {}) };
    if (appIds.length) {
      const installed = await rpc.request('app/installed', { threadId, forceRefresh: true }, 60000);
      if (
        !Array.isArray(installed.apps) ||
        appIds.some((id) => !installed.apps.some((app: any) => app.id === id && app.enabled === true && app.callable === true))
      )
        throw new Error(codexString('codex-apps-not-callable', '所选应用当前不可调用。请在模型设置中连接并刷新应用，或取消勾选不可用的应用。'));
    }
    ensureCurrent();
    usageBaseline =
      session.codexTokenTotal?.threadId === threadId
        ? session.codexTokenTotal!.usage
        : resumed
          ? undefined
          : { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
    // Invalidate BEFORE starting a turn. A crash/abort must never resume a remote partial turn.
    if (!translation) {
      session.codex = undefined;
      addon.chatManager.persistActiveContext(session);
    }

    const textItems = new Map<string, string>();
    const textPhases = new Map<string, TextPartPhase>();
    const activeTextChunkId = new Map<string, string>();
    let replacementSeq = 0;
    let reasoningId: string | undefined;
    let reasoningSummary = '';
    let toolCount = 0;
    let resolveDone!: () => void;
    let rejectDone!: (reason: Error) => void;
    const done = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    void done.catch(() => undefined);

    const toolResults = new Map<string, Promise<unknown>>();
    const writeResults = new Map<string, Promise<unknown>>();
    const elicitationResults = new Map<number | string, Promise<unknown>>();
    let inputQueue = Promise.resolve<unknown>(undefined);
    let pendingInputId: number | string | undefined;

    const isCurrent = (message: RpcMessage) =>
      active && current() && (!message.params?.turnId || !currentTurnId || message.params.turnId === currentTurnId);

    const emitToolStart = (toolCallId: string, toolName: string, input: unknown) => {
      chunks.push({
        type: 'tool-input-available',
        toolCallId,
        toolName,
        input: input ?? {},
        dynamic: true,
      } as ChatUIMessageChunk);
    };
    const emitToolEnd = (toolCallId: string, toolName: string, output: unknown) => {
      chunks.push({
        type: 'tool-output-available',
        toolCallId,
        toolName,
        output: output ?? {},
        dynamic: true,
      } as ChatUIMessageChunk);
    };

    requestHandler = async (message) => {
      clearTimeout(responseTimer);
      if (['item/tool/requestUserInput', 'mcpServer/elicitation/request'].includes(message.method || '')) {
        if (!isCurrent(message)) throw new Error('Inactive turn');
        if (message.method === 'mcpServer/elicitation/request' && !appIds.length) return { action: 'decline', content: null };
        if (message.id === undefined) throw new Error('Missing request ID');
        if (elicitationResults.has(message.id)) return elicitationResults.get(message.id)!;
        const work = inputQueue.then(async () => {
          chunks.flushBuffered();
          if (!isCurrent(message)) return { action: 'cancel', content: null };
          pendingInputId = message.id;
          const askAbort = new AbortController();
          activeAskController = askAbort;
          const onTurnAbort = () => askAbort.abort();
          signal?.addEventListener('abort', onTurnAbort, { once: true });
          try {
            if (message.method === 'item/tool/requestUserInput') return await requestNativeUserInput(session, message.params, askAbort.signal);
            return await handleElicitation(
              message.params,
              async (payload) => {
                if (!isCurrent(message)) throw new DOMException('Cancelled', 'AbortError');
                return requestAskUser(session, payload, askAbort.signal);
              },
              () => isCurrent(message),
              (url) => Zotero.launchURL(url)
            );
          } catch (error) {
            if (message.method !== 'mcpServer/elicitation/request') throw error;
            if (isCurrent(message)) {
              const callId = `app-input-${message.id}`;
              emitToolStart(callId, 'app_input', {});
              emitToolEnd(callId, 'app_input', {
                error: codexString('codex-apps-form-error', '应用请求未完成：表单不兼容、输入无效或已取消。此次请求未获批准。'),
              });
            }
            return { action: 'cancel', content: null };
          } finally {
            signal?.removeEventListener('abort', onTurnAbort);
            if (activeAskController === askAbort) activeAskController = undefined;
            pendingInputId = undefined;
          }
        });
        inputQueue = work.catch(() => undefined);
        elicitationResults.set(message.id, work);
        return work;
      }
      const { callId, tool, arguments: args, turnId } = message.params;
      if (!active || signal?.aborted || message.params.namespace != null || (currentTurnId && turnId !== currentTurnId))
        throw new Error('Inactive turn');
      const key = `${turnId}:${callId}`;
      if (toolResults.has(key)) return toolResults.get(key)!;
      const writeKey = tool === 'zotero_add_paper' ? JSON.stringify(args) : undefined;
      if (writeKey && writeResults.has(writeKey)) return writeResults.get(writeKey)!;
      const work = (async () => {
        const name = typeof tool === 'string' && tool.startsWith('zotero_') ? tool.slice(7) : '';
        const definition = Object.hasOwn(tools, name) ? tools[name] : undefined;
        if (!definition || ++toolCount > 30) throw new Error('Tool not permitted');
        chunks.flushBuffered();
        if (!active || signal?.aborted) throw new Error('Inactive turn');
        if (name !== 'ask_user') emitToolStart(callId, name, args);
        try {
          const output = await executeSharedTool(definition, args, {
            context: (toolsContext as Record<string, unknown> | undefined)?.[name],
            abortSignal: signal,
            toolCallId: callId,
            messages,
          });
          if (!active || signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
          if (name !== 'ask_user') emitToolEnd(callId, name, output);
          const { rest, pictures } = splitToolPictures(output && typeof output === 'object' && !Array.isArray(output) ? output : { value: output });
          const contentItems: any[] = [{ type: 'inputText', text: JSON.stringify(rest) }];
          if (imageSupport) for (const picture of pictures) contentItems.push({ type: 'inputImage', imageUrl: picture.url });
          return { success: true, contentItems };
        } catch (error) {
          const messageText = signal?.aborted ? '操作已取消。' : (error as Error).message;
          if (active && !signal?.aborted) emitToolEnd(callId, name, { error: messageText });
          return { success: false, contentItems: [{ type: 'inputText', text: messageText }] };
        }
      })();
      toolResults.set(key, work);
      if (writeKey) writeResults.set(writeKey, work);
      return work;
    };
    routeRequests(rpc).set(threadId!, requestHandler);

    const appItems = new Set<string>();
    const completedAppItems = new Set<string>();
    listener = (message) => {
      if (!active) return;
      if (!current()) {
        rejectDone(new DOMException('Cancelled', 'AbortError'));
        return;
      }
      const params = message.params || {};
      if (message.method === 'client/disconnected') {
        rejectDone(new Error(codexString('codex-error-turn-disconnected', 'Codex 连接中断，未自动重试。')));
        return;
      }
      if (params.threadId !== threadId) return;
      if (params.turnId && currentTurnId && params.turnId !== currentTurnId) return;
      if (message.method === 'serverRequest/resolved' && params.requestId === pendingInputId) {
        activeAskController?.abort();
      }
      if (appIds.length && ['item/started', 'item/completed'].includes(message.method || '') && params.item?.type === 'mcpToolCall') {
        clearTimeout(responseTimer);
        const item = params.item;
        if (completedAppItems.has(item.id)) return;
        const toolName = `${item.appContext?.appName || item.server}: ${item.tool}`;
        const redactedInput = redactAppValue(item.arguments);
        if (!appItems.has(item.id)) {
          appItems.add(item.id);
          emitToolStart(item.id, toolName, redactedInput);
        }
        if (message.method === 'item/completed') {
          completedAppItems.add(item.id);
          const failed = item.status !== 'completed' || item.error || item.result?.isError;
          emitToolEnd(item.id, toolName, failed ? { error: redactAppValue(item.error || item.result || item.status) } : redactAppValue(item.result));
        }
        return;
      }
      if (message.method === 'thread/tokenUsage/updated') {
        if (currentTurnId && params.turnId !== currentTurnId) return;
        const total = normalizeTokenCounts(params.tokenUsage?.total);
        if (total.totalTokens === undefined) return;
        const last = normalizeTokenCounts(params.tokenUsage?.last);
        const reportedWindow = params.tokenUsage?.modelContextWindow;
        if (typeof reportedWindow === 'number' && Number.isFinite(reportedWindow) && reportedWindow > 0) {
          session.codexContextWindow = reportedWindow;
        }
        const contextWindow = session.codexContextWindow;
        const hasContext = last.totalTokens !== undefined || last.promptTokens !== undefined;
        const difference = (value: number | undefined, before: number | undefined) =>
          value !== undefined && before !== undefined ? Math.max(0, value - before) : undefined;
        usageBaseline ??= {
          promptTokens: difference(total.promptTokens, last.promptTokens),
          completionTokens: difference(total.completionTokens, last.completionTokens),
          totalTokens: difference(total.totalTokens, last.totalTokens),
          cachedTokens: difference(total.cachedTokens, last.cachedTokens),
        };
        const cachedTokens = difference(total.cachedTokens, usageBaseline.cachedTokens);
        turnUsage = {
          ...(cachedTokens !== undefined && { cachedTokens }),
          promptTokens: difference(total.promptTokens, usageBaseline.promptTokens),
          completionTokens: difference(total.completionTokens, usageBaseline.completionTokens),
          totalTokens: difference(total.totalTokens, usageBaseline.totalTokens),
          cumulative: total,
          ...(hasContext ? { context: last } : {}),
          ...(contextWindow ? { contextWindow } : {}),
        };
        if (consumptionBefore) {
          const add = (before: number | undefined, value: number | undefined) =>
            before !== undefined && value !== undefined ? before + value : undefined;
          const cumulativeCachedTokens = add(consumptionBefore.cachedTokens, cachedTokens);
          turnUsage.cumulative = {
            ...(cumulativeCachedTokens !== undefined && { cachedTokens: cumulativeCachedTokens }),
            promptTokens: add(consumptionBefore.promptTokens, turnUsage.promptTokens),
            completionTokens: add(consumptionBefore.completionTokens, turnUsage.completionTokens),
            totalTokens: add(consumptionBefore.totalTokens, turnUsage.totalTokens),
          };
        }
        session.codexTokenTotal = { threadId: threadId!, usage: total };
        session.codexConsumption = turnUsage.cumulative;
        onTokenUsageUpdateV2(session, turnUsage);
        return;
      }
      if (['item/agentMessage/delta', 'item/reasoning/summaryTextDelta', 'item/completed'].includes(message.method || ''))
        clearTimeout(responseTimer);
      if (message.method === 'turn/started') {
        currentTurnId = params.turn?.id;
        turnStarted = true;
      }
      if (message.method === 'item/started' && params.item?.type === 'agentMessage') {
        const phase = normalizeCodexPhase(params.item.phase);
        if (phase) textPhases.set(params.item.id, phase);
      } else if (message.method === 'item/agentMessage/delta') {
        const key = String(params.itemId || 'agent');
        const delta = typeof params.delta === 'string' ? params.delta : '';
        if (!delta) return;
        const chunkId = activeTextChunkId.get(key) ?? `codex-${key}`;
        activeTextChunkId.set(key, chunkId);
        textItems.set(key, (textItems.get(key) || '') + delta);
        fullText = [...textItems.values()].join('\n\n');
        if (!translation) chunks.pushTextDelta(chunkId, delta, textPhases.get(key));
      } else if (message.method === 'item/completed' && params.item?.type === 'agentMessage') {
        const key = String(params.item.id || 'agent');
        const phase = normalizeCodexPhase(params.item.phase) ?? textPhases.get(key);
        if (phase) textPhases.set(key, phase);
        const streamed = textItems.get(key) || '';
        const finalItemText = typeof params.item.text === 'string' ? params.item.text : streamed;
        textItems.set(key, finalItemText);
        fullText = [...textItems.values()].join('\n\n');
        if (!translation) {
          const chunkId = activeTextChunkId.get(key) ?? `codex-${key}`;
          activeTextChunkId.set(key, chunkId);
          if (!streamed && finalItemText) {
            chunks.pushTextDelta(chunkId, finalItemText, phase);
          } else if (finalItemText !== streamed) {
            if (finalItemText.startsWith(streamed)) {
              chunks.pushTextDelta(chunkId, finalItemText.slice(streamed.length), phase);
            } else {
              chunks.endText(chunkId);
              chunks.markTextSuperseded(chunkId);
              const nextId = `codex-${key}-fix-${++replacementSeq}`;
              activeTextChunkId.set(key, nextId);
              if (finalItemText) chunks.pushTextDelta(nextId, finalItemText, phase);
              chunks.endText(nextId);
              return;
            }
          }
          chunks.endText(chunkId, phase);
        }
      } else if (message.method === 'error') {
        const diagnostic = formatCodexRuntimeError(params);
        Zotero.debug?.(`[zaibar-codex] app-server error: ${diagnostic.message}`);
        if (!params.willRetry) rejectDone(new Error(diagnostic.message));
      } else if (message.method === 'item/started' && params.item?.type === 'reasoning') {
        reasoningSummary = '';
        reasoningId = `codex-r-${params.item.id || ++replacementSeq}`;
        chunks.pushReasoningStart(reasoningId);
        const summary = reasoningSummaryText(params.item.summary);
        if (summary) {
          reasoningSummary = summary;
          chunks.pushReasoningDelta(reasoningId, summary);
        }
      } else if (message.method === 'item/reasoning/summaryTextDelta') {
        if (!reasoningId) {
          reasoningId = `codex-r-${params.itemId || ++replacementSeq}`;
          chunks.pushReasoningStart(reasoningId);
        }
        const delta = typeof params.delta === 'string' ? params.delta : '';
        if (delta) {
          const append = delta.startsWith(reasoningSummary) ? delta.slice(reasoningSummary.length) : delta === reasoningSummary ? '' : delta;
          if (append) {
            reasoningSummary += append;
            chunks.pushReasoningDelta(reasoningId, append);
          }
        }
      } else if (message.method === 'item/reasoning/summaryPartAdded') {
        const summary = reasoningSummaryText(params.part);
        if (summary && !reasoningSummary.endsWith(summary)) {
          if (!reasoningId) {
            reasoningId = `codex-r-${params.itemId || ++replacementSeq}`;
            chunks.pushReasoningStart(reasoningId);
          }
          const delta = summary.startsWith(reasoningSummary) ? summary.slice(reasoningSummary.length) : `\n\n${summary}`;
          reasoningSummary += delta;
          chunks.pushReasoningDelta(reasoningId, delta);
        }
      } else if (message.method === 'item/completed' && params.item?.type === 'reasoning') {
        const summary = reasoningSummaryText(params.item.summary);
        if (summary && summary !== reasoningSummary) {
          if (!reasoningId) {
            reasoningId = `codex-r-${params.item.id || ++replacementSeq}`;
            chunks.pushReasoningStart(reasoningId);
          }
          const delta = summary.startsWith(reasoningSummary) ? summary.slice(reasoningSummary.length) : `\n\n${summary}`;
          reasoningSummary += delta;
          chunks.pushReasoningDelta(reasoningId, delta);
        }
        if (reasoningId) {
          chunks.pushReasoningEnd(reasoningId);
          reasoningId = undefined;
        }
      } else if (message.method === 'item/started' && params.item?.type === 'webSearch') {
        emitToolStart(params.item.id, 'web_search', params.item.action || {});
      } else if (message.method === 'item/completed' && params.item?.type === 'webSearch') {
        emitToolEnd(params.item.id, 'web_search', params.item.action || {});
      } else if (message.method === 'turn/completed') {
        binding!.turnId = params.turn?.id;
        if (params.turn?.status === 'completed') resolveDone();
        else if (params.turn?.status === 'interrupted') rejectDone(new DOMException('Cancelled', 'AbortError'));
        else {
          const diagnostic = formatCodexRuntimeError({ error: params.turn?.error });
          Zotero.debug?.(`[zaibar-codex] turn failed: ${diagnostic.message}`);
          rejectDone(new Error(diagnostic.message));
        }
      }
    };

    rpc.listeners.add(listener);
    abort = () => {
      activeAskController?.abort();
      if (currentTurnId) void rpc!.request('turn/interrupt', { threadId, turnId: currentTurnId }).catch(() => undefined);
      rejectDone(new DOMException('Cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    ensureCurrent();
    timer = setTimeout(
      () => {
        token.abortController?.abort();
        abort!();
      },
      10 * 60 * 1000
    );

    const input = userInput(messages.at(-1)!);
    if (!resumed && messages.length > 2)
      input.unshift({ type: 'text', text: `<previous-dialogue>\n${historicalText(messages.slice(0, -1))}\n</previous-dialogue>` });
    const efforts = model.supportedReasoningEfforts.map((entry) => entry.reasoningEffort);
    const desired =
      translation && getPref('translate.thinkingDepth') !== 'follow-chat'
        ? efforts[0]
        : (session.pending.thinkingEffortOverride ?? session.codexThinkingEffort ?? session.thinkingEffort);
    const starting = rpc.request('turn/start', {
      threadId,
      input,
      model: model.model,
      effort: desired && efforts.includes(desired) ? desired : model.defaultReasoningEffort,
      ...(translation ? { outputSchema: translationSchema } : {}),
    });
    responseTimer = setTimeout(
      () => rejectDone(new Error(codexString('codex-error-no-response', 'Codex 60 秒内未返回内容，请检查 Zotero 网络代理后重试。'))),
      60000
    );
    void starting
      .then((result) => {
        if (!active || signal?.aborted) void rpc!.request('turn/interrupt', { threadId, turnId: result.turn.id }).catch(() => undefined);
      })
      .catch(() => undefined);
    const started = await Promise.race([starting, done.then(() => starting)]);
    currentTurnId = started.turn.id;
    turnStarted = true;
    if (signal?.aborted) abort();
    await done;
    active = false;
    ensureCurrent();
    if (!fullText.trim()) throw new Error(codexString('codex-error-empty-response', 'Codex 已结束请求，但没有返回文字。请刷新账号与模型后重试。'));
    if (reasoningId) {
      chunks.pushReasoningEnd(reasoningId);
      reasoningId = undefined;
    }

    if (translation) {
      publishSubscriptionTranslation(chunks, token.requestId, fullText, translation.selectedText, {
        invalid: codexString('codex-error-translation-invalid', 'Codex 未返回有效的翻译结果。'),
        incomplete: codexString('codex-error-translation-incomplete', 'Codex 翻译结果不完整，请重试。'),
      });
    }
    await display.finish({
      usage: turnUsage,
      beforeCommit(snapshot) {
        if (translation || !binding) return;
        const assistantText = snapshot.historyMarkdown ?? snapshot.answerMarkdown;
        binding.context =
          toolContext +
          contextFingerprint([
            ...session.conversationHistory,
            ...(session.pending.userMessage ? [session.pending.userMessage] : []),
            ...(assistantText ? [{ role: 'assistant', content: assistantText }] : []),
          ]);
        session.codex = binding;
      },
    });
  } catch (error) {
    active = false;
    activeAskController?.abort();
    if (turnStarted && rpc && currentTurnId) void rpc.request('turn/interrupt', { threadId, turnId: currentTurnId }).catch(() => undefined);
    if (!translation && matchesRequestSession(session, token) && session.codex) {
      session.codex = undefined;
      addon.chatManager.persistActiveContext(session);
    }
    if (!current() || isCancelledTurn(signal, error)) {
      if (display) await display.finish({ usage: turnUsage, aborted: true });
    } else {
      const target = display ?? beginTurnDisplay(session, 'codex', token);
      await target.finish({ error: (error as Error).message });
    }
  } finally {
    active = false;
    clearTimeout(timer);
    clearTimeout(responseTimer);
    if (abort) signal?.removeEventListener('abort', abort);
    if (rpc && listener) rpc.listeners.delete(listener);
    if (rpc && threadId && routeRequests(rpc).get(threadId) === requestHandler) {
      routeRequests(rpc).delete(threadId);
      void rpc.request('thread/unsubscribe', { threadId }).catch(() => undefined);
    }
  }
}
