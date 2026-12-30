// SPDX-License-Identifier: AGPL-3.0-only
import { ToolLoopAgent, isStepCount, streamText, type LanguageModel, type LanguageModelUsage, type ModelMessage } from 'ai';
import type { ModelSelect } from '../../utils/providers';
import type { Session, TokenUsage } from '../chatManager';
import type { ChatMessageSnapshot } from '../../types/chatUIMessage';
import type { AgentRuntimeContext, AgentToolsContext } from '../agentTools';
import { isContextOverflowError } from '../contextCompaction';
import { isCurrentRequest, type RequestToken } from '../turnHistory';
import { buildApiTurnTokenUsage } from '../../utils/tokenUsage';
import { applyCheckpoint, compactRequestMessages, type PreparedCheckpoint } from './compaction';
import { apiTurn, debugLog, readStepUsage, type ApiCallbacks } from './runtime';
import { buildErrorMessage, classifyLLMError } from './errors';
import {
  resolveProviderNpm,
  buildTimeoutConfig,
  splitSystemAndConversationMessages,
  buildModelSettings,
  buildPromptTransportOptions,
  type SdkReasoningOption,
} from './provider';
const MAX_AGENT_ITERATIONS = 30;

/** Tools that mutate external/library state and must never be silently replayed. */
const SIDE_EFFECT_TOOL_NAMES = new Set(['add_paper']);

export interface ChatRunDependencies extends ApiCallbacks {
  model: LanguageModel;
  selection: ModelSelect;
  messages: ModelMessage[];
  session: Session;
  token: RequestToken;
  tools?: Record<string, any>;
  providerOptions: Record<string, any>;
  reasoning?: SdkReasoningOption;
  maxOutputTokens?: number;
  contextLimit?: number;
}
export interface AgentRunDependencies extends ChatRunDependencies {
  tools: Record<string, any>;
  toolsContext: AgentToolsContext;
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

export function executeAgentTurn(deps: AgentRunDependencies) {
  return executeApiTurn(deps, deps.toolsContext);
}

export async function executeApiTurn(deps: ChatRunDependencies, toolsContext?: AgentToolsContext): Promise<AgentRunOutcome> {
  const { session, token, model, selection, tools, reasoning, providerOptions, maxOutputTokens } = deps;
  const { runner, finish } = apiTurn(session, token, deps);
  const current = () => isCurrentRequest(session, token);
  const abortSignal = token.abortController?.signal;
  const agent = toolsContext !== undefined;
  const npm = resolveProviderNpm(selection);
  const compact = (messages: ModelMessage[], force = false) =>
    compactRequestMessages({
      session,
      model,
      npm,
      tools,
      outputAllowance: maxOutputTokens,
      contextLimit: deps.contextLimit,
      messages,
      force,
    });
  async function stop(error?: unknown): Promise<AgentRunOutcome> {
    const aborted = !current() || error === undefined || classifyLLMError(error, abortSignal).kind === 'aborted';
    const snapshot = await finish(aborted ? { aborted: true } : { error: buildErrorMessage(error) });
    return { aborted: snapshot.aborted, failed: true, error, finalText: snapshot.answerMarkdown, snapshot };
  }
  if (!current()) return stop();
  const initial = await compact(deps.messages);
  if (!current()) return stop();
  applyCheckpoint(session, initial.preparedCheckpoint);
  session.pending.isAgentMode = agent;
  const split = agent ? splitSystemAndConversationMessages(initial.messages) : undefined;
  const systemContent =
    split?.instructions ?? (typeof session.pending.systemMessage?.content === 'string' ? session.pending.systemMessage.content : undefined);
  const withSystem = (input: ModelMessage[]): ModelMessage[] =>
    agent && systemContent ? [{ role: 'system', content: systemContent }, ...input] : input;
  let messages = split?.messages ?? initial.messages;
  let retryCheckpoint: PreparedCheckpoint | undefined;
  let hasExecutedSideEffectTool = false;
  const loggedToolStarts = new Set<string>();
  const loggedToolEnds = new Set<string>();

  let abortReason: unknown;
  const settings = {
    onAbort: ({ reason }: { reason?: unknown }) => {
      abortReason = reason;
    },
    model,
    tools,
    providerOptions,
    reasoning,
    maxOutputTokens,
    maxRetries: 2,
    timeout: buildTimeoutConfig({ kind: agent ? 'agent' : 'chat', effort: session.pending.thinkingEffortOverride ?? session.thinkingEffort }),
    onStepEnd: ({ usage, stepNumber }: { usage: LanguageModelUsage; stepNumber: number }) => {
      if (current()) session.usageTracker.onStepEnd({ usage, stepNumber });
    },
  };

  for (let retry = false; ; retry = true) {
    let latestStepMessages = messages;
    let previousResponseCount = 0;
    let callbackError: unknown;
    function startAgent() {
      let runtimeContext: AgentRuntimeContext = {
        sessionId: session.id,
        requestId: token.requestId,
        sessionKind: session.kind,
        chatMode: session.effectiveChatMode,
        compactionCount: initial.summarized ? 1 : 0,
      };

      const loop = new ToolLoopAgent({
        ...settings,
        instructions: systemContent || undefined,
        toolsContext: toolsContext as any,
        runtimeContext,
        toolChoice: 'auto',
        stopWhen: isStepCount(MAX_AGENT_ITERATIONS),
        prepareStep: async ({ messages: stepMessages, responseMessages, runtimeContext: currentRuntime }) => {
          if (!current()) return;
          const prepared = await compact(withSystem(stepMessages));
          if (!current()) return undefined;
          // SDK responseMessages includes even the exchanges removed by earlier
          // prepareStep overrides. Keep the effective prompt and its SDK boundary.
          latestStepMessages = prepared.messages.filter((message) => message.role !== 'system');
          previousResponseCount = responseMessages.length;
          if (!prepared.changed) return undefined;
          if (!retry) applyCheckpoint(session, prepared.preparedCheckpoint);
          else retryCheckpoint = prepared.preparedCheckpoint ?? retryCheckpoint;
          runtimeContext = {
            ...(currentRuntime ?? runtimeContext),
            compactionCount: ((currentRuntime as AgentRuntimeContext | undefined)?.compactionCount ?? 0) + (prepared.summarized ? 1 : 0),
          };
          return { messages: latestStepMessages, runtimeContext };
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
      });
      return loop.stream({ messages, abortSignal });
    }
    const result = agent
      ? await startAgent()
      : streamText({
          ...settings,
          ...buildModelSettings(selection),
          ...buildPromptTransportOptions(messages, npm),
          abortSignal,
          streamRetries: 0,
          onError: ({ error }) => {
            callbackError = error;
          },
        });

    const pumped = await runner.pumpSdkStream({
      stream: result.stream,
      getAbortReason: () => abortReason,
      tools,
      abortSignal,
      isCurrent: current,
      formatError: buildErrorMessage,
      deferContextOverflow: !retry,
      hasSideEffect: () => hasExecutedSideEffectTool,
      isContextOverflow: isContextOverflowError,
    });
    if (pumped.aborted || !current()) return stop();
    const failure = pumped.error ?? callbackError;
    const overflow = pumped.contextOverflowBeforeOutput || (failure && classifyLLMError(failure, abortSignal).kind === 'context-overflow');
    // Never replay a visible response or a write, even when only the callback reports overflow.
    if (!retry && overflow && !pumped.hadVisibleOutput && !hasExecutedSideEffectTool) {
      const forced = await compact(withSystem(latestStepMessages), true);
      if (!current()) return stop();
      if (forced.changed) {
        retryCheckpoint = forced.preparedCheckpoint;
        messages = agent ? forced.messages.filter((m) => m.role !== 'system') : forced.messages;
        continue;
      }
    }
    if (failure) return stop(failure);

    const { totalUsage, finalStepUsage, finalStepText } = await readStepUsage(result);
    // Only Agent history keeps the original model/tool response sequence.
    const responseMessages = agent ? await Promise.resolve(result.responseMessages).catch(() => undefined) : undefined;
    const finishReason = agent ? await Promise.resolve(result.finishReason).catch(() => undefined) : undefined;
    if (!current()) return stop();
    const newResponses = responseMessages?.slice(previousResponseCount);
    const estimatedReply: ModelMessage[] = agent ? (newResponses ?? []) : finalStepText ? [{ role: 'assistant', content: finalStepText }] : [];
    const usage = buildApiTurnTokenUsage({
      totalUsage,
      finalStepUsage,
      tracker: session.usageTracker,
      currentMessages: [...latestStepMessages, ...estimatedReply],
      tools,
    });
    const start = agent ? latestStepMessages.map((message) => message.role).lastIndexOf('user') : -1;
    const snapshot = await finish({
      usage,
      agentHistory: agent
        ? {
            resumeMessages: start >= 0 ? latestStepMessages.slice(start + 1) : session.pending.agentResumeMessages,
            responseMessages: newResponses?.length ? newResponses : undefined,
          }
        : undefined,
      beforeCommit: () => applyCheckpoint(session, retryCheckpoint),
    });
    return {
      aborted: snapshot.aborted,
      failed: snapshot.aborted || snapshot.error !== undefined,
      error: snapshot.error,
      finishReason,
      finalText: snapshot.answerMarkdown,
      usage,
      responseMessages,
      snapshot,
    };
  }
}
