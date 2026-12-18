import type { ModelMessage } from 'ai';
import type { Session, TokenUsage } from '../chatManager';
import { normalizeTranslationResultCandidate, type TranslationRequestMeta } from '../../utils/translation';
import {
  onLLMStreamStartV2,
  onLLMStreamUpdateV2,
  onLLMStreamEndV2,
  onLLMStreamErrorV2,
  onToolCallEndV2,
  onToolCallStartV2,
  onTranslationResultV2,
} from '../chatUI';
import { getPref } from '../../utils/prefs';
import { buildClaudeFollowUp, buildClaudeInput, claudeCodeModelSelection, claudeEffort, redactClaudeError, type ClaudeToolEvent } from './protocol';
import { ClaudeLiveProcess, runClaudeCode } from './runtime';
import { contextFingerprint } from '../codex/policy';
import { claudeCodeEfforts, refreshClaudeCodeModels } from './settings';
import { zoteroToolServer } from './tools';

/** Chat sessions' kept CLI processes, by session id. Translation always uses a one-off process. */
const liveProcesses = new Map<string, ClaudeLiveProcess>();

export function stopClaudeLiveProcesses(): void {
  for (const live of liveProcesses.values()) live.kill();
  liveProcesses.clear();
}

/**
 * Reuse the session's process only when it was started with the same settings and
 * system prompt and its conversation is exactly AI Bar's current history; otherwise
 * start a new one that receives the whole history.
 */
async function liveProcessFor(
  session: Session,
  messages: ModelMessage[],
  model: string,
  effort: string | undefined,
  agent: boolean
): Promise<{ live: ClaudeLiveProcess; input: string }> {
  const system = messages[0]?.role === 'system' ? contextFingerprint(messages[0].content) : '';
  const key = JSON.stringify([model, effort ?? '', agent, system]);
  const existing = liveProcesses.get(session.id);
  if (existing?.matches(key, contextFingerprint(session.conversationHistory)))
    return { live: existing, input: buildClaudeFollowUp(messages.at(-1)! as any) };
  existing?.kill();
  liveProcesses.delete(session.id);
  const input = buildClaudeInput(messages);
  const live = await ClaudeLiveProcess.open(key, model, effort, agent, true);
  liveProcesses.set(session.id, live);
  return { live, input };
}

export async function streamClaudeCode(
  messagesPromise: ModelMessage[] | Promise<ModelMessage[]>,
  session: Session,
  translation?: TranslationRequestMeta
): Promise<void> {
  const controller = session.pending.abortController;
  const signal = controller?.signal;
  let usage: TokenUsage | undefined;
  let liveTurn: ClaudeLiveProcess | undefined;
  try {
    onLLMStreamStartV2(session);
    const messages = await messagesPromise;
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const agent = !translation && session.effectiveChatMode === 'agent';
    const model = claudeCodeModelSelection(translation?.modelKey, addon.data.userProviderConfigV2?.active);
    if (!model) throw new Error('Select a Claude Code model first.');
    // Same rule as Codex: translation uses the lowest level unless it follows the chat.
    const efforts = claudeCodeEfforts(model);
    const effort = claudeEffort(
      efforts,
      translation && getPref('translate.thinkingDepth') !== 'follow-chat'
        ? efforts[0]
        : (session.pending.thinkingEffortOverride ?? session.claudeThinkingEffort ?? session.thinkingEffort)
    );
    // Agent mode: each assistant message is its own text block, so text written
    // after a tool call renders below that tool's card. Before a tool card is
    // added, the text written so far is rendered in full (streaming renders are throttled).
    let unflushed: { fullText: string; segmentText: string } | undefined;
    let segmented = agent;
    const flushBeforeTool = async () => {
      const pending = unflushed;
      unflushed = undefined;
      if (pending?.segmentText.trim() && !signal?.aborted) await onLLMStreamUpdateV2({ session, ...pending, force: true });
    };
    const server = agent ? zoteroToolServer(session, signal, messages, flushBeforeTool) : undefined;
    const onText = async (fullText: string, segmentText: string) => {
      if (translation || signal?.aborted) return;
      unflushed = { fullText, segmentText };
      if (!segmented) return onLLMStreamUpdateV2({ session, fullText });
      if (segmentText.trim()) await onLLMStreamUpdateV2({ session, fullText, segmentText });
    };
    const onToolEvent = async (event: ClaudeToolEvent) => {
      if (signal?.aborted) return;
      segmented = true;
      if (event.kind === 'start') {
        await flushBeforeTool();
        if (!signal?.aborted) onToolCallStartV2(session, { toolCallId: event.id, toolName: event.name, input: event.input ?? {} });
      } else {
        onToolCallEndV2(session, { toolCallId: event.id, toolName: event.name, output: event.output ?? {} });
      }
    };
    let result: Awaited<ReturnType<typeof runClaudeCode>>;
    if (translation) {
      const input = buildClaudeInput(messages, true);
      result = await runClaudeCode(model, input, signal, onText, effort, server, { webSearch: false });
    } else {
      const { live, input } = await liveProcessFor(session, messages, model, effort, agent);
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      try {
        result = await live.run(input, signal, onText, server, onToolEvent);
      } catch (error) {
        if (liveProcesses.get(session.id) === live) liveProcesses.delete(session.id);
        throw error;
      }
      liveTurn = live;
    }
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    // After a CLI upgrade the aliases point at new versions; update the menu names in the background.
    void refreshClaudeCodeModels(result.path, result.version).catch(() => undefined);
    if (result.usage) {
      const promptTokens =
        (result.usage.input_tokens || 0) + (result.usage.cache_read_input_tokens || 0) + (result.usage.cache_creation_input_tokens || 0);
      const completionTokens = result.usage.output_tokens || 0;
      usage = {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        ...(result.contextWindow && result.contextWindow > 0 ? { contextWindow: result.contextWindow } : {}),
      };
    }
    if (translation) {
      const text = result.text
        .trim()
        .replace(/^```(?:json)?\s*\n?/, '')
        .replace(/\n?```$/, '');
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error('Claude Code returned invalid translation JSON. Please retry.');
      }
      const normalized = normalizeTranslationResultCandidate(parsed, translation.selectedText);
      if (!normalized) throw new Error('Claude Code returned an incomplete translation. Please retry.');
      onTranslationResultV2(session, normalized);
    } else if (!segmented) await onLLMStreamUpdateV2({ session, fullText: result.text, force: true });
    else if (result.segment.trim()) await onLLMStreamUpdateV2({ session, fullText: result.text, segmentText: result.segment, force: true });
    onLLMStreamEndV2(session, usage);
    // The kept process now holds the history AI Bar has just recorded.
    if (liveTurn) liveTurn.context = contextFingerprint(session.conversationHistory);
  } catch (error) {
    if (signal?.aborted || (error as Error).name === 'AbortError' || (error as Error).name === 'FullTextRequestCancelledError')
      onLLMStreamEndV2(session, usage, true);
    else {
      controller?.abort();
      onLLMStreamErrorV2({ session, error: redactClaudeError((error as Error).message || 'Claude Code request failed.') });
    }
  }
}
