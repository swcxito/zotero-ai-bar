// SPDX-License-Identifier: AGPL-3.0-only
import { streamText, type LanguageModel, type ModelMessage } from 'ai';
import { getActiveModelContextLimit } from '../../utils/providers';
import { getPref } from '../../utils/prefs';
import { carryGlobalReaderContext } from '../../utils/globalReaderContext';
import { sanitizePersistedContextMessages } from '../turnHistory';
import type { Session } from '../chatManager';
import { debugLog } from './runtime';
import { buildPromptTransportOptions, buildTimeoutConfig } from './provider';
import {
  buildCompactionPrompt,
  calculateContextBudget,
  COMPACTION_SUMMARY_MAX_TOKENS,
  type ContextCheckpoint,
  createCheckpointMessage,
  planContextCompaction,
  pruneHistoricalToolResults,
} from '../contextCompaction';
async function summarizeCompactionHead(params: {
  model: LanguageModel;
  npm?: string;
  head: ModelMessage[];
  previousSummary?: string;
  abortSignal?: AbortSignal;
  session?: Session;
}): Promise<string> {
  const pending = params.session?.pending;
  let lastError: unknown;
  for (const toolOutputLimit of [2000, 500]) {
    try {
      const promptMessages = buildCompactionPrompt({
        previousSummary: params.previousSummary,
        messages: params.head,
        toolOutputLimit,
      });
      const promptTransport = buildPromptTransportOptions(promptMessages, params.npm);
      let streamError: unknown;
      const result = streamText({
        model: params.model,
        ...promptTransport,
        abortSignal: params.abortSignal,
        timeout: buildTimeoutConfig({ kind: 'compaction' }),
        maxOutputTokens: COMPACTION_SUMMARY_MAX_TOKENS,
        maxRetries: 1,
        streamRetries: 0,
        onError: ({ error }) => {
          streamError ??= error;
        },
      });
      // SDK 7 may resolve text with a partial response even on a failed stream.
      const [text, reason] = await Promise.all([result.text, result.finishReason]);
      try {
        const compactionUsage = await result.usage;
        if (params.session && pending === params.session.pending && !params.abortSignal?.aborted)
          params.session.usageTracker.recordCompaction(compactionUsage);
      } catch {
        // Compaction usage accounting is advisory.
      }
      if (streamError != null) throw streamError;
      if (reason !== 'stop') throw new Error(`Incomplete context checkpoint (finish reason: ${reason}).`);
      if (text.trim()) return text.trim();
      lastError = new Error('Compaction returned an empty checkpoint.');
    } catch (error) {
      if (params.abortSignal?.aborted || pending !== params.session?.pending) throw error;
      lastError = error;
    }
  }
  throw lastError ?? new Error('Context compaction failed.');
}

export interface PreparedCheckpoint {
  history: ModelMessage[];
  checkpoint: ContextCheckpoint;
}

export function applyCheckpoint(session: Session, prepared: PreparedCheckpoint | undefined): void {
  if (!prepared) return;
  session.conversationHistory = prepared.history;
  session.contextCheckpoint = prepared.checkpoint;
  if (session.lastTurnSnapshot) session.lastTurnSnapshot.historyLengthBeforeTurn = prepared.history.length;
  if (typeof addon !== 'undefined') addon.chatManager?.persistActiveContext?.(session);
}

// Keep retry checkpoints speculative until the request succeeds. A failed,
// aborted or superseded retry must leave even the persisted retry boundary intact.
export async function compactRequestMessages(params: {
  messages: ModelMessage[];
  session: Session;
  model: LanguageModel;
  npm?: string;
  tools?: Record<string, any>;
  outputAllowance?: number;
  force?: boolean;
  contextLimit?: number;
}): Promise<{ messages: ModelMessage[]; changed: boolean; summarized: boolean; preparedCheckpoint?: PreparedCheckpoint }> {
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
  const checkpoint: ContextCheckpoint = {
    summary,
    coveredThroughTurnId: coveredTurn?.id ?? params.session.contextCheckpoint?.coveredThroughTurnId,
    createdAt: Date.now(),
    recentTail: sanitizePersistedContextMessages(completedTail),
  };
  debugLog(`[zaibar-compaction] checkpoint created, head=${plan.head.length}, tail=${tail.length}, intraTurn=${Boolean(plan.intraTurn)}`);
  return {
    messages: [...systemMessages, checkpointMessage, ...tail],
    changed: true,
    summarized: true,
    preparedCheckpoint: { history: [checkpointMessage, ...completedTail], checkpoint },
  };
}
