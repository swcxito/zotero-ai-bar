import { createOrderedStreamRenderer } from '../../utils/orderedStreamRenderer';
import type { MarkdownRenderContext } from '../../utils/markdown';
import { asSchema, type ModelMessage } from 'ai';
import type { AgentUserAnswer, Session, TokenCounts, TokenUsage } from '../chatManager';
import { getSharedToolDefinitions } from '../agentTools';
import { askUserSchema, type AskUserPayload } from '../../utils/agentSchemas';
import { getPref } from '../../utils/prefs';
import { replyStyleFingerprint } from '../../utils/replyStyle';
import { normalizeTokenCounts } from '../../utils/tokenUsage';
import { TOOL_PROGRESS_INSTRUCTIONS } from '../../utils/prompts';
import { stripToolAnswerMarker } from '../../utils/toolAnswer';
import { translationWireSchema, normalizeTranslationResultCandidate, type TranslationRequestMeta } from '../../utils/translation';
import {
  onLLMStreamStartV2,
  onLLMStreamUpdateV2,
  onLLMStreamEndV2,
  onLLMStreamErrorV2,
  onReasoningStartV2,
  onReasoningDeltaV2,
  onReasoningEndV2,
  onToolCallStartV2,
  onToolCallEndV2,
  onTranslationResultV2,
  onAgentAskUser,
  onTokenUsageUpdateV2,
} from '../../ui/hosts/chat/chatUI';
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
  const text = compactCodexError(value).toLowerCase().replaceAll('_', '');
  return text;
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

async function requestNativeUserInput(session: Session, params: any): Promise<{ answers: Record<string, { answers: string[] }> }> {
  const { ids, payload } = nativeUserInputPayload(params);
  const userAnswers = await new Promise<AgentUserAnswer[]>((resolve, reject) => {
    session.pending.userAnswerResolve = resolve;
    session.pending.userAnswerReject = reject;
    onAgentAskUser(session, payload);
  });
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
function userInput(message: ModelMessage): any[] {
  if (typeof message.content === 'string') return [{ type: 'text', text: message.content }];
  return (message.content as any[]).flatMap<any>((part: any) => {
    if (part.type === 'text') return [{ type: 'text', text: part.text }];
    if (part.type === 'image' && typeof part.image === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(part.image))
      return [{ type: 'image', url: part.image }];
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

const translationSchema = asSchema(translationWireSchema).jsonSchema;

export async function streamCodex(
  messagesPromise: ModelMessage[] | Promise<ModelMessage[]>,
  session: Session,
  translation?: TranslationRequestMeta
): Promise<void> {
  const signal = session.pending.abortController?.signal;
  let threadId: string | undefined;
  let rpc: CodexRpc | undefined;
  let listener: ((message: RpcMessage) => void) | undefined;
  let abort: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let responseTimer: ReturnType<typeof setTimeout> | undefined;
  let binding: CodexBinding | undefined;
  let completed = false;
  let active = true;
  let fullText = '';
  let renderedKey: string | undefined;
  const textPhases = new Map<string, string>();
  const renderContext: MarkdownRenderContext = new Map();
  const textRender = createOrderedStreamRenderer(async (key, text, isCurrent) => {
    if (!active || signal?.aborted || !isCurrent()) return;
    if (renderedKey !== key) {
      session.pending.currentTextSegment = undefined;
      renderedKey = key;
    }
    await onLLMStreamUpdateV2({
      session,
      fullText,
      segmentText: text,
      isToolCommentary: textPhases.get(key) === 'commentary',
      isFinalAnswer: textPhases.get(key) === 'final_answer',
      force: true,
      renderContext,
      isCurrent: () => active && !signal?.aborted && isCurrent(),
    });
  });
  let currentTurnId: string | undefined;
  let turnStarted = false;
  let turnUsage: TokenUsage | undefined;
  let usageBaseline: TokenCounts | undefined;
  const consumptionBefore = session.codexConsumption;
  try {
    onLLMStreamStartV2(session);
    const messages = await messagesPromise;
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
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
    // In normal/full-text mode allow only document-reading tools, not library writes.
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
    // Resumed threads keep their original tool schemas. Rebuild global threads
    // created before the document tools required explicit item IDs.
    const toolContext = session.kind === 'global-agent' ? 'explicit-item-id:' : '';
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
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    binding = { threadId: threadId!, account, model: model.model, mode, context: before, apps: appsKey, ...(style ? { style } : {}) };
    if (appIds.length) {
      // Catalog access alone does not prove that tools are callable under this thread's policy.
      const installed = await rpc.request('app/installed', { threadId, forceRefresh: true }, 60000);
      if (
        !Array.isArray(installed.apps) ||
        appIds.some((id) => !installed.apps.some((app: any) => app.id === id && app.enabled === true && app.callable === true))
      )
        throw new Error(codexString('codex-apps-not-callable', '所选应用当前不可调用。请在模型设置中连接并刷新应用，或取消勾选不可用的应用。'));
    }
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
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
    let reasoning = false;
    let reasoningSummary = '';
    let toolCount = 0;
    let resolveDone!: () => void;
    let rejectDone!: (reason: Error) => void;
    const done = new Promise<void>((resolve, reject) => {
      resolveDone = resolve;
      rejectDone = reject;
    });
    // Attach a handler before turn/start can fail, avoiding an unhandled rejection on cancellation.
    void done.catch(() => undefined);
    const toolResults = new Map<string, Promise<unknown>>();
    const writeResults = new Map<string, Promise<unknown>>();
    const elicitationResults = new Map<number | string, Promise<unknown>>();
    let inputQueue = Promise.resolve<unknown>(undefined);
    let pendingInputId: number | string | undefined;
    const isCurrent = (message: RpcMessage) =>
      active && !signal?.aborted && (!message.params?.turnId || !currentTurnId || message.params.turnId === currentTurnId);
    routeRequests(rpc).set(threadId!, async (message) => {
      clearTimeout(responseTimer);
      if (['item/tool/requestUserInput', 'mcpServer/elicitation/request'].includes(message.method || '')) {
        if (!isCurrent(message)) throw new Error('Inactive turn');
        if (message.method === 'mcpServer/elicitation/request' && !appIds.length) return { action: 'decline', content: null };
        if (message.id === undefined) throw new Error('Missing request ID');
        if (elicitationResults.has(message.id)) return elicitationResults.get(message.id)!;
        const work = inputQueue.then(async () => {
          await textRender.boundary();
          if (!isCurrent(message)) return { action: 'cancel', content: null };
          pendingInputId = message.id;
          try {
            if (message.method === 'item/tool/requestUserInput') return await requestNativeUserInput(session, message.params);
            return await handleElicitation(
              message.params,
              async (payload) => {
                if (!isCurrent(message)) throw new DOMException('Cancelled', 'AbortError');
                return new Promise<AgentUserAnswer[]>((resolve, reject) => {
                  session.pending.userAnswerResolve = resolve;
                  session.pending.userAnswerReject = reject;
                  onAgentAskUser(session, payload);
                });
              },
              () => isCurrent(message),
              (url) => Zotero.launchURL(url)
            );
          } catch (error) {
            if (message.method !== 'mcpServer/elicitation/request') throw error;
            if (isCurrent(message)) {
              const ui = { toolCallId: `app-input-${message.id}`, toolName: 'app_input', input: {} };
              onToolCallStartV2(session, ui);
              onToolCallEndV2(session, {
                ...ui,
                output: { error: codexString('codex-apps-form-error', '应用请求未完成：表单不兼容、输入无效或已取消。此次请求未获批准。') },
              });
            }
            return { action: 'cancel', content: null };
          } finally {
            pendingInputId = undefined;
            session.pending.userAnswerResolve = undefined;
            session.pending.userAnswerReject = undefined;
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
        await textRender.boundary();
        if (!active || signal?.aborted) throw new Error('Inactive turn');
        const ui = { toolCallId: callId, toolName: name, input: args };
        if (name !== 'ask_user') onToolCallStartV2(session, ui);
        try {
          const input = definition.inputSchema.parse(args);
          const output = await definition.execute(input, {
            experimental_context: session,
            imageSupport,
            abortSignal: signal,
            toolCallId: callId,
            messages,
          });
          if (!active || signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
          if (name !== 'ask_user') onToolCallEndV2(session, { ...ui, output });
          const { dataUrl, ...rest } = output && typeof output === 'object' && !Array.isArray(output) ? output : { value: output };
          const contentItems: any[] = [{ type: 'inputText', text: JSON.stringify(rest) }];
          if (imageSupport && typeof dataUrl === 'string' && dataUrl.startsWith('data:image/'))
            contentItems.push({ type: 'inputImage', imageUrl: dataUrl });
          return { success: true, contentItems };
        } catch (error) {
          const message = signal?.aborted ? '操作已取消。' : (error as Error).message;
          if (active && !signal?.aborted) onToolCallEndV2(session, { ...ui, output: { error: message } });
          return { success: false, contentItems: [{ type: 'inputText', text: message }] };
        }
      })();
      toolResults.set(key, work);
      if (writeKey) writeResults.set(writeKey, work);
      return work;
    });
    const appItems = new Set<string>();
    const completedAppItems = new Set<string>();
    listener = (message) => {
      if (!active || signal?.aborted) return;
      const params = message.params || {};
      if (message.method === 'client/disconnected') {
        rejectDone(new Error(codexString('codex-error-turn-disconnected', 'Codex 连接中断，未自动重试。')));
        return;
      }
      if (params.threadId !== threadId) return;
      if (params.turnId && currentTurnId && params.turnId !== currentTurnId) return;
      if (message.method === 'serverRequest/resolved' && params.requestId === pendingInputId)
        session.pending.userAnswerReject?.(new DOMException('Request resolved', 'AbortError'));
      if (appIds.length && ['item/started', 'item/completed'].includes(message.method || '') && params.item?.type === 'mcpToolCall') {
        clearTimeout(responseTimer);
        const item = params.item;
        const ui = {
          toolCallId: item.id,
          toolName: `${item.appContext?.appName || item.server}: ${item.tool}`,
          input: redactAppValue(item.arguments),
        };
        void textRender
          .boundary(() => {
            if (!active || signal?.aborted || completedAppItems.has(item.id)) return;
            if (!appItems.has(item.id)) {
              appItems.add(item.id);
              onToolCallStartV2(session, ui);
            }
            if (message.method === 'item/completed') {
              completedAppItems.add(item.id);
              const failed = item.status !== 'completed' || item.error || item.result?.isError;
              onToolCallEndV2(session, {
                ...ui,
                output: failed ? { error: redactAppValue(item.error || item.result || item.status) } : redactAppValue(item.result),
              });
            }
          })
          .catch(rejectDone);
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
        // A resumed/forked thread may already have usage. Establish its baseline
        // from the first model request, then count every tool-loop step in this turn.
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
        if (params.item.phase) textPhases.set(params.item.id, params.item.phase);
      } else if (message.method === 'item/agentMessage/delta') {
        const key = params.itemId || 'agent';
        const text = (textItems.get(key) || '') + params.delta;
        textItems.set(key, text);
        fullText = [...textItems.values()].join('\n\n');
        if (!translation) textRender.update(key, text);
      } else if (message.method === 'item/completed' && params.item?.type === 'agentMessage') {
        const key = params.item.id || 'agent';
        if (params.item.phase) textPhases.set(key, params.item.phase);
        const text = typeof params.item.text === 'string' ? params.item.text : textItems.get(key) || '';
        textItems.set(key, text);
        fullText = [...textItems.values()].join('\n\n');
        if (!translation) textRender.update(key, text);
      } else if (message.method === 'error') {
        const diagnostic = formatCodexRuntimeError(params);
        Zotero.debug?.(`[zaibar-codex] app-server error: ${diagnostic.message}`);
        // App Server uses willRetry for transient transport/service failures.
        // Keep the turn alive in that case; rejecting here made a recoverable
        // retry look like a permanent account/network failure in Zotero.
        if (!params.willRetry) rejectDone(new Error(diagnostic.message));
      } else if (message.method === 'item/started' && params.item?.type === 'reasoning') {
        reasoningSummary = '';
        reasoning = true;
        void textRender.boundary(() => onReasoningStartV2(session)).catch(rejectDone);
        const summary = reasoningSummaryText(params.item.summary);
        if (summary) {
          reasoningSummary = summary;
          void textRender.boundary(() => onReasoningDeltaV2(session, summary)).catch(rejectDone);
        }
      } else if (message.method === 'item/reasoning/summaryTextDelta') {
        if (!reasoning) {
          reasoning = true;
          void textRender.boundary(() => onReasoningStartV2(session)).catch(rejectDone);
        }
        const delta = typeof params.delta === 'string' ? params.delta : '';
        if (delta) {
          const append = delta.startsWith(reasoningSummary) ? delta.slice(reasoningSummary.length) : delta === reasoningSummary ? '' : delta;
          if (append) {
            reasoningSummary += append;
            void textRender.boundary(() => onReasoningDeltaV2(session, append)).catch(rejectDone);
          }
        }
      } else if (message.method === 'item/reasoning/summaryPartAdded') {
        const summary = reasoningSummaryText(params.part);
        if (summary && !reasoningSummary.endsWith(summary)) {
          if (!reasoning) {
            reasoning = true;
            void textRender.boundary(() => onReasoningStartV2(session)).catch(rejectDone);
          }
          const delta = summary.startsWith(reasoningSummary) ? summary.slice(reasoningSummary.length) : `\n\n${summary}`;
          reasoningSummary += delta;
          void textRender.boundary(() => onReasoningDeltaV2(session, delta)).catch(rejectDone);
        }
      } else if (message.method === 'item/completed' && params.item?.type === 'reasoning') {
        const summary = reasoningSummaryText(params.item.summary);
        if (summary && summary !== reasoningSummary) {
          if (!reasoning) {
            reasoning = true;
            void textRender.boundary(() => onReasoningStartV2(session)).catch(rejectDone);
          }
          const delta = summary.startsWith(reasoningSummary) ? summary.slice(reasoningSummary.length) : `\n\n${summary}`;
          reasoningSummary += delta;
          void textRender.boundary(() => onReasoningDeltaV2(session, delta)).catch(rejectDone);
        }
        void textRender.boundary(() => onReasoningEndV2(session)).catch(rejectDone);
        reasoning = false;
      } else if (message.method === 'item/started' && params.item?.type === 'webSearch') {
        void textRender
          .boundary(() => onToolCallStartV2(session, { toolCallId: params.item.id, toolName: 'web_search', input: params.item.action || {} }))
          .catch(rejectDone);
      } else if (message.method === 'item/completed' && params.item?.type === 'webSearch') {
        void textRender
          .boundary(() => onToolCallEndV2(session, { toolCallId: params.item.id, toolName: 'web_search', output: params.item.action || {} }))
          .catch(rejectDone);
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
      session.pending.userAnswerReject?.(new DOMException('Cancelled', 'AbortError'));
      if (currentTurnId) void rpc!.request('turn/interrupt', { threadId, turnId: currentTurnId }).catch(() => undefined);
      rejectDone(new DOMException('Cancelled', 'AbortError'));
    };
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    timer = setTimeout(
      () => {
        session.pending.abortController?.abort();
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
    await textRender.boundary();
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (!fullText.trim()) throw new Error(codexString('codex-error-empty-response', 'Codex 已结束请求，但没有返回文字。请刷新账号与模型后重试。'));
    if (reasoning) onReasoningEndV2(session);
    if (translation) {
      let result: unknown;
      try {
        result = JSON.parse(fullText);
      } catch {
        throw new Error(codexString('codex-error-translation-invalid', 'Codex 未返回有效的翻译结果。'));
      }
      const normalized = normalizeTranslationResultCandidate(result, translation.selectedText);
      if (!normalized) throw new Error(codexString('codex-error-translation-incomplete', 'Codex 翻译结果不完整，请重试。'));
      onTranslationResultV2(session, normalized);
    } else {
      await textRender.flush();
      const assistantText = stripToolAnswerMarker(fullText);
      if (session.pending.messagePop) (session.pending.messagePop as HTMLElement).dataset.markdown = assistantText;
      binding.context =
        toolContext +
        contextFingerprint([
          ...session.conversationHistory,
          ...(session.pending.userMessage ? [session.pending.userMessage] : []),
          ...(assistantText ? [{ role: 'assistant', content: assistantText }] : []),
        ]);
      session.codex = binding;
    }
    completed = true;
    onLLMStreamEndV2(session, turnUsage);
  } catch (error) {
    active = false;
    textRender.dispose();
    session.pending.userAnswerReject?.(new DOMException('Cancelled', 'AbortError'));
    if (turnStarted && rpc && currentTurnId) void rpc.request('turn/interrupt', { threadId, turnId: currentTurnId }).catch(() => undefined);
    await textRender.flush().catch(() => undefined);
    if (signal?.aborted || (error as Error).name === 'AbortError' || (error as Error).name === 'FullTextRequestCancelledError')
      onLLMStreamEndV2(session, turnUsage, true);
    else onLLMStreamErrorV2({ session, error: (error as Error).message });
  } finally {
    active = false;
    textRender.dispose();
    clearTimeout(timer);
    clearTimeout(responseTimer);
    if (abort) signal?.removeEventListener('abort', abort);
    if (rpc && listener) rpc.listeners.delete(listener);
    if (rpc && threadId) {
      routeRequests(rpc).delete(threadId);
      void rpc.request('thread/unsubscribe', { threadId }).catch(() => undefined);
    }
    if (!completed && !translation) {
      session.codex = undefined;
      addon.chatManager.persistActiveContext(session);
    }
  }
}
