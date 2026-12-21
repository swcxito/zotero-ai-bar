/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * llm.ts
 *
 * This file is part of Zotero AI Bar.
 * Zotero AI Bar - A handy AI assistant integration for Zotero
 *
 * Copyright (c) 2026. swcxito <120201848+swcxito@users.noreply.github.com>
 *
 * Zotero AI Bar is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 * Zotero AI Bar is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with Foobar. If not, see <https://www.gnu.org/licenses/>.
 *
 * Repository: https://github.com/swcxito/zotero-ai-bar
 */

import {
  APICallError,
  InvalidPromptError,
  JSONParseError,
  LoadAPIKeyError,
  LoadSettingError,
  NoContentGeneratedError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  Output,
  RetryError,
  ToolLoopAgent,
  TypeValidationError,
  UnsupportedFunctionalityError,
  isStepCount,
  parsePartialJson,
  streamText,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
  type TimeoutConfiguration,
} from 'ai';
import {
  checkModelSupportsImage,
  getActiveModelContextLimit,
  getModelMetadata,
  getModelStructuredOutputSupport,
  PROVIDER_ENV_KEY_MAP,
  resolveApiUrl,
  type ModelSelect,
  type ProviderId,
} from '../utils/providers';
import { getPref } from '../utils/prefs';
import { codexString } from './codex/i18n';
import type { Session, TokenUsage } from './chatManager';
import { beginTurnDisplay, type TurnDisplayHandle } from '../ui/hosts/chat/chatUI';
import { ensureWebStreamsGlobals } from '../utils/webStreamsGlobals';
import { createUnifiedStreamRunner, toTranslationData, type UnifiedStreamRunner } from './uiMessageStream';
import type { ChatMessageSnapshot } from '../types/chatUIMessage';
import { buildTools, createAgentToolsContext, type AgentRuntimeContext, type AgentToolsContext } from './agentTools';
import { resolveNativeWebSearchKind } from '../utils/nativeWebSearch';
import { carryGlobalReaderContext } from '../utils/globalReaderContext';
import {
  extractTranslationFallback,
  normalizeTranslationResultCandidate,
  repairTranslationResult,
  translationWireSchema,
  type TranslationRequestMeta,
  type TranslationResult,
} from '../utils/translation';
import {
  buildCompactionPrompt,
  calculateContextBudget,
  COMPACTION_SUMMARY_MAX_TOKENS,
  createCheckpointMessage,
  isContextOverflowError,
  planContextCompaction,
  pruneHistoricalToolResults,
} from './contextCompaction';
import { commitTurnHistory, isCurrentRequest, sanitizePersistedContextMessages, type RequestToken } from './turnHistory';
import { buildApiTurnTokenUsage } from '../utils/tokenUsage';

const SDK_CACHE: Record<string, any> = {};

const MAX_AGENT_ITERATIONS = 30;

/** Tools that mutate external/library state and must never be silently replayed. */
const SIDE_EFFECT_TOOL_NAMES = new Set(['add_paper']);

/** Models/providers that rejected response_format=json_object / json_schema this session. */
const STRUCTURED_OUTPUT_UNSUPPORTED_MODELS = new Set<string>();

export type ReasoningEffort = Session['thinkingEffort'];
export type SdkReasoningOption = 'provider-default' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

let preloadLLMRuntimePromise: Promise<void> | undefined;

if (typeof Zotero !== 'undefined') Zotero.debug?.('[zaibar-llm] module loaded');

function debugLog(message: string): void {
  if (typeof Zotero !== 'undefined') Zotero.debug?.(message);
}

function logInfo(...args: unknown[]): void {
  if (typeof ztoolkit !== 'undefined') ztoolkit.log(...args);
}

export async function preloadLLMRuntime() {
  debugLog('[zaibar-llm] preloadLLMRuntime called');
  if (!preloadLLMRuntimePromise) {
    preloadLLMRuntimePromise = (async () => {
      ensureWebStreamsGlobals();
      debugLog('[zaibar-llm] ai SDK ready, streamText=' + typeof streamText);
    })().catch((error) => {
      preloadLLMRuntimePromise = undefined;
      debugLog('[zaibar-llm] preloadLLMRuntime failed: ' + (error?.message || error));
      throw error;
    });
  }

  await preloadLLMRuntimePromise;
  debugLog('[zaibar-llm] preloadLLMRuntime done');
}

export function clearStructuredOutputUnsupportedCache(): void {
  STRUCTURED_OUTPUT_UNSUPPORTED_MODELS.clear();
}

export function mergePromptCacheProviderOptions(providerOptions: Record<string, any>, providerId: string, cacheKey: string): Record<string, any> {
  const result = { ...providerOptions };
  if (providerId === 'openai') {
    result.openai = { ...result.openai, promptCacheKey: cacheKey };
  } else if (providerId === 'anthropic') {
    result.anthropic = { ...result.anthropic, cacheControl: { type: 'ephemeral' } };
  }
  return result;
}

/**
 * Resolve the SDK package identifier (`npm`) for a provider/model selection.
 * Falls back to `@ai-sdk/openai-compatible` for custom providers.
 */
export function resolveProviderNpm(selection: Pick<ModelSelect, 'providerId'>): string | undefined {
  const commonProvider = typeof addon !== 'undefined' ? addon.data?.commonProviders?.[selection.providerId] : undefined;
  if (commonProvider?.npm) return commonProvider.npm;
  switch (selection.providerId) {
    case 'openai':
      return '@ai-sdk/openai';
    case 'anthropic':
    case 'minimax':
    case 'minimax-cn':
    case 'minimax-coding-plan':
    case 'minimax-cn-coding-plan':
      return '@ai-sdk/anthropic';
    case 'google':
      return '@ai-sdk/google';
    case 'google-vertex':
      return '@ai-sdk/google-vertex';
    case 'google-vertex-anthropic':
      return '@ai-sdk/google-vertex/anthropic';
    case 'azure':
    case 'azure-cognitive-services':
      return '@ai-sdk/azure';
    case 'amazon-bedrock':
      return '@ai-sdk/amazon-bedrock';
    case 'xai':
      return '@ai-sdk/xai';
    case 'openrouter':
      return '@openrouter/ai-sdk-provider';
    default:
      return '@ai-sdk/openai-compatible';
  }
}

/**
 * OpenAI-compatible and custom gateway endpoints occasionally mishandle the
 * separated `instructions` / `system` option when system content is empty or
 * re-ordered. Keep our trusted system message inside `messages` with
 * `allowSystemInMessages: true` for those endpoints, and use AI SDK 7's
 * top-level `instructions` option for native providers.
 */
export function usesTrustedSystemInMessages(npm: string | undefined): boolean {
  return !npm || npm === '@ai-sdk/openai-compatible' || npm === 'ai-gateway-provider';
}

export function splitSystemAndConversationMessages(messages: readonly ModelMessage[]): {
  instructions?: string;
  messages: ModelMessage[];
} {
  const systemParts: string[] = [];
  const rest: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role === 'system') {
      if (typeof message.content === 'string' && message.content.length > 0) systemParts.push(message.content);
    } else {
      rest.push(message);
    }
  }
  return {
    instructions: systemParts.length ? systemParts.join('\n\n') : undefined,
    messages: rest,
  };
}

/**
 * Build prompt options without duplicating or dropping system instructions.
 */
export function buildPromptTransportOptions(
  messages: readonly ModelMessage[],
  npm: string | undefined
): { instructions?: string; messages: ModelMessage[]; allowSystemInMessages?: true } {
  const { instructions, messages: conversationMessages } = splitSystemAndConversationMessages(messages);
  if (usesTrustedSystemInMessages(npm) && instructions) {
    return {
      messages: [{ role: 'system', content: instructions }, ...conversationMessages],
      allowSystemInMessages: true,
    };
  }
  return {
    ...(instructions ? { instructions } : {}),
    messages: conversationMessages,
  };
}

/**
 * Separate stream-level timeouts from user cancellation, active reasoning,
 * user-facing prompts (`ask_user`), manual PDF selection (`read`), and long
 * downloads (`add_paper`). Never apply a uniform short total/step timeout.
 */
export function buildTimeoutConfig(params: {
  kind: 'chat' | 'agent' | 'translation' | 'compaction';
  effort?: ReasoningEffort;
}): TimeoutConfiguration<any> {
  const reasoningActive = params.effort !== undefined && params.effort !== 'none';
  if (params.kind === 'compaction') {
    return {
      firstChunkMs: 60_000,
      chunkMs: 45_000,
    };
  }
  if (params.kind === 'translation') {
    return {
      firstChunkMs: reasoningActive ? 120_000 : 60_000,
      chunkMs: 60_000,
    };
  }
  const base: TimeoutConfiguration<any> = {
    firstChunkMs: reasoningActive ? 180_000 : 90_000,
    chunkMs: reasoningActive ? 90_000 : 60_000,
  };
  if (params.kind === 'agent') {
    // Only bound non-interactive local/search tools; ask_user, read (manual PDF
    // picker), capture_page, and add_paper intentionally have no forced timeout.
    base.tools = {
      grepMs: 60_000,
      globMs: 30_000,
      treeMs: 30_000,
      get_selected_itemsMs: 15_000,
      search_papersMs: 45_000,
    };
  }
  return base;
}

async function summarizeCompactionHead(params: {
  model: LanguageModel;
  npm?: string;
  head: ModelMessage[];
  previousSummary?: string;
  abortSignal?: AbortSignal;
  session?: Session;
}): Promise<string> {
  let lastError: unknown;
  for (const toolOutputLimit of [2000, 500]) {
    try {
      const promptMessages = buildCompactionPrompt({
        previousSummary: params.previousSummary,
        messages: params.head,
        toolOutputLimit,
      });
      const promptTransport = buildPromptTransportOptions(promptMessages, params.npm);
      const result = streamText({
        model: params.model,
        ...promptTransport,
        abortSignal: params.abortSignal,
        timeout: buildTimeoutConfig({ kind: 'compaction' }),
        maxOutputTokens: COMPACTION_SUMMARY_MAX_TOKENS,
        maxRetries: 1,
        streamRetries: 0,
      });
      const summary = (await result.text).trim();
      try {
        const compactionUsage = await result.usage;
        params.session?.usageTracker.recordCompaction(compactionUsage);
      } catch {
        // Compaction usage accounting is advisory.
      }
      if (summary) return summary;
      lastError = new Error('Compaction returned an empty checkpoint.');
    } catch (error) {
      if (params.abortSignal?.aborted) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error('Context compaction failed.');
}

export async function compactRequestMessages(params: {
  messages: ModelMessage[];
  session: Session;
  model: LanguageModel;
  npm?: string;
  tools?: Record<string, any>;
  outputAllowance?: number;
  force?: boolean;
  contextLimit?: number;
}): Promise<{ messages: ModelMessage[]; changed: boolean; summarized: boolean }> {
  const contextLimit = params.contextLimit ?? getActiveModelContextLimit();
  const initialBudget = calculateContextBudget({
    messages: params.messages,
    contextLimit,
    outputAllowance: params.outputAllowance ?? COMPACTION_SUMMARY_MAX_TOKENS,
    tools: params.tools,
  });
  debugLog(
    `[zaibar-compaction] estimated=${initialBudget.estimatedInputTokens}, threshold=${initialBudget.thresholdTokens}, mode=${params.session.effectiveChatMode}`
  );
  if (!params.force && !initialBudget.shouldCompact) {
    return { messages: params.messages, changed: false, summarized: false };
  }

  const systemMessages = params.messages.filter((message) => message.role === 'system');
  const rawConversationMessages = params.messages.filter((message) => message.role !== 'system');

  // Step 1: Trim oversized historical tool outputs via SDK `mapToolResults`
  // before escalating to a summarization call. Never mutates original messages.
  const prunedConversationMessages = pruneHistoricalToolResults(rawConversationMessages);
  const prunedAny = prunedConversationMessages.some((msg, idx) => msg !== rawConversationMessages[idx]);
  if (prunedAny && !params.force) {
    const prunedCombined = [...systemMessages, ...prunedConversationMessages];
    const prunedBudget = calculateContextBudget({
      messages: prunedCombined,
      contextLimit,
      outputAllowance: params.outputAllowance ?? COMPACTION_SUMMARY_MAX_TOKENS,
      tools: params.tools,
    });
    if (!prunedBudget.shouldCompact) {
      debugLog(`[zaibar-compaction] pruned historical tool results: ${initialBudget.estimatedInputTokens} -> ${prunedBudget.estimatedInputTokens}`);
      return { messages: prunedCombined, changed: true, summarized: false };
    }
  }

  const conversationMessages = prunedAny ? prunedConversationMessages : rawConversationMessages;
  const plan = planContextCompaction(conversationMessages, {
    mode: params.session.effectiveChatMode,
    contextRounds: params.session.effectiveChatMode === 'agent' ? undefined : (getPref('chat.contextRounds') ?? 8),
    contextLimit,
    force: params.force,
  });
  if (!plan?.head.length) {
    if (prunedAny) return { messages: [...systemMessages, ...conversationMessages], changed: true, summarized: false };
    return { messages: params.messages, changed: false, summarized: false };
  }

  const tail = params.session.kind === 'global-agent' ? carryGlobalReaderContext(plan.head, plan.tail) : plan.tail;
  const summary = await summarizeCompactionHead({
    model: params.model,
    npm: params.npm,
    head: plan.head,
    previousSummary: plan.previousSummary,
    abortSignal: params.session.pending.abortController?.signal,
    session: params.session,
  });
  const checkpointMessage = createCheckpointMessage(summary);
  const currentTurnStart = tail.map((message) => message.role).lastIndexOf('user');
  const completedTail = plan.intraTurn ? [] : currentTurnStart >= 0 ? tail.slice(0, currentTurnStart) : tail;
  const completedTailRounds = completedTail.filter((message) => message.role === 'user').length;
  const coveredTurn = params.session.persistedTurns.at(-(completedTailRounds + 1));
  params.session.conversationHistory = [checkpointMessage, ...completedTail];
  if (params.session.lastTurnSnapshot) {
    params.session.lastTurnSnapshot.historyLengthBeforeTurn = params.session.conversationHistory.length;
  }
  params.session.contextCheckpoint = {
    summary,
    coveredThroughTurnId: coveredTurn?.id ?? params.session.contextCheckpoint?.coveredThroughTurnId,
    createdAt: Date.now(),
    recentTail: sanitizePersistedContextMessages(completedTail),
  };
  if (typeof addon !== 'undefined') addon.chatManager?.persistActiveContext?.(params.session);
  debugLog(`[zaibar-compaction] checkpoint created, head=${plan.head.length}, tail=${tail.length}, intraTurn=${Boolean(plan.intraTurn)}`);
  return { messages: [...systemMessages, checkpointMessage, ...tail], changed: true, summarized: true };
}

export interface AgentRunDependencies {
  model: LanguageModel;
  selection: ModelSelect;
  messages: ModelMessage[];
  session: Session;
  token: RequestToken;
  tools: Record<string, any>;
  toolsContext: AgentToolsContext;
  providerOptions: Record<string, any>;
  reasoning?: SdkReasoningOption;
  maxOutputTokens?: number;
  contextLimit?: number;
  /** Host display handle from `beginTurnDisplay`; headless tests may omit it. */
  display?: TurnDisplayHandle;
  onSnapshot?: (snapshot: ChatMessageSnapshot) => void;
  onEnd?: (session: Session, usage?: TokenUsage, aborted?: boolean, token?: RequestToken) => void;
  onError?: (data: { session: Session; error: string; token?: RequestToken }) => void;
}

export interface AgentRunOutcome {
  aborted: boolean;
  failed: boolean;
  error?: unknown;
  finishReason?: string;
  finalText: string;
  usage?: TokenUsage;
  responseMessages?: ModelMessage[];
  snapshot?: ChatMessageSnapshot;
}

function createHeadlessRunner(session: Session, token: RequestToken, onSnapshot?: (snapshot: ChatMessageSnapshot) => void): UnifiedStreamRunner {
  return createUnifiedStreamRunner({
    sessionId: session.id,
    requestId: token.requestId,
    messageId: `headless-${token.requestId}`,
    backend: 'api',
    coalesceMs: 0,
    onSnapshot: (snap) => onSnapshot?.(snap),
  });
}

/**
 * Business-layer execution for multi-step Agent turns (`ToolLoopAgent`).
 * Exclusively owns `result.responseMessages`, `result.usage`, `result.finalStep`,
 * `commitTurnHistory`, `SessionUsageTracker`, overflow compaction retry/rollback,
 * and `toolsContext` / `runtimeContext`, while routing UI streaming solely
 * through AI SDK 7's `toUIMessageStream` + `readUIMessageStream`.
 */
export async function executeAgentTurn(deps: AgentRunDependencies): Promise<AgentRunOutcome> {
  const { model, selection, session, token, tools, toolsContext, providerOptions, reasoning, maxOutputTokens } = deps;
  const npm = resolveProviderNpm(selection);
  const runner = deps.display?.runner ?? session.pending.streamRunner ?? createHeadlessRunner(session, token, deps.onSnapshot);
  session.pending.streamRunner = runner;
  const maxOutputTokensSetting = maxOutputTokens === undefined ? {} : { maxOutputTokens };
  const reasoningSetting = reasoning === undefined ? {} : { reasoning };
  const effectiveEffort = session.pending.thinkingEffortOverride ?? session.thinkingEffort;

  async function finishDisplay(opts: { usage?: TokenUsage; aborted?: boolean; error?: string }): Promise<ChatMessageSnapshot> {
    if (deps.display) {
      return deps.display.finish(opts);
    }
    if (!runner.chunks.closed) {
      if (opts.error !== undefined) runner.chunks.fail(opts.error);
      else if (opts.aborted) runner.chunks.abort();
      else runner.chunks.finish();
    }
    const snap = await runner.done;
    if (opts.error !== undefined) deps.onError?.({ session, error: opts.error, token });
    else deps.onEnd?.(session, opts.usage, opts.aborted, token);
    return snap;
  }

  const compactedInitial = await compactRequestMessages({
    messages: deps.messages,
    session,
    model,
    npm,
    tools,
    outputAllowance: maxOutputTokens,
    contextLimit: deps.contextLimit,
  });
  const initialSplit = splitSystemAndConversationMessages(compactedInitial.messages);
  const systemContent =
    initialSplit.instructions ?? (typeof session.pending.systemMessage?.content === 'string' ? session.pending.systemMessage.content : undefined);
  session.pending.isAgentMode = true;

  let agentInputMessages = initialSplit.messages;
  let latestStepMessages = agentInputMessages;
  let retryHistory: ModelMessage[] | undefined;
  let retryCheckpoint = session.contextCheckpoint;
  let hasExecutedSideEffectTool = false;
  const loggedToolStarts = new Set<string>();
  const loggedToolEnds = new Set<string>();

  const timeout = buildTimeoutConfig({ kind: 'agent', effort: effectiveEffort });

  for (let attempt = 0; attempt < 2; attempt++) {
    let runtimeContext: AgentRuntimeContext = {
      sessionId: session.id,
      requestId: token.requestId,
      sessionKind: session.kind,
      chatMode: session.effectiveChatMode,
      compactionCount: compactedInitial.summarized ? 1 : 0,
    };

    const agent = new ToolLoopAgent({
      model,
      ...(systemContent ? { instructions: systemContent } : {}),
      tools,
      toolsContext: toolsContext as any,
      runtimeContext,
      toolChoice: 'auto',
      stopWhen: isStepCount(MAX_AGENT_ITERATIONS),
      timeout,
      prepareStep: async ({ messages: stepMessages, runtimeContext: currentRuntime }) => {
        if (!isCurrentRequest(session, token)) return undefined;
        const synthetic = systemContent ? ([{ role: 'system', content: systemContent }, ...stepMessages] as ModelMessage[]) : stepMessages;
        const prepared = await compactRequestMessages({
          messages: synthetic,
          session,
          model,
          npm,
          tools,
          outputAllowance: maxOutputTokens,
          contextLimit: deps.contextLimit,
        });
        const nextMessages = prepared.messages.filter((message) => message.role !== 'system');
        latestStepMessages = nextMessages;
        if (!prepared.changed) return undefined;
        runtimeContext = {
          ...(currentRuntime ?? runtimeContext),
          compactionCount: ((currentRuntime as AgentRuntimeContext | undefined)?.compactionCount ?? 0) + (prepared.summarized ? 1 : 0),
        };
        return { messages: nextMessages, runtimeContext };
      },
      onStepEnd: ({ usage, stepNumber }) => {
        if (!isCurrentRequest(session, token)) return;
        session.usageTracker.onStepEnd({ usage, stepNumber });
      },
      onToolExecutionStart: ({ toolCall }) => {
        if (SIDE_EFFECT_TOOL_NAMES.has(toolCall.toolName)) hasExecutedSideEffectTool = true;
        if (loggedToolStarts.has(toolCall.toolCallId)) return;
        loggedToolStarts.add(toolCall.toolCallId);
        debugLog(`[zaibar-tool] start ${toolCall.toolName} (${toolCall.toolCallId})`);
      },
      onToolExecutionEnd: (event) => {
        const { toolCall, toolOutput } = event;
        if (loggedToolEnds.has(toolCall.toolCallId)) return;
        loggedToolEnds.add(toolCall.toolCallId);
        const ok = toolOutput.type === 'tool-result';
        const ms = typeof (event as any).toolExecutionMs === 'number' ? Math.round((event as any).toolExecutionMs) : 0;
        debugLog(`[zaibar-tool] end ${toolCall.toolName} (${toolCall.toolCallId}) ok=${ok} ${ms}ms`);
      },
      providerOptions,
      ...reasoningSetting,
      ...maxOutputTokensSetting,
      maxRetries: 2,
    });

    const result = await agent.stream({
      messages: agentInputMessages,
      abortSignal: token.abortController?.signal,
    });

    const pumped = await runner.pumpSdkStream({
      stream: result.stream,
      tools,
      abortSignal: token.abortController?.signal,
      isCurrent: () => isCurrentRequest(session, token),
      formatError: buildErrorMessage,
      deferContextOverflow: attempt === 0,
      hasSideEffect: () => hasExecutedSideEffectTool,
      isContextOverflow: isContextOverflowError,
    });

    if (attempt === 0 && pumped.contextOverflowBeforeOutput && !pumped.hadVisibleOutput && !hasExecutedSideEffectTool) {
      debugLog('[zaibar-compaction] Agent provider overflow before output; compacting and retrying once');
      retryHistory = session.conversationHistory.map((message) => ({ ...message })) as ModelMessage[];
      retryCheckpoint = session.contextCheckpoint;
      const prepared = await compactRequestMessages({
        messages: systemContent ? ([{ role: 'system', content: systemContent }, ...latestStepMessages] as ModelMessage[]) : latestStepMessages,
        session,
        model,
        npm,
        tools,
        outputAllowance: maxOutputTokens,
        force: true,
        contextLimit: deps.contextLimit,
      });
      if (!prepared.changed) {
        const snap = await finishDisplay({ error: buildErrorMessage(pumped.error) });
        return { aborted: false, failed: true, error: pumped.error, finalText: snap.answerMarkdown, snapshot: snap };
      }
      agentInputMessages = prepared.messages.filter((message) => message.role !== 'system');
      const currentTurnStart = agentInputMessages.map((message) => message.role).lastIndexOf('user');
      session.pending.agentResumeMessages = currentTurnStart >= 0 ? agentInputMessages.slice(currentTurnStart + 1) : [];
      continue;
    }

    if (pumped.aborted) {
      if (attempt === 1 && retryHistory) {
        session.conversationHistory = retryHistory;
        session.contextCheckpoint = retryCheckpoint;
        if (typeof addon !== 'undefined') addon.chatManager?.persistActiveContext?.(session);
      }
      const snap = await finishDisplay({ aborted: true });
      return { aborted: true, failed: true, finalText: snap.answerMarkdown, snapshot: snap };
    }

    if (pumped.error) {
      if (attempt === 1 && retryHistory) {
        session.conversationHistory = retryHistory;
        session.contextCheckpoint = retryCheckpoint;
        if (typeof addon !== 'undefined') addon.chatManager?.persistActiveContext?.(session);
      }
      const snap = await finishDisplay({ error: buildErrorMessage(pumped.error) });
      return { aborted: false, failed: true, error: pumped.error, finalText: snap.answerMarkdown, snapshot: snap };
    }

    let responseMessages: ModelMessage[] | undefined;
    let totalUsage: LanguageModelUsage | undefined;
    let finalStepUsage: LanguageModelUsage | undefined;
    let finishReason: string | undefined;

    try {
      responseMessages = (await result.responseMessages) as ModelMessage[];
    } catch (error) {
      logInfo('[llm] failed to resolve agent responseMessages:', error);
    }
    try {
      totalUsage = await result.usage;
    } catch (error) {
      logInfo('[llm] failed to resolve agent usage:', error);
    }
    try {
      finalStepUsage = (await result.finalStep)?.usage;
    } catch (error) {
      logInfo('[llm] failed to resolve agent finalStep usage:', error);
    }
    try {
      finishReason = await result.finishReason;
    } catch {
      // Advisory.
    }

    if (!isCurrentRequest(session, token)) {
      const snap = await finishDisplay({ aborted: true });
      return { aborted: true, failed: true, finalText: snap.answerMarkdown, snapshot: snap };
    }

    runner.chunks.flushBuffered();
    const previewFinalText = runner.getLatestSnapshot().answerMarkdown;

    if (Array.isArray(responseMessages) && responseMessages.length > 0) {
      commitTurnHistory(session, {
        token,
        userMessage: session.pending.userMessage,
        resumeMessages: session.pending.agentResumeMessages,
        responseMessages,
      });
    } else if (previewFinalText) {
      commitTurnHistory(session, {
        token,
        userMessage: session.pending.userMessage,
        resumeMessages: session.pending.agentResumeMessages,
        assistantText: previewFinalText,
      });
    }

    const usage = buildApiTurnTokenUsage({
      totalUsage,
      finalStepUsage,
      tracker: session.usageTracker,
      currentMessages: [...agentInputMessages, ...(responseMessages ?? [])],
      tools,
    });
    const cacheRead = totalUsage?.inputTokenDetails?.cacheReadTokens;
    if (typeof cacheRead === 'number') {
      debugLog(`[zaibar-cache] agent cacheReadTokens=${cacheRead}`);
    }

    const snap = await finishDisplay({ usage });
    return {
      aborted: false,
      failed: false,
      finishReason,
      finalText: snap.answerMarkdown,
      usage,
      responseMessages,
      snapshot: snap,
    };
  }

  return { aborted: false, failed: true, finalText: '' };
}

export async function streamLLMV2(messagesOrPromise: ModelMessage[] | Promise<ModelMessage[]>, session: Session) {
  debugLog('[zaibar-llm] streamLLMV2 started, session=' + session.id);
  const token = session.ensureRequestToken();
  let display: TurnDisplayHandle | undefined;
  let streamErrorHandled = false;

  try {
    await preloadLLMRuntime();
    if (!isCurrentRequest(session, token)) return;
    display = beginTurnDisplay(session, 'api', token);
    const selection = resolveModelSelection();
    const model = await createModel(selection);
    if (!isCurrentRequest(session, token)) {
      await display.finish({ aborted: true });
      return;
    }
    const npm = resolveProviderNpm(selection);
    const modelSettings = buildModelSettings(selection);
    let messages = await messagesOrPromise;
    if (!isCurrentRequest(session, token)) {
      await display.finish({ aborted: true });
      return;
    }

    const effectiveEffort = session.pending.thinkingEffortOverride ?? session.thinkingEffort;
    const { providerOptions, reasoning, maxOutputTokens } = buildRequestSettings(selection, effectiveEffort, session);
    const maxOutputTokensSetting = maxOutputTokens === undefined ? {} : { maxOutputTokens };
    const reasoningSetting = reasoning === undefined ? {} : { reasoning };

    const agentEnabled = session.effectiveChatMode === 'agent';
    const nativeSearchTools = await buildNativeWebSearchTools(selection, agentEnabled);
    const tools = agentEnabled ? { ...buildTools(session.kind), ...(nativeSearchTools ?? {}) } : nativeSearchTools;

    if (agentEnabled) {
      debugLog('[zaibar-llm] using ToolLoopAgent');
      const toolsContext = createAgentToolsContext(session, {
        imageSupport: checkModelSupportsImage(selection),
        turnSignal: token.abortController?.signal,
      });
      await executeAgentTurn({
        model,
        selection,
        messages,
        session,
        token,
        tools: tools ?? {},
        toolsContext,
        providerOptions,
        reasoning,
        maxOutputTokens,
        display,
      });
      return;
    }

    debugLog('[zaibar-llm] consuming v7 stream via toUIMessageStream');
    const compacted = await compactRequestMessages({ messages, session, model, npm, tools, outputAllowance: maxOutputTokens });
    messages = compacted.messages;

    const historyBeforeOverflowRetry = session.conversationHistory.map((message) => ({ ...message })) as ModelMessage[];
    const checkpointBeforeOverflowRetry = session.contextCheckpoint;
    const timeout = buildTimeoutConfig({ kind: 'chat', effort: effectiveEffort });

    for (let attempt = 0; attempt < 2; attempt++) {
      let callbackError: unknown;
      const promptTransport = buildPromptTransportOptions(messages, npm);
      const result = streamText({
        model,
        ...promptTransport,
        abortSignal: token.abortController?.signal,
        timeout,
        ...(tools ? { tools } : {}),
        ...modelSettings,
        ...reasoningSetting,
        ...maxOutputTokensSetting,
        providerOptions,
        maxRetries: 2,
        streamRetries: 0,
        onStepEnd: ({ usage, stepNumber }) => {
          if (!isCurrentRequest(session, token)) return;
          session.usageTracker.onStepEnd({ usage, stepNumber });
        },
        onError: ({ error }: { error: unknown }) => {
          callbackError = error;
          debugLog('[zaibar-llm] streamText onError: ' + buildErrorMessage(error));
        },
      });

      const pumped = await display.runner.pumpSdkStream({
        stream: result.stream,
        tools,
        abortSignal: token.abortController?.signal,
        isCurrent: () => isCurrentRequest(session, token),
        formatError: buildErrorMessage,
        deferContextOverflow: attempt === 0,
        isContextOverflow: isContextOverflowError,
      });

      const failure = pumped.error ?? callbackError;
      const classified = failure ? classifyLLMError(failure, token.abortController?.signal) : undefined;
      if (pumped.aborted || token.abortController?.signal.aborted || classified?.kind === 'aborted') {
        if (attempt === 1) {
          session.conversationHistory = historyBeforeOverflowRetry;
          session.contextCheckpoint = checkpointBeforeOverflowRetry;
          if (typeof addon !== 'undefined') addon.chatManager?.persistActiveContext?.(session);
        }
        await display.finish({ aborted: true });
        break;
      }
      if (attempt === 0 && (pumped.contextOverflowBeforeOutput || (failure && !pumped.hadVisibleOutput && classified?.kind === 'context-overflow'))) {
        debugLog('[zaibar-compaction] provider overflow before output; compacting and retrying once');
        const forced = await compactRequestMessages({
          messages,
          session,
          model,
          npm,
          tools,
          outputAllowance: maxOutputTokens,
          force: true,
        });
        if (forced.changed) {
          messages = forced.messages;
          continue;
        }
      }
      if (failure) {
        if (attempt === 1) {
          session.conversationHistory = historyBeforeOverflowRetry;
          session.contextCheckpoint = checkpointBeforeOverflowRetry;
          if (typeof addon !== 'undefined') addon.chatManager?.persistActiveContext?.(session);
        }
        streamErrorHandled = true;
        await display.finish({ error: buildErrorMessage(failure) });
        break;
      }

      if (!isCurrentRequest(session, token)) {
        await display.finish({ aborted: true });
        break;
      }

      let totalUsage: LanguageModelUsage | undefined;
      let finalStepUsage: LanguageModelUsage | undefined;
      try {
        totalUsage = await result.usage;
      } catch (error: any) {
        debugLog('[zaibar-llm] usage fetch failed: ' + (error?.message || error));
      }
      try {
        finalStepUsage = (await result.finalStep)?.usage;
      } catch {
        // Advisory.
      }
      if (typeof totalUsage?.inputTokenDetails?.cacheReadTokens === 'number') {
        debugLog(`[zaibar-cache] cacheReadTokens=${totalUsage.inputTokenDetails.cacheReadTokens}`);
      }

      display.runner.chunks.flushBuffered();
      const assistantText = display.runner.getLatestSnapshot().answerMarkdown;
      commitTurnHistory(session, {
        token,
        userMessage: session.pending.userMessage,
        assistantText,
      });

      const usage = buildApiTurnTokenUsage({
        totalUsage,
        finalStepUsage,
        tracker: session.usageTracker,
        currentMessages: [...messages, ...(assistantText ? [{ role: 'assistant', content: assistantText } as ModelMessage] : [])],
        tools,
      });
      await display.finish({ usage });
      break;
    }
  } catch (error: any) {
    debugLog('[zaibar-llm] streamLLMV2 catch: ' + (error?.name || '') + ' ' + buildErrorMessage(error));
    if (error?.name === 'FullTextRequestCancelledError' || classifyLLMError(error, token.abortController?.signal).kind === 'aborted') {
      if (display) await display.finish({ aborted: true });
      return;
    }
    if (!streamErrorHandled) {
      await handleStreamError(session, error, token, display);
    }
  } finally {
    debugLog('[zaibar-llm] streamLLMV2 finally');
  }
}

export type TranslationAttempt = {
  output?: TranslationResult;
  rawText: string;
  plainText: boolean;
  partialTranslatedText?: string;
  partialOutput?: Record<string, any>;
  usage?: TokenUsage;
};

/**
 * Dedicated structured translation stream. It deliberately bypasses
 * session.chatMode, so agent tools and full-text behavior cannot affect the
 * reader's Translate action.
 */
export async function streamTranslationV2(
  messagesOrPromise: ModelMessage[] | Promise<ModelMessage[]>,
  session: Session,
  request: TranslationRequestMeta
) {
  debugLog('[zaibar-llm] streamTranslationV2 started, session=' + session.id);
  const token = session.ensureRequestToken();
  let display: TurnDisplayHandle | undefined;
  const ensureCurrent = () => {
    if (!isCurrentRequest(session, token)) throw new DOMException('Cancelled', 'AbortError');
  };
  try {
    await preloadLLMRuntime();
    ensureCurrent();
    display = beginTurnDisplay(session, 'api', token);
    const messages = await messagesOrPromise;
    ensureCurrent();
    const modelSelection = resolveModelSelection(request.modelKey);
    const model = await createModel(modelSelection);
    ensureCurrent();
    await executeTranslationTurn({ model, modelSelection, messages, session, request, token, display });
  } catch (error: any) {
    if (session.pending !== token.pending || session.pending.requestId !== token.requestId) return;
    if (isTranslationAbort(session, error, token)) {
      logTranslationDebug('request-aborted');
      if (display) await display.finish({ aborted: true });
      return;
    }
    logTranslationDebug('request-error', { error: buildErrorMessage(error) });
    debugLog('[zaibar-llm] streamTranslationV2 catch: ' + (error?.name || '') + ' ' + buildErrorMessage(error));
    await handleStreamError(session, error, token, display);
  }
}

export async function executeTranslationTurn(params: {
  model: LanguageModel;
  modelSelection: ModelSelect;
  messages: ModelMessage[];
  session: Session;
  request: TranslationRequestMeta;
  token?: RequestToken;
  display?: TurnDisplayHandle;
  onResult?: (session: Session, output: TranslationResult) => void;
  onEnd?: (session: Session, usage?: TokenUsage, aborted?: boolean, token?: RequestToken) => void;
}): Promise<TranslationResult> {
  const { model, modelSelection, messages, session, request } = params;
  const token = params.token ?? session.ensureRequestToken();
  const runner = params.display?.runner ?? session.pending.streamRunner ?? createHeadlessRunner(session, token);
  session.pending.streamRunner = runner;
  const translationId = `tr:${token.requestId}`;

  const emitResult = (output: TranslationResult) => {
    if (!runner.chunks.closed) {
      runner.chunks.pushTranslation(translationId, {
        data: toTranslationData(output),
        isToolTranslation: false,
        final: true,
        markdown: output.translatedText,
      });
    }
    params.onResult?.(session, output);
  };

  const finishUI = async (usage?: TokenUsage, aborted = false) => {
    if (params.display) {
      await params.display.finish({ usage, aborted });
    } else {
      if (!runner.chunks.closed) {
        if (aborted) runner.chunks.abort();
        else runner.chunks.finish();
      }
      await runner.done;
      params.onEnd?.(session, usage, aborted, token);
    }
  };

  const ensureCurrent = () => {
    if (!isCurrentRequest(session, token)) throw new DOMException('Cancelled', 'AbortError');
  };

  const chatThinkingEffort = session.pending.thinkingEffortOverride ?? session.thinkingEffort;
  const translationThinkingDepth = getPref('translate.thinkingDepth') === 'follow-chat' ? 'follow-chat' : 'minimum';
  const effectiveEffort = resolveTranslationThinkingEffort(translationThinkingDepth, chatThinkingEffort, modelSelection);
  const { providerOptions, reasoning, maxOutputTokens } = buildRequestSettings(modelSelection, effectiveEffort);
  const declaredStructuredSupport = getModelStructuredOutputSupport(modelSelection);
  logTranslationDebug('request-start', {
    model: getModelKey(modelSelection),
    declaredStructuredSupport,
    selectedTextLength: request.selectedText.length,
    targetLanguage: request.targetLanguage,
    chatMode: session.effectiveChatMode,
    translationThinkingDepth,
    thinkingEffort: effectiveEffort,
  });

  if (isQwenMtModel(modelSelection)) {
    return streamQwenMtTranslation({
      model,
      modelSelection,
      session,
      token,
      runner,
      translationId,
      providerOptions,
      maxOutputTokens,
      targetLanguage: request.targetLanguage,
      selectedText: request.selectedText,
      emitResult,
      finishUI,
    });
  }

  const attemptBase: Omit<TranslationAttemptParams, 'strict'> = {
    model,
    messages,
    session,
    token,
    runner,
    translationId,
    providerOptions,
    reasoning,
    maxOutputTokens,
    modelSelection,
    selectedText: request.selectedText,
    targetLanguage: request.targetLanguage,
    effort: effectiveEffort,
  };

  const first = await runTranslationAttempt({ ...attemptBase, strict: false });
  ensureCurrent();
  const firstOutput = first.output ?? repairTranslationResult(first.rawText);
  logTranslationAttempt('first-attempt-finished', first, firstOutput);
  if (firstOutput) {
    const normalized = normalizeTranslationFinal(firstOutput, request.selectedText, request.targetLanguage);
    emitResult(normalized);
    await finishUI(first.usage, false);
    return normalized;
  }

  const firstPlainText = first.plainText ? extractTranslationFallback(first.rawText) : undefined;
  if (firstPlainText) {
    logTranslationDebug('using-first-attempt-plain-text', { fallbackLength: firstPlainText.length });
    const result: TranslationResult = {
      textType: 'text',
      originalText: request.selectedText,
      targetLanguage: request.targetLanguage,
      translatedText: firstPlainText,
    };
    emitResult(result);
    await finishUI(first.usage, false);
    return result;
  }

  debugLog('[zaibar-llm] structured translation invalid; retrying once');
  const second = await runTranslationAttempt({ ...attemptBase, strict: true });
  ensureCurrent();
  const secondOutput = second.output ?? repairTranslationResult(second.rawText);
  logTranslationAttempt('second-attempt-finished', second, secondOutput);
  if (secondOutput) {
    const normalized = normalizeTranslationFinal(secondOutput, request.selectedText, request.targetLanguage);
    emitResult(normalized);
    await finishUI(second.usage, false);
    return normalized;
  }

  const partialOutput = pickBestPartialTranslation(first.partialOutput, second.partialOutput, request.selectedText, request.targetLanguage);
  if (partialOutput) {
    logTranslationDebug('using-best-partial-output', {
      textType: partialOutput.textType,
      translatedTextLength: partialOutput.translatedText.length,
    });
    emitResult(partialOutput);
    await finishUI(second.usage ?? first.usage, false);
    return partialOutput;
  }

  const fallback =
    first.partialTranslatedText ??
    second.partialTranslatedText ??
    extractTranslationFallback(first.rawText) ??
    extractTranslationFallback(second.rawText);
  if (!fallback) {
    logTranslationDebug('no-usable-translation', {
      first: describeTranslationAttempt(first),
      second: describeTranslationAttempt(second),
    });
    throw new Error('The model did not return a usable translation.');
  }
  logTranslationDebug('using-plain-text-fallback', { fallbackLength: fallback.length });
  const fallbackResult: TranslationResult = {
    textType: 'text',
    originalText: request.selectedText,
    targetLanguage: request.targetLanguage,
    translatedText: fallback,
  };
  emitResult(fallbackResult);
  await finishUI(second.usage ?? first.usage, false);
  return fallbackResult;
}

async function streamQwenMtTranslation(params: {
  model: LanguageModel;
  modelSelection: ModelSelect;
  session: Session;
  token: RequestToken;
  runner: UnifiedStreamRunner;
  translationId: string;
  providerOptions: Record<string, any>;
  maxOutputTokens?: number;
  targetLanguage: string;
  selectedText: string;
  emitResult: (output: TranslationResult) => void;
  finishUI: (usage?: TokenUsage, aborted?: boolean) => Promise<void>;
}): Promise<TranslationResult> {
  const ensureCurrent = () => {
    if (!isCurrentRequest(params.session, params.token)) throw new DOMException('Cancelled', 'AbortError');
  };
  let streamError: unknown;
  let reasoningOpen = false;
  const reasoningId = `tr-qwen-r:${params.token.requestId}`;
  const streamState = createQwenMtStreamState();
  const maxOutputTokensSetting = params.maxOutputTokens === undefined ? {} : { maxOutputTokens: params.maxOutputTokens };
  const result = streamText({
    model: params.model,
    messages: [{ role: 'user', content: buildQwenMtPrompt(params.targetLanguage, params.selectedText) }],
    abortSignal: params.token.abortController?.signal,
    timeout: buildTimeoutConfig({ kind: 'translation', effort: 'none' }),
    ...buildModelSettings(params.modelSelection),
    ...maxOutputTokensSetting,
    providerOptions: params.providerOptions,
    maxRetries: 2,
    streamRetries: 0,
    onError: ({ error }: { error: unknown }) => {
      streamError = error;
    },
  });

  try {
    for await (const part of result.stream) {
      ensureCurrent();
      if (part.type === 'abort') throw new DOMException('Cancelled', 'AbortError');
      switch (part.type) {
        case 'reasoning-start':
          reasoningOpen = true;
          params.runner.chunks.pushReasoningStart(reasoningId);
          break;
        case 'reasoning-delta':
          if (!reasoningOpen) {
            reasoningOpen = true;
            params.runner.chunks.pushReasoningStart(reasoningId);
          }
          params.runner.chunks.pushReasoningDelta(reasoningId, part.text);
          break;
        case 'reasoning-end':
          if (reasoningOpen) params.runner.chunks.pushReasoningEnd(reasoningId);
          reasoningOpen = false;
          break;
        case 'reasoning-file':
          break;
        case 'text-delta':
          consumeQwenMtStreamChunk(streamState, part.text);
          if (streamState.text.trim()) {
            params.runner.chunks.pushTranslation(params.translationId, {
              data: toTranslationData({
                textType: 'text',
                originalText: params.selectedText,
                targetLanguage: params.targetLanguage,
                translatedText: streamState.text,
              }),
              isToolTranslation: false,
              final: false,
            });
          }
          break;
        case 'error':
          streamError = (part as any).error ?? part;
          break;
      }
    }
  } catch (error) {
    streamError = error;
  } finally {
    if (reasoningOpen && !params.runner.chunks.closed) {
      params.runner.chunks.pushReasoningEnd(reasoningId, !isCurrentRequest(params.session, params.token));
    }
  }

  if (streamError) throw streamError;
  ensureCurrent();
  const fullText = finalizeQwenMtStream(streamState, qwenMtUsesIncrementalOutput(params.modelSelection));
  if (!fullText.trim()) throw new Error('The Qwen-MT model returned an empty translation.');

  let totalUsage: LanguageModelUsage | undefined;
  let finalStepUsage: LanguageModelUsage | undefined;
  try {
    totalUsage = await result.usage;
  } catch {
    // Usage is optional.
  }
  try {
    finalStepUsage = (await result.finalStep)?.usage;
  } catch {
    // Usage is optional.
  }
  ensureCurrent();
  const usage = buildApiTurnTokenUsage({ totalUsage, finalStepUsage });
  const output: TranslationResult = {
    textType: 'text',
    originalText: params.selectedText,
    targetLanguage: params.targetLanguage,
    translatedText: fullText,
  };
  params.emitResult(output);
  await params.finishUI(usage, false);
  return output;
}

function isTranslationAbort(session: Session, error: unknown, token?: RequestToken): boolean {
  return classifyLLMError(error, token?.abortController?.signal ?? session.pending.abortController?.signal).kind === 'aborted';
}

type TranslationAttemptParams = {
  model: LanguageModel;
  modelSelection: ModelSelect;
  messages: ModelMessage[];
  session: Session;
  token?: RequestToken;
  runner?: UnifiedStreamRunner;
  translationId?: string;
  providerOptions: Record<string, any>;
  reasoning?: SdkReasoningOption;
  maxOutputTokens?: number;
  strict: boolean;
  selectedText: string;
  targetLanguage?: string;
  effort?: ReasoningEffort;
};

async function runTranslationAttempt(params: TranslationAttemptParams): Promise<TranslationAttempt> {
  const modelKey = getModelKey(params.modelSelection);
  if (STRUCTURED_OUTPUT_UNSUPPORTED_MODELS.has(modelKey)) {
    logTranslationDebug('preflight-selected-json-text-path', { model: modelKey, strict: params.strict });
    return runJsonTextTranslationAttempt(params);
  }

  try {
    logTranslationDebug('starting-response-format-path', { model: modelKey, strict: params.strict });
    return await runSchemaTranslationAttempt(params);
  } catch (error) {
    const compatibilityError = isJsonResponseFormatCompatibilityError(error);
    logTranslationDebug('response-format-path-error', {
      model: modelKey,
      strict: params.strict,
      compatibilityError,
      error: buildErrorMessage(error),
    });
    if (!compatibilityError) throw error;
    STRUCTURED_OUTPUT_UNSUPPORTED_MODELS.add(modelKey);
    debugLog('[zaibar-llm] response_format JSON unsupported; falling back to streamed JSON text for ' + modelKey);
    return runJsonTextTranslationAttempt(params);
  }
}

function pickDefinedTranslationFields(value: Record<string, any>): Record<string, any> {
  const defined: Record<string, any> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) defined[key] = entry;
  }
  return defined;
}

function createStreamCloser(iterable: any): {
  iterate(onChunk: (value: any) => Promise<void> | void): Promise<void>;
  close(): Promise<void>;
} {
  if (iterable && typeof iterable.getReader === 'function') {
    let reader: ReadableStreamDefaultReader<any> | undefined;
    let closed = false;
    return {
      async iterate(onChunk) {
        const currentReader = iterable.getReader();
        reader = currentReader;
        try {
          while (!closed) {
            const { done, value } = await currentReader.read();
            if (done || closed) break;
            await onChunk(value);
          }
        } finally {
          try {
            currentReader.releaseLock();
          } catch {
            // Reader may already be released after cancel.
          }
        }
      },
      async close() {
        if (closed) return;
        closed = true;
        if (reader) {
          await reader.cancel().catch(() => undefined);
          try {
            reader.releaseLock();
          } catch {
            // Ignore.
          }
        } else if (typeof iterable.cancel === 'function') {
          await iterable.cancel().catch(() => undefined);
        }
      },
    };
  }
  let iterator: AsyncIterator<any> | undefined;
  let closed = false;
  return {
    async iterate(onChunk) {
      iterator = iterable?.[Symbol.asyncIterator]?.();
      if (!iterator) return;
      while (!closed) {
        const next = await iterator.next();
        if (next.done || closed) break;
        await onChunk(next.value);
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      await iterator?.return?.().catch(() => undefined);
    },
  };
}

/**
 * Consume a translation stream. When `structured` is true and AI SDK 7's
 * `partialOutputStream` is available, both `result.stream` (for reasoning,
 * abort, error, and fallback raw text) and `result.partialOutputStream` (for
 * typed partial objects) are consumed concurrently with coordinated
 * cancellation so neither tee branch stalls or leaks.
 */
export async function consumeTranslationStream(result: any, params: TranslationAttemptParams, structured: boolean): Promise<TranslationAttempt> {
  const controller = params.token?.abortController ?? params.session.pending.abortController;
  const signal = controller?.signal;
  const isCurrent = () =>
    params.token ? isCurrentRequest(params.session, params.token) : !signal?.aborted && params.session.pending.abortController === controller;
  const runner = params.runner ?? params.session.pending.streamRunner;
  const translationId = params.translationId ?? `tr:${params.token?.requestId ?? 0}`;
  const reasoningId = `tr-r:${params.token?.requestId ?? 0}:${params.strict ? '2' : '1'}`;

  let rawText = '';
  let plainText = false;
  let partialTranslatedText: string | undefined;
  let partialOutput: Record<string, any> | undefined;
  let reasoning = false;
  let streamError: unknown;
  let aborted = false;

  const eventStream = result.stream ?? result.fullStream;
  const partialStream = structured ? result.partialOutputStream : undefined;
  const eventCloser = createStreamCloser(eventStream);
  const partialCloser = partialStream ? createStreamCloser(partialStream) : undefined;

  const stopAll = async () => {
    await Promise.allSettled([eventCloser.close(), partialCloser?.close()]);
  };

  const onAbort = () => {
    aborted = true;
    void stopAll();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const applyPartialObject = (candidate: Record<string, any>) => {
    if (plainText || !isCurrent()) return;
    const defined = pickDefinedTranslationFields(candidate);
    if (!Object.keys(defined).length) return;
    partialOutput = defined;
    if (typeof defined.translatedText === 'string' && defined.translatedText.trim()) {
      partialTranslatedText = defined.translatedText;
    }
    if (runner && !runner.chunks.closed) {
      runner.chunks.pushTranslation(translationId, {
        data: toTranslationData({
          ...defined,
          originalText: params.selectedText,
          ...(params.targetLanguage ? { targetLanguage: params.targetLanguage } : {}),
        }),
        isToolTranslation: false,
        final: false,
      });
    }
  };

  const consumeEvents = async () => {
    await eventCloser.iterate(async (part) => {
      if (!isCurrent() || part.type === 'abort') {
        aborted = true;
        await stopAll();
        throw new DOMException('Cancelled', 'AbortError');
      }
      if (part.type === 'reasoning-start' || part.type === 'reasoning-delta') {
        if (!reasoning) {
          reasoning = true;
          if (runner && !runner.chunks.closed) runner.chunks.pushReasoningStart(reasoningId);
        }
        if (part.type === 'reasoning-delta' && runner && !runner.chunks.closed) {
          runner.chunks.pushReasoningDelta(reasoningId, part.text);
        }
      } else if (part.type === 'reasoning-end') {
        if (reasoning && runner && !runner.chunks.closed) runner.chunks.pushReasoningEnd(reasoningId);
        reasoning = false;
      } else if (part.type === 'reasoning-file') {
        // Ignore binary reasoning artifacts in text translation UI.
      } else if (part.type === 'text-delta') {
        if (reasoning && runner && !runner.chunks.closed) {
          runner.chunks.pushReasoningEnd(reasoningId);
          reasoning = false;
        }
        rawText += part.text;
        plainText ||= classifyTranslationStreamPrefix(rawText) === 'plain';
        if (plainText) {
          const translatedText = rawText.trimStart();
          if (translatedText && runner && !runner.chunks.closed) {
            runner.chunks.pushTranslation(translationId, {
              data: toTranslationData({
                textType: 'text',
                originalText: params.selectedText,
                ...(params.targetLanguage ? { targetLanguage: params.targetLanguage } : {}),
                translatedText,
              }),
              isToolTranslation: false,
              final: false,
            });
          }
          return;
        }
        if (!partialCloser) {
          const start = rawText.indexOf('{');
          const partial = await parsePartialJson(start >= 0 ? rawText.slice(start) : rawText);
          if (!isCurrent()) {
            aborted = true;
            await stopAll();
            throw new DOMException('Cancelled', 'AbortError');
          }
          if (partial.value && typeof partial.value === 'object' && !Array.isArray(partial.value)) {
            applyPartialObject(partial.value as Record<string, any>);
          }
        }
      } else if (part.type === 'error') {
        streamError = part.error ?? part;
        await stopAll();
      }
    });
  };

  const consumePartials = async () => {
    if (!partialCloser) return;
    await partialCloser.iterate((partial) => {
      if (!isCurrent()) {
        aborted = true;
        void stopAll();
        throw new DOMException('Cancelled', 'AbortError');
      }
      if (partial && typeof partial === 'object' && !Array.isArray(partial)) {
        applyPartialObject(partial as Record<string, any>);
      }
    });
  };

  try {
    const tasks = partialCloser ? [consumeEvents(), consumePartials()] : [consumeEvents()];
    const settled = await Promise.allSettled(tasks);
    for (const entry of settled) {
      if (entry.status === 'rejected') {
        if (aborted || !isCurrent()) throw new DOMException('Cancelled', 'AbortError');
        streamError ??= entry.reason;
      }
    }
    if (aborted || !isCurrent()) throw new DOMException('Cancelled', 'AbortError');
    if (streamError) throw streamError;

    let output: TranslationResult | undefined;
    if (structured) {
      try {
        output = normalizeTranslationResultCandidate(await result.output, params.selectedText);
      } catch (error) {
        logTranslationDebug('response-format-validation-failed', { error: buildErrorMessage(error) });
      }
    } else {
      output = repairTranslationResult(rawText);
    }
    if (!isCurrent()) throw new DOMException('Cancelled', 'AbortError');

    let totalUsage: LanguageModelUsage | undefined;
    let finalStepUsage: LanguageModelUsage | undefined;
    try {
      totalUsage = await result.usage;
    } catch {
      /* Usage is advisory. */
    }
    try {
      finalStepUsage = (await result.finalStep)?.usage;
    } catch {
      /* Usage is advisory. */
    }
    if (!isCurrent()) throw new DOMException('Cancelled', 'AbortError');
    const usage = buildApiTurnTokenUsage({ totalUsage, finalStepUsage });
    return { output, rawText, plainText, partialTranslatedText, partialOutput, usage };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await stopAll();
    if (reasoning && runner && !runner.chunks.closed) {
      runner.chunks.pushReasoningEnd(reasoningId, aborted || !isCurrent());
    }
  }
}

async function createTranslationAttempt(params: TranslationAttemptParams, structured: boolean): Promise<TranslationAttempt> {
  const prompt = buildDedicatedTranslationPrompt(params.messages, params.strict, !structured);
  let callbackError: unknown;
  const reasoningSetting = params.reasoning === undefined ? {} : { reasoning: params.reasoning };
  const result = streamText({
    model: params.model,
    instructions: prompt.instructions,
    messages: prompt.messages,
    abortSignal: params.token?.abortController?.signal ?? params.session.pending.abortController?.signal,
    timeout: buildTimeoutConfig({ kind: 'translation', effort: params.effort }),
    ...buildModelSettings(params.modelSelection),
    ...reasoningSetting,
    ...(params.maxOutputTokens === undefined ? {} : { maxOutputTokens: params.maxOutputTokens }),
    providerOptions: params.providerOptions,
    maxRetries: 2,
    streamRetries: 0,
    ...(structured
      ? { output: Output.object({ schema: translationWireSchema, name: 'translation_result', description: 'A classified translation result.' }) }
      : {}),
    onError: ({ error }: { error: unknown }) => {
      callbackError = error;
    },
  });
  const attempt = await consumeTranslationStream(result, params, structured);
  if (callbackError) throw callbackError;
  logTranslationAttempt(structured ? 'response-format-attempt-complete' : 'json-text-attempt-complete', attempt);
  return attempt;
}

const runSchemaTranslationAttempt = (params: TranslationAttemptParams) => createTranslationAttempt(params, true);
const runJsonTextTranslationAttempt = (params: TranslationAttemptParams) => createTranslationAttempt(params, false);

function logTranslationAttempt(event: string, attempt: TranslationAttempt, resolvedOutput?: TranslationResult): void {
  logTranslationDebug(event, {
    ...describeTranslationAttempt(attempt),
    resolvedOutput: resolvedOutput
      ? {
          textType: resolvedOutput.textType,
          translatedTextLength: resolvedOutput.translatedText.length,
          keys: Object.keys(resolvedOutput),
        }
      : undefined,
  });
}

function describeTranslationAttempt(attempt: TranslationAttempt): Record<string, unknown> {
  return {
    hasValidatedOutput: Boolean(attempt.output),
    plainText: attempt.plainText,
    rawTextLength: attempt.rawText.length,
    rawTextPreview: previewTranslationRawText(attempt.rawText),
    partialTranslatedTextLength: attempt.partialTranslatedText?.length ?? 0,
    partialKeys: attempt.partialOutput ? Object.keys(attempt.partialOutput) : [],
  };
}

export type TranslationStreamPrefixKind = 'pending' | 'structured' | 'plain';

/** Classify a streamed translation locally before exposing any raw JSON. */
export function classifyTranslationStreamPrefix(rawText: string): TranslationStreamPrefixKind {
  const value = rawText.trimStart();
  if (!value) return 'pending';
  if (value.startsWith('{') || value.startsWith('[')) return 'structured';

  // Wait while a possible Markdown JSON fence is still incomplete. Once the
  // opening fence is known, keep it hidden and let the JSON repair path parse it.
  const lower = value.toLowerCase();
  if ('```json'.startsWith(lower)) return 'pending';
  if (lower.startsWith('```')) return 'structured';
  return 'plain';
}

function previewTranslationRawText(rawText: string): string {
  const normalized = rawText.replace(/\s+/g, ' ').trim();
  return normalized.length > 1500 ? normalized.slice(0, 1500) + '…' : normalized;
}

function logTranslationDebug(event: string, details?: Record<string, unknown>): void {
  let suffix = '';
  if (details) {
    try {
      suffix = ' ' + JSON.stringify(details);
    } catch {
      suffix = ' [unserializable details]';
    }
  }
  const message = `[zaibar-translation] ${event}${suffix}`;
  debugLog(message);
  logInfo(message);
}

function pickBestPartialTranslation(
  first: Record<string, any> | undefined,
  second: Record<string, any> | undefined,
  selectedText: string,
  targetLanguage?: string
): TranslationResult | undefined {
  const candidates = [first, second]
    .filter((value): value is Record<string, any> => Boolean(value))
    .sort((a, b) => String(b.translatedText ?? '').length - String(a.translatedText ?? '').length);
  for (const candidate of candidates) {
    const parsed = normalizeTranslationResultCandidate(candidate, selectedText);
    if (parsed) return normalizeTranslationFinal(parsed, selectedText, targetLanguage);
  }
  return undefined;
}

function buildDedicatedTranslationPrompt(messages: ModelMessage[], strict: boolean, jsonTextFallback: boolean) {
  const sourceSystem = messages.find((message) => message.role === 'system');
  const baseSystem = sourceSystem && typeof sourceSystem.content === 'string' ? sourceSystem.content : 'You are a dedicated translation engine.';
  const contract = [
    baseSystem,
    '',
    '# JSON output contract',
    'Return exactly one JSON object and nothing else. Do not use Markdown fences, commentary, or surrounding prose.',
    jsonTextFallback
      ? 'Required fields: "textType" and "translatedText". "originalText" and "targetLanguage" are optional.'
      : 'Include every schema field. Use "" for inapplicable string fields and [] when there are no other meanings.',
    '"textType" must be "word", "abbreviation", or "text".',
    'Write all translatable natural-language fields in the requested target language, including "translatedText", "explanation", and every "otherMeanings[].translatedText". Keep only "originalText", source-language "pronunciation", source-language "fullForm", and English POS abbreviations untranslated.',
    'For "word", "translatedText" must be a concise dictionary-style equivalent in the target language, never the original word or an explanatory sentence.',
    'For "word", include the source-language "pronunciation" and English-abbreviated "pos" when available.',
    'For "word", explain only specialized, technical, domain-specific, idiomatic, or non-literal meanings, or meanings that "translatedText" alone cannot adequately convey. Avoid boilerplate such as "in this context".',
    'Every "pos" must use a conventional English abbreviation such as "n.", "v.", "vt.", "vi.", "adj.", "adv.", "prep.", "pron.", or "conj."; never use a full word or a translated label.',
    'If present, "otherMeanings" must be an array of objects shaped exactly as {"pos":"...","translatedText":["..."]}; "translatedText" must be a non-empty array of strings.',
    'For "abbreviation", both "fullForm" and "explanation" are required. Keep "fullForm" in its source language and write "translatedText" and "explanation" in the requested target language.',
    'For "text", return a fluent, accurate, academic translation. Dictionary fields do not apply.',
    'If the source is or may be a list (for example, it contains bullets such as •, ◦, □, ■, , or ; numbering; repeated short items; or a heading followed by items), preserve it as Markdown in "translatedText" instead of merging it into prose.',
    'Use "- " for unordered Markdown list items, preserve the heading separately, and use nested Markdown indentation when different bullet symbols or source indentation imply subitems.',
    jsonTextFallback ? 'Produce the JSON object as ordinary streamed text while obeying this contract.' : '',
    strict ? 'This is a retry: ensure the JSON object is complete, valid, and contains a non-empty "translatedText".' : '',
  ]
    .filter(Boolean)
    .join('\n');

  // AI SDK 7 recommends top-level `instructions`. Translation deliberately
  // excludes prior assistant and history turns.
  const userMessages = messages.filter((message) => message.role === 'user');
  const latestUserMessage = userMessages[userMessages.length - 1];
  return {
    instructions: contract,
    messages: latestUserMessage ? [latestUserMessage] : [],
  };
}

function getModelKey(selection: ModelSelect): string {
  return `${selection.providerId}::${selection.modelId}`;
}

function resolveModelSelection(modelKey?: string): ModelSelect {
  const active = addon.data.userProviderConfigV2?.active;
  if (modelKey) {
    const separator = modelKey.indexOf('::');
    if (separator > 0 && separator < modelKey.length - 2) {
      const candidate = {
        providerId: modelKey.slice(0, separator) as ProviderId,
        modelId: modelKey.slice(separator + 2),
      };
      const exists = addon.data.userProviderConfigV2?.addedModels.some(
        (model) => model.providerId === candidate.providerId && model.id === candidate.modelId && model.enabled !== false
      );
      if (exists) return candidate;
      debugLog('[zaibar-llm] configured translation model is unavailable: ' + modelKey);
    }
  }
  if (!active) throw new Error('No active model selected.');
  return active;
}

export type LLMErrorKind =
  | 'aborted'
  | 'timeout'
  | 'auth'
  | 'rate-limit'
  | 'context-overflow'
  | 'response-format-unsupported'
  | 'empty-output'
  | 'invalid-format'
  | 'api-error'
  | 'unknown';

export interface ClassifiedLLMError {
  kind: LLMErrorKind;
  statusCode?: number;
  retryable: boolean;
  message: string;
}

export function redactSensitiveErrorText(value: string): string {
  return value
    .replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|ya29\.[\w.-]+)\b/g, '[redacted]')
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token|password|secret|key)=)[^&\s"']+/gi, '$1[redacted]')
    .replace(/((?:api[_-]?key|x-api-key|authorization|access[_-]?token|refresh[_-]?token|password|secret)\s*[:=]\s*)[^\s,;}"']+/gi, '$1[redacted]');
}

function unwrapRetryError(error: unknown): unknown {
  if (RetryError.isInstance(error)) {
    const inner = error.lastError ?? error.errors?.[error.errors.length - 1];
    if (inner !== undefined) return inner;
  }
  const err = error as any;
  if (err?.name === 'AI_RetryError') {
    const inner = err.lastError ?? (Array.isArray(err.errors) ? err.errors[err.errors.length - 1] : undefined);
    if (inner !== undefined) return inner;
  }
  return error;
}

export function isJsonResponseFormatCompatibilityError(error: unknown): boolean {
  const unwrapped = unwrapRetryError(error);
  if (UnsupportedFunctionalityError.isInstance(unwrapped)) {
    const functionality = String(unwrapped.functionality ?? '').toLowerCase();
    const message = String(unwrapped.message ?? '').toLowerCase();
    if (functionality.includes('response') || functionality.includes('json') || message.includes('response_format') || message.includes('json')) {
      return true;
    }
  }
  const statusCode = APICallError.isInstance(unwrapped) ? unwrapped.statusCode : (unwrapped as any)?.statusCode;
  if (typeof statusCode === 'number' && statusCode !== 400 && statusCode !== 422) {
    return false;
  }
  const textParts = [
    buildErrorMessage(unwrapped),
    APICallError.isInstance(unwrapped) && typeof unwrapped.responseBody === 'string' ? unwrapped.responseBody : '',
  ];
  const message = textParts.join(' ').toLowerCase();
  const mentionsJsonMode =
    message.includes('response_format') ||
    message.includes('json_object') ||
    message.includes('json_schema') ||
    message.includes('structured_output');
  const incompatible =
    message.includes('not supported') ||
    message.includes('unsupported') ||
    message.includes('unavailable') ||
    message.includes('not available') ||
    message.includes('not valid') ||
    message.includes('invalid schema for response_format') ||
    message.includes('invalidparameter') ||
    message.includes("must contain the word 'json'");
  return mentionsJsonMode && incompatible;
}

export function classifyLLMError(error: unknown, abortSignal?: AbortSignal): ClassifiedLLMError {
  const unwrapped = unwrapRetryError(error);
  const err = unwrapped as any;
  const name = String(err?.name ?? '');
  const message = buildErrorMessage(unwrapped);

  // User cancellation is distinct from SDK stream/tool TimeoutError.
  if (name === 'TimeoutError') {
    return { kind: 'timeout', retryable: true, message };
  }
  if (abortSignal?.aborted || name === 'AbortError' || name === 'AI_AbortError') {
    return { kind: 'aborted', retryable: false, message };
  }
  if (LoadAPIKeyError.isInstance(unwrapped) || LoadSettingError.isInstance(unwrapped)) {
    return { kind: 'auth', retryable: false, message };
  }
  if (isJsonResponseFormatCompatibilityError(unwrapped)) {
    return { kind: 'response-format-unsupported', statusCode: err?.statusCode, retryable: false, message };
  }
  if (isContextOverflowError(unwrapped)) {
    return { kind: 'context-overflow', statusCode: err?.statusCode, retryable: false, message };
  }
  if (APICallError.isInstance(unwrapped) || typeof err?.statusCode === 'number') {
    const statusCode = APICallError.isInstance(unwrapped) ? unwrapped.statusCode : err.statusCode;
    if (statusCode === 401 || statusCode === 403) {
      return { kind: 'auth', statusCode, retryable: false, message };
    }
    if (statusCode === 429) {
      return { kind: 'rate-limit', statusCode, retryable: true, message };
    }
    return {
      kind: 'api-error',
      statusCode,
      retryable: APICallError.isInstance(unwrapped) ? unwrapped.isRetryable : statusCode >= 500,
      message,
    };
  }
  if (NoOutputGeneratedError.isInstance(unwrapped) || NoContentGeneratedError.isInstance(unwrapped)) {
    return { kind: 'empty-output', retryable: false, message };
  }
  if (NoObjectGeneratedError.isInstance(unwrapped) || TypeValidationError.isInstance(unwrapped) || JSONParseError.isInstance(unwrapped)) {
    return { kind: 'invalid-format', retryable: false, message };
  }
  if (InvalidPromptError.isInstance(unwrapped) || UnsupportedFunctionalityError.isInstance(unwrapped)) {
    return { kind: 'api-error', retryable: false, message };
  }
  return { kind: 'unknown', retryable: false, message };
}

function normalizeTranslationFinal(output: TranslationResult, selectedText: string, targetLanguage?: string): TranslationResult {
  const normalized = normalizeTranslationResultCandidate(output, selectedText) ?? ({ ...output, originalText: selectedText } as TranslationResult);
  if (targetLanguage && !normalized.targetLanguage) {
    return { ...normalized, targetLanguage };
  }
  return normalized;
}

export function isQwenMtModel(selection: Pick<ModelSelect, 'modelId'>): boolean {
  const modelId = selection.modelId.trim().toLowerCase();
  return /^qwen-mt(?:$|[-_.])/.test(modelId);
}

export function qwenMtUsesIncrementalOutput(selection: Pick<ModelSelect, 'modelId'>): boolean {
  const modelId = selection.modelId.trim().toLowerCase();
  return !/^qwen-mt-(?:plus|turbo)(?:$|[-_.])/.test(modelId);
}

type QwenMtStreamMode = 'append' | 'replace';

type QwenMtStreamState = {
  mode?: QwenMtStreamMode;
  lastChunk: string;
  appendText: string;
  replaceText: string;
  text: string;
};

function createQwenMtStreamState(): QwenMtStreamState {
  return { lastChunk: '', appendText: '', replaceText: '', text: '' };
}

function consumeQwenMtStreamChunk(state: QwenMtStreamState, chunk: string): void {
  if (!chunk) return;

  const previousChunk = state.lastChunk;
  state.appendText += chunk;
  state.replaceText = chunk;

  if (!state.mode && previousChunk) {
    if (chunk.length > previousChunk.length && chunk.startsWith(previousChunk)) {
      state.mode = 'replace';
    } else if (chunk !== previousChunk) {
      state.mode = 'append';
    }
  }

  state.lastChunk = chunk;
  state.text = state.mode === 'append' ? state.appendText : state.replaceText;
}

function finalizeQwenMtStream(state: QwenMtStreamState, fallbackIncremental: boolean): string {
  if (!state.mode) {
    state.mode = fallbackIncremental ? 'append' : 'replace';
    state.text = state.mode === 'append' ? state.appendText : state.replaceText;
  }
  return state.text;
}

export function mergeQwenMtStreamChunks(chunks: string[], fallbackIncremental: boolean): { mode: QwenMtStreamMode; text: string } {
  const state = createQwenMtStreamState();
  for (const chunk of chunks) consumeQwenMtStreamChunk(state, chunk);
  const text = finalizeQwenMtStream(state, fallbackIncremental);
  return { mode: state.mode!, text };
}

export function buildQwenMtPrompt(targetLanguage: string, selectedText: string): string {
  const normalizedLanguage = targetLanguage.trim();
  const displayLanguage = getLanguageDisplayName(normalizedLanguage);
  const languageInstruction =
    displayLanguage && displayLanguage !== normalizedLanguage ? `${displayLanguage} (${normalizedLanguage})` : displayLanguage;
  return [
    `Translate the following text into ${languageInstruction || 'the requested target language'}.`,
    'Return only the translation. Do not add explanations, labels, quotation marks, or commentary.',
    '# Text to translate',
    selectedText,
  ].join('\n\n');
}

function getLanguageDisplayName(language: string): string {
  if (!language) return '';
  try {
    const displayNames = new Intl.DisplayNames(['en'], { type: 'language' });
    return displayNames.of(language) ?? language;
  } catch {
    return language;
  }
}

const ALIBABA_THINKING_PROVIDERS = new Set(['alibaba', 'alibaba-cn', 'alibaba-coding-plan', 'alibaba-coding-plan-cn']);
const ZHIPU_THINKING_PROVIDERS = new Set(['zhipuai', 'zhipuai-coding-plan', 'zai', 'zai-coding-plan']);

/**
 * Map Zotero AI Bar's reasoning effort levels (`none | low | medium | high | xhigh`)
 * onto AI SDK 7's top-level `reasoning` option wherever supported natively,
 * preserving only necessary provider-specific parameters (Google `includeThoughts`,
 * OpenRouter `reasoning`, and Alibaba/Zhipu domestic options) without emitting
 * mutually conflicting fields.
 */
export function resolveReasoningConfig(
  selection: ModelSelect,
  effort: ReasoningEffort
): { reasoning?: SdkReasoningOption; providerOptions: Record<string, any> } {
  if (isQwenMtModel(selection)) return { providerOptions: {} };

  const { providerId } = selection;
  const npm = resolveProviderNpm(selection);
  const metadata = typeof addon !== 'undefined' ? getModelMetadata(selection) : undefined;
  const shouldEmitNone = metadata?.reasoning !== false;

  // Domestic OpenAI-compatible providers with custom request body parameters
  // (omit top-level `reasoning` so `reasoning_effort` does not conflict).
  if (ALIBABA_THINKING_PROVIDERS.has(providerId)) {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return { providerOptions: { [providerId]: { enable_thinking: effort !== 'none' } } };
  }
  if (ZHIPU_THINKING_PROVIDERS.has(providerId)) {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return {
      providerOptions: {
        [providerId]: { thinking: { type: effort === 'none' ? 'disabled' : 'adaptive' } },
      },
    };
  }

  // OpenRouter v3 reads `providerOptions.openrouter.reasoning` rather than top-level `reasoning`.
  if (npm === '@openrouter/ai-sdk-provider' || providerId === 'openrouter') {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return {
      providerOptions: {
        openrouter: {
          reasoning: effort === 'none' ? { enabled: false } : { effort },
        },
      },
    };
  }

  // Google & Google Vertex: top-level `reasoning` maps to thinkingLevel (Gemini 3+)
  // or thinkingBudget (Gemini 2.5); `thinkingConfig.includeThoughts` controls
  // whether thought summaries stream without conflicting with level/budget.
  if (npm === '@ai-sdk/google' || npm === '@ai-sdk/google-vertex' || npm === '@ai-sdk/google-vertex/edge') {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return {
      reasoning: effort,
      providerOptions: {
        google: {
          thinkingConfig: {
            includeThoughts: effort !== 'none',
          },
        },
      },
    };
  }

  // Native v7 providers with full top-level `reasoning` support:
  // - @ai-sdk/openai (auto-sets reasoningSummary: 'detailed' when reasoning !== 'none')
  // - @ai-sdk/anthropic & @ai-sdk/google-vertex/anthropic (adaptive/budget/disabled)
  // - @ai-sdk/azure, @ai-sdk/amazon-bedrock, @ai-sdk/xai
  if (
    npm === '@ai-sdk/openai' ||
    npm === '@ai-sdk/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic/edge' ||
    npm === '@ai-sdk/azure' ||
    npm === '@ai-sdk/amazon-bedrock' ||
    npm === '@ai-sdk/xai'
  ) {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return {
      reasoning: effort,
      providerOptions: {},
    };
  }

  // Generic OpenAI-compatible / custom Base URL endpoints: only send top-level
  // `reasoning` (mapped to `reasoning_effort`) when explicitly enabled, so
  // endpoints that reject `reasoning_effort: "none"` continue working cleanly.
  if (effort !== 'none') {
    return {
      reasoning: effort,
      providerOptions: {},
    };
  }
  return { providerOptions: {} };
}

export function buildRequestSettings(selection: ModelSelect, effort: ReasoningEffort, chatSession?: Session) {
  const { reasoning, providerOptions: baseProviderOptions } = resolveReasoningConfig(selection, effort);
  let providerOptions = { ...baseProviderOptions };
  if (chatSession) {
    const key = `${chatSession.conversationId ?? chatSession.id}:${selection.providerId}:${selection.modelId}`;
    providerOptions = mergePromptCacheProviderOptions(providerOptions, selection.providerId, key);
  }
  return {
    ...(reasoning !== undefined ? { reasoning } : {}),
    providerOptions,
    maxOutputTokens: getMaxOutputTokensWithThinkingHeadroom(effort, selection),
  };
}

function resolveTranslationThinkingEffort(depth: 'minimum' | 'follow-chat', chatEffort: ReasoningEffort, selection: ModelSelect): ReasoningEffort {
  if (depth === 'follow-chat') return chatEffort;
  if (getModelMetadata(selection)?.reasoning !== true) return 'none';
  return providerCanDisableThinking(selection) ? 'none' : 'low';
}

export function providerCanDisableThinking(selection: ModelSelect): boolean {
  const { providerId, modelId } = selection;
  if (providerId === 'codex-subscription') {
    throw new Error(codexString('codex-error-api-backend', 'Codex 订阅模型必须通过本地运行时连接，不能使用 API 后端。'));
  }
  const npm = resolveProviderNpm(selection);
  if (npm === '@ai-sdk/google' || npm === '@ai-sdk/google-vertex' || npm === '@ai-sdk/google-vertex/edge') {
    const normalizedModelId = modelId.toLowerCase();
    // Gemini 3 and Gemini 2.5 Pro expose a minimum thinking level rather than a true off state.
    return !normalizedModelId.startsWith('gemini-3') && !normalizedModelId.includes('gemini-2.5-pro');
  }
  if (
    ALIBABA_THINKING_PROVIDERS.has(providerId) ||
    ZHIPU_THINKING_PROVIDERS.has(providerId) ||
    npm === '@openrouter/ai-sdk-provider' ||
    npm === '@ai-sdk/openai' ||
    npm === '@ai-sdk/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic/edge' ||
    npm === '@ai-sdk/azure' ||
    npm === '@ai-sdk/amazon-bedrock' ||
    npm === '@ai-sdk/xai'
  ) {
    return true;
  }
  return false;
}

function getMaxOutputTokensWithThinkingHeadroom(effort: ReasoningEffort, selection: ModelSelect): number | undefined {
  let maxOutputTokens = getConfiguredMaxOutputTokens();
  if (maxOutputTokens === undefined || effort === 'none') return maxOutputTokens;

  const npm = resolveProviderNpm(selection);
  if (npm === '@ai-sdk/anthropic' || npm === '@ai-sdk/google-vertex/anthropic' || npm === '@ai-sdk/google-vertex/anthropic/edge') {
    const budgetMap: Record<Exclude<ReasoningEffort, 'none'>, number> = { low: 2048, medium: 4096, high: 8192, xhigh: 16384 };
    const thinkingBudget = budgetMap[effort];
    if (maxOutputTokens <= thinkingBudget) maxOutputTokens = thinkingBudget + 2000;
  } else if (npm === '@ai-sdk/google' || npm === '@ai-sdk/google-vertex' || npm === '@ai-sdk/google-vertex/edge') {
    const budgetMap: Record<Exclude<ReasoningEffort, 'none'>, number> = { low: 512, medium: 2048, high: 4096, xhigh: 8192 };
    const thinkingBudget = budgetMap[effort];
    if (maxOutputTokens <= thinkingBudget) maxOutputTokens = thinkingBudget + 2000;
  } else if (
    effort !== 'low' &&
    (npm === '@ai-sdk/openai' || npm === '@ai-sdk/azure' || npm === '@openrouter/ai-sdk-provider' || npm === '@ai-sdk/xai')
  ) {
    const minHeadroom = effort === 'xhigh' ? 16000 : effort === 'high' ? 10000 : 6000;
    if (maxOutputTokens < minHeadroom) maxOutputTokens = minHeadroom;
  }
  return maxOutputTokens;
}

function getConfiguredMaxOutputTokens(): number | undefined {
  if (!getPref('llm.maxTokensEnabled')) return undefined;
  const configured = getPref('llm.maxTokens');
  return configured > 0 ? configured : 2000;
}

export function buildModelSettings(selection: ModelSelect = resolveModelSelection()) {
  const temperatureEnabled = getPref('llm.temperatureEnabled');
  if (!temperatureEnabled) {
    debugLog('[zaibar-llm] temperature disabled by user setting');
    return {};
  }
  const temp100 = getPref('llm.temperature100');
  const modelMetadata = getModelMetadata(selection);
  if (modelMetadata?.temperature === false) {
    debugLog('[zaibar-llm] temperature disabled for active model');
    return {};
  }
  return { temperature: temp100 / 100 };
}

export function buildErrorMessage(error: unknown): string {
  const unwrapped = unwrapRetryError(error);
  const err = unwrapped as any;
  let message: string;
  if (typeof err?.message === 'string' && err.message) {
    const label = err.name && err.name !== 'Error' ? err.name : '';
    message = label ? `${label}: ${err.message}` : err.message;
  } else if (typeof unwrapped === 'object' && unwrapped !== null) {
    try {
      message = JSON.stringify(unwrapped);
    } catch {
      message = String(unwrapped);
    }
  } else {
    message = String(unwrapped);
  }
  if (typeof err?.statusCode === 'number') {
    message = `[HTTP ${err.statusCode}] ${message}`;
  }
  return redactSensitiveErrorText(message);
}

async function handleStreamError(session: Session, error: unknown, token: RequestToken, display?: TurnDisplayHandle) {
  const message = buildErrorMessage(error);
  logInfo('LLM stream error:', session.id, message);

  try {
    const target = display ?? beginTurnDisplay(session, 'api', token);
    await target.finish({ error: message });
  } catch (e) {
    logInfo('display.finish(error) failed:', e);
  }
}

function parseVertexCredentials(providerEnv: Record<string, string>) {
  const raw = providerEnv['GOOGLE_APPLICATION_CREDENTIALS']?.trim();
  if (raw && raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.client_email === 'string' && typeof parsed?.private_key === 'string') {
        return {
          clientEmail: parsed.client_email,
          privateKey: parsed.private_key,
          ...(typeof parsed.private_key_id === 'string' ? { privateKeyId: parsed.private_key_id } : {}),
        };
      }
    } catch {
      // Fall through to standard env/default auth when credentials are not inline JSON.
    }
  }
  if (providerEnv['GOOGLE_CLIENT_EMAIL'] && providerEnv['GOOGLE_PRIVATE_KEY']) {
    return {
      clientEmail: providerEnv['GOOGLE_CLIENT_EMAIL'],
      privateKey: providerEnv['GOOGLE_PRIVATE_KEY'],
      ...(providerEnv['GOOGLE_PRIVATE_KEY_ID'] ? { privateKeyId: providerEnv['GOOGLE_PRIVATE_KEY_ID'] } : {}),
    };
  }
  return undefined;
}

export async function createProvider(
  npm: string | undefined,
  opts: {
    providerId: string;
    modelId: string;
    providerEnv: Record<string, string>;
    baseUrl?: string;
    supportsStructuredOutputs?: boolean;
    fetch?: typeof fetch;
  }
): Promise<LanguageModel> {
  const { providerId, modelId, providerEnv, baseUrl } = opts;
  const fetchOption = opts.fetch ? { fetch: opts.fetch } : {};
  debugLog('[zaibar-llm] createProvider providerId=' + providerId + ', npm=' + npm + ', modelId=' + modelId);

  switch (npm) {
    case '@ai-sdk/amazon-bedrock': {
      const { createAmazonBedrock } = (SDK_CACHE['@ai-sdk/amazon-bedrock'] ??= await import('@ai-sdk/amazon-bedrock'));
      if (providerEnv['AWS_BEARER_TOKEN_BEDROCK']) {
        return createAmazonBedrock({
          region: providerEnv['AWS_REGION'],
          apiKey: providerEnv['AWS_BEARER_TOKEN_BEDROCK'],
          ...fetchOption,
        })(modelId as any);
      }
      return createAmazonBedrock({
        region: providerEnv['AWS_REGION'],
        accessKeyId: providerEnv['AWS_ACCESS_KEY_ID'],
        secretAccessKey: providerEnv['AWS_SECRET_ACCESS_KEY'],
        sessionToken: providerEnv['AWS_SESSION_TOKEN'] || undefined,
        ...fetchOption,
      })(modelId as any);
    }

    case '@ai-sdk/azure': {
      const { createAzure } = (SDK_CACHE['@ai-sdk/azure'] ??= await import('@ai-sdk/azure'));
      return createAzure({
        resourceName: providerEnv['AZURE_RESOURCE_NAME'] || providerEnv['AZURE_COGNITIVE_SERVICES_RESOURCE_NAME'],
        apiKey: providerEnv['AZURE_API_KEY'] || providerEnv['AZURE_COGNITIVE_SERVICES_API_KEY'],
        ...(baseUrl ? { baseURL: resolveApiUrl(baseUrl, providerEnv) } : {}),
        ...fetchOption,
      })(modelId as any);
    }

    case '@ai-sdk/google-vertex':
    case '@ai-sdk/google-vertex/edge': {
      const { createVertex } = (SDK_CACHE['@ai-sdk/google-vertex/edge'] ??= await import('@ai-sdk/google-vertex/edge'));
      const googleCredentials = parseVertexCredentials(providerEnv);
      return createVertex({
        project: providerEnv['GOOGLE_VERTEX_PROJECT'],
        location: providerEnv['GOOGLE_VERTEX_LOCATION'],
        ...(providerEnv['GOOGLE_VERTEX_API_KEY'] ? { apiKey: providerEnv['GOOGLE_VERTEX_API_KEY'] } : {}),
        ...(googleCredentials ? { googleCredentials } : {}),
        ...(baseUrl ? { baseURL: resolveApiUrl(baseUrl, providerEnv) } : {}),
        ...fetchOption,
      })(modelId as any);
    }

    case '@ai-sdk/google-vertex/anthropic':
    case '@ai-sdk/google-vertex/anthropic/edge': {
      const { createVertexAnthropic } = (SDK_CACHE['@ai-sdk/google-vertex/anthropic/edge'] ??= await import('@ai-sdk/google-vertex/anthropic/edge'));
      const googleCredentials = parseVertexCredentials(providerEnv);
      return createVertexAnthropic({
        project: providerEnv['GOOGLE_VERTEX_PROJECT'],
        location: providerEnv['GOOGLE_VERTEX_LOCATION'],
        ...(googleCredentials ? { googleCredentials } : {}),
        ...(baseUrl ? { baseURL: resolveApiUrl(baseUrl, providerEnv) } : {}),
        ...fetchOption,
      })(modelId as any);
    }

    case 'ai-gateway-provider': {
      const { createOpenAICompatible } = (SDK_CACHE['@ai-sdk/openai-compatible'] ??= await import('@ai-sdk/openai-compatible'));
      return createOpenAICompatible({
        name: providerId,
        includeUsage: true,
        supportsStructuredOutputs: opts.supportsStructuredOutputs,
        apiKey: providerEnv['CLOUDFLARE_API_TOKEN'],
        baseURL: `https://gateway.ai.cloudflare.com/v1/${providerEnv['CLOUDFLARE_ACCOUNT_ID']}/${providerEnv['CLOUDFLARE_GATEWAY_ID']}`,
        ...fetchOption,
      })(modelId as any);
    }

    default:
      return createGenericProvider(npm, opts);
  }
}

/**
 * Resolve the API key for a provider. Prefer the canonical env name from
 * PROVIDER_ENV_KEY_MAP; fall back to the first non-empty value so legacy
 * keys (e.g. GOOGLE_GENERATIVE_AI_API_KEY) still work after rename.
 */
function resolveProviderApiKey(providerId: string, providerEnv: Record<string, string>): string {
  const canonical = PROVIDER_ENV_KEY_MAP[providerId];
  if (canonical && providerEnv[canonical]) return providerEnv[canonical];
  for (const v of Object.values(providerEnv)) {
    if (v) return v;
  }
  return '';
}

/** Unified factory for openai, anthropic, xai, openrouter, google, openai-compatible */
async function createGenericProvider(
  npm: string | undefined,
  opts: {
    providerId: string;
    modelId: string;
    providerEnv: Record<string, string>;
    baseUrl?: string;
    supportsStructuredOutputs?: boolean;
    fetch?: typeof fetch;
  }
): Promise<LanguageModel> {
  const { providerId, modelId, providerEnv, baseUrl } = opts;

  const apiKey = resolveProviderApiKey(providerId, providerEnv);
  if (!apiKey) throw new Error(`API key not configured for ${providerId}`);

  const cfg: Record<string, unknown> = { apiKey };
  if (npm !== '@ai-sdk/xai' && npm !== '@openrouter/ai-sdk-provider') {
    cfg.name = providerId;
  }
  if (npm === '@openrouter/ai-sdk-provider') {
    cfg.compatibility = 'strict';
  }
  if (npm === '@ai-sdk/openai-compatible' || !npm) {
    cfg.includeUsage = true;
    cfg.supportsStructuredOutputs = opts.supportsStructuredOutputs === true;
  }
  if (baseUrl) cfg.baseURL = resolveApiUrl(baseUrl, providerEnv);
  if (opts.fetch) cfg.fetch = opts.fetch;

  const sdk = await loadSDK(npm || '@ai-sdk/openai-compatible');
  return sdk(cfg as any)(modelId as any);
}

async function loadSDK(npm: string): Promise<(cfg: Record<string, unknown>) => any> {
  switch (npm) {
    case '@ai-sdk/openai':
      return (SDK_CACHE['@ai-sdk/openai'] ??= await import('@ai-sdk/openai')).createOpenAI;
    case '@ai-sdk/anthropic':
      return (SDK_CACHE['@ai-sdk/anthropic'] ??= await import('@ai-sdk/anthropic')).createAnthropic;
    case '@ai-sdk/xai':
      return (SDK_CACHE['@ai-sdk/xai'] ??= await import('@ai-sdk/xai')).createXai;
    case '@openrouter/ai-sdk-provider':
      return (SDK_CACHE['@openrouter/ai-sdk-provider'] ??= await import('@openrouter/ai-sdk-provider')).createOpenRouter;
    case '@ai-sdk/google':
      return (SDK_CACHE['@ai-sdk/google'] ??= await import('@ai-sdk/google')).createGoogleGenerativeAI;
    default:
      return (SDK_CACHE['@ai-sdk/openai-compatible'] ??= await import('@ai-sdk/openai-compatible')).createOpenAICompatible;
  }
}

async function buildNativeWebSearchTools(selection: ModelSelect, hasFunctionTools: boolean): Promise<Record<string, any> | undefined> {
  const commonProvider = addon.data.commonProviders?.[selection.providerId];
  const kind = resolveNativeWebSearchKind({
    providerId: selection.providerId,
    npm: commonProvider?.npm,
    modelId: selection.modelId,
    hasFunctionTools,
  });
  if (!kind) return undefined;
  switch (kind) {
    case 'google': {
      const mod = (SDK_CACHE['@ai-sdk/google'] ??= await import('@ai-sdk/google'));
      return { google_search: mod.google.tools.googleSearch({}) };
    }
    case 'openai': {
      const mod = (SDK_CACHE['@ai-sdk/openai'] ??= await import('@ai-sdk/openai'));
      return { web_search: mod.openai.tools.webSearch({}) };
    }
    case 'anthropic': {
      const mod = (SDK_CACHE['@ai-sdk/anthropic'] ??= await import('@ai-sdk/anthropic'));
      return { web_search: mod.anthropic.tools.webSearch_20250305({}) };
    }
  }
}

export async function createModel(selection: ModelSelect = resolveModelSelection()): Promise<LanguageModel> {
  await preloadLLMRuntime();
  debugLog('[zaibar-llm] createModel start');

  const v2 = addon.data.userProviderConfigV2;
  if (!v2) throw new Error('Model configuration is unavailable.');

  const { providerId, modelId } = selection;
  debugLog('[zaibar-llm] createModel active=' + providerId + '/' + modelId);
  const providerEnv = v2.env[providerId] ?? {};
  const commonProvider = addon.data.commonProviders?.[providerId];
  const addedProvider = v2.addedProviders[providerId];

  let npm: string | undefined;
  let baseUrl: string | undefined;
  let resolvedModelId: string;

  if (commonProvider) {
    const model = commonProvider.models[modelId];
    if (!model && Object.keys(commonProvider.models).length > 0) {
      const userAdded = v2.addedModels.find((m) => m.providerId === providerId && m.id === modelId);
      if (!userAdded) throw new Error(`Model not found: ${modelId}`);
    }
    npm = commonProvider.npm;
    baseUrl = commonProvider.api;
    resolvedModelId = modelId;
  } else if (addedProvider) {
    const model = v2.addedModels.find((m) => m.providerId === providerId && m.id === modelId);
    if (!model?.name) throw new Error(`Model not found: ${modelId}`);
    if (!addedProvider.api) throw new Error(`Base URL not configured for ${providerId}`);
    baseUrl = addedProvider.api;
    resolvedModelId = model.id;
  } else {
    throw new Error(`Provider or model not found: ${providerId}/${modelId}`);
  }

  debugLog('[zaibar-llm] createModel provider npm=' + npm + ', baseUrl=' + (baseUrl ? 'yes' : 'no'));
  const supportsStructuredOutputs = getModelStructuredOutputSupport(selection) === true;
  const model = await createProvider(npm, {
    providerId,
    modelId: resolvedModelId,
    providerEnv,
    baseUrl,
    supportsStructuredOutputs,
  });
  debugLog('[zaibar-llm] createModel done');
  return model;
}
