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
} from '../../ui/hosts/chat/chatUI';
import { getPref } from '../../utils/prefs';
import type { MarkdownRenderContext } from '../../utils/markdown';
import { buildClaudeFollowUp, buildClaudeInput, claudeCodeModelSelection, claudeEffort, redactClaudeError, type ClaudeToolEvent } from './protocol';
import { ClaudeLiveProcess, runClaudeCode } from './runtime';
import { contextFingerprint } from '../codex/policy';
import { claudeCodeEfforts, refreshClaudeCodeModels } from './settings';
import { zoteroToolServer } from './tools';

/** Chat sessions' kept CLI processes, in LRU order by session id. Translation always uses a one-off process. */
const liveProcesses = new Map<string, ClaudeLiveProcess>();
/** Processes currently allocated to an active turn (including before `live.run()` starts), never evicted by LRU. */
const inFlightLiveProcesses = new Set<ClaudeLiveProcess>();
/** Cap concurrent idle CLI processes so opening many paper tabs does not accumulate gigabytes of idle runtimes. */
const MAX_LIVE_PROCESSES = 3;
let liveProcessesEpoch = 0;

export function stopClaudeLiveProcesses(): void {
  liveProcessesEpoch++;
  for (const live of liveProcesses.values()) live.kill();
  liveProcesses.clear();
  for (const live of inFlightLiveProcesses) live.kill();
  inFlightLiveProcesses.clear();
}

function pruneLiveProcesses(): void {
  for (const [id, live] of liveProcesses) {
    if (live.dead) liveProcesses.delete(id);
  }
}

function evictIdleLiveProcesses(maxCount: number): void {
  pruneLiveProcesses();
  if (liveProcesses.size <= maxCount) return;
  for (const [id, live] of liveProcesses) {
    if (liveProcesses.size <= maxCount) break;
    if (live.busy || inFlightLiveProcesses.has(live)) continue;
    live.kill();
    liveProcesses.delete(id);
  }
}

/**
 * Verify that `onLLMStreamEndV2` only appended this turn's own user/assistant
 * messages onto `historyBefore` (and did not merge remote WebDAV turns or rewrite
 * earlier history that the kept CLI process never saw).
 */
function historyAppendedOnlyCurrentTurn(
  historyBeforeLength: number,
  historyBeforeFingerprint: string,
  userMessageBefore: ModelMessage | undefined,
  historyAfter: ModelMessage[]
): boolean {
  if (historyAfter.length < historyBeforeLength) return false;
  if (contextFingerprint(historyAfter.slice(0, historyBeforeLength)) !== historyBeforeFingerprint) return false;
  const tail = historyAfter.slice(historyBeforeLength);
  if (tail.length === 0) return true;
  if (tail.length > 2) return false;
  if (userMessageBefore) {
    if (contextFingerprint(tail[0]) !== contextFingerprint(userMessageBefore)) return false;
    return tail.length === 1 || tail[1]?.role === 'assistant';
  }
  return tail.length === 1 && tail[0]?.role === 'assistant';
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
  agent: boolean,
  signal?: AbortSignal
): Promise<{ live: ClaudeLiveProcess; input: string }> {
  const epoch = liveProcessesEpoch;
  const system = messages[0]?.role === 'system' ? contextFingerprint(messages[0].content) : '';
  const allowCustom = getPref('claudeCode.allowCustomSettings') === true;
  const key = JSON.stringify([model, effort ?? '', agent, system, allowCustom]);
  const existing = liveProcesses.get(session.id);
  if (existing?.matches(key, contextFingerprint(session.conversationHistory))) {
    // Refresh LRU recency and protect from concurrent eviction before run() starts.
    liveProcesses.delete(session.id);
    liveProcesses.set(session.id, existing);
    inFlightLiveProcesses.add(existing);
    return { live: existing, input: buildClaudeFollowUp(messages.at(-1)! as any) };
  }
  existing?.kill();
  liveProcesses.delete(session.id);
  const input = buildClaudeInput(messages);
  evictIdleLiveProcesses(MAX_LIVE_PROCESSES - 1);
  const live = await ClaudeLiveProcess.open(key, model, effort, agent, true, signal);
  if (signal?.aborted || epoch !== liveProcessesEpoch) {
    live.kill();
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    throw new Error('Claude Code stopped.');
  }
  const raced = liveProcesses.get(session.id);
  if (raced && raced !== live) {
    raced.kill();
    liveProcesses.delete(session.id);
  }
  inFlightLiveProcesses.add(live);
  liveProcesses.set(session.id, live);
  evictIdleLiveProcesses(MAX_LIVE_PROCESSES);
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
  let liveCommitted = false;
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
    // added, the text written so far is rendered in full.
    // Render every delta, as the API and Codex paths do. Without force the chat waits for 20 new
    // characters, which shows a slow model's answer in visible jumps. The cache keeps each render cheap,
    // and the CLI reader waits for the render, so fast output is coalesced.
    const renderContext: MarkdownRenderContext = new Map();
    let unflushed: { fullText: string; segmentText: string } | undefined;
    let segmented = agent;
    const flushBeforeTool = async () => {
      const pending = unflushed;
      unflushed = undefined;
      if (pending?.segmentText.trim() && !signal?.aborted) await onLLMStreamUpdateV2({ session, ...pending, force: true, renderContext });
    };
    const server = agent ? zoteroToolServer(session, signal, messages, flushBeforeTool) : undefined;
    const onText = async (fullText: string, segmentText: string) => {
      if (translation || signal?.aborted) return;
      unflushed = { fullText, segmentText };
      if (!segmented) return onLLMStreamUpdateV2({ session, fullText, force: true, renderContext });
      if (!segmentText.trim()) return;
      await onLLMStreamUpdateV2({ session, fullText, segmentText, force: true, renderContext });
      // Already shown in full, so the flush before the next tool card has nothing to add.
      if (unflushed?.fullText === fullText && unflushed.segmentText === segmentText) unflushed = undefined;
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
    const historyBefore = session.conversationHistory.slice();
    const historyBeforeFingerprint = contextFingerprint(historyBefore);
    const lastMessage = messages.at(-1);
    const userMessageBefore = session.pending.userMessage ?? (lastMessage?.role === 'user' ? lastMessage : undefined);
    if (translation) {
      const input = buildClaudeInput(messages, true);
      result = await runClaudeCode(model, input, signal, onText, effort, server, { webSearch: false });
    } else {
      const { live, input } = await liveProcessFor(session, messages, model, effort, agent, signal);
      liveTurn = live;
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      result = await live.run(input, signal, onText, server, onToolEvent);
    }
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    // After a CLI upgrade the aliases point at new versions; update the menu names in the background.
    void refreshClaudeCodeModels(result.path, result.version).catch(() => undefined);
    if (result.usage) {
      const { cache_read_input_tokens: cachedTokens, cache_creation_input_tokens: cacheWriteTokens } = result.usage;
      const promptTokens = (result.usage.input_tokens ?? 0) + (cachedTokens ?? 0) + (cacheWriteTokens ?? 0);
      const completionTokens = result.usage.output_tokens ?? 0;
      usage = {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        ...(cachedTokens !== undefined && { cachedTokens }),
        ...(cacheWriteTokens !== undefined && { cacheWriteTokens }),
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
    } else if (!segmented) await onLLMStreamUpdateV2({ session, fullText: result.text, force: true, renderContext });
    else if (result.segment.trim())
      await onLLMStreamUpdateV2({ session, fullText: result.text, segmentText: result.segment, force: true, renderContext });
    onLLMStreamEndV2(session, usage);
    // Keep the process only if AI Bar's recorded history still matches what the CLI saw.
    // Remote history merges (e.g. WebDAV sync while the turn ran) invalidate the CLI's context.
    if (liveTurn) {
      if (historyAppendedOnlyCurrentTurn(historyBefore.length, historyBeforeFingerprint, userMessageBefore, session.conversationHistory)) {
        liveTurn.context = contextFingerprint(session.conversationHistory);
        liveCommitted = true;
      } else {
        liveTurn.kill();
        if (liveProcesses.get(session.id) === liveTurn) liveProcesses.delete(session.id);
      }
    }
  } catch (error) {
    if (liveTurn && !liveCommitted) {
      liveTurn.kill();
      if (liveProcesses.get(session.id) === liveTurn) liveProcesses.delete(session.id);
    }
    if (signal?.aborted || (error as Error).name === 'AbortError' || (error as Error).name === 'FullTextRequestCancelledError')
      onLLMStreamEndV2(session, usage, true);
    else {
      controller?.abort();
      onLLMStreamErrorV2({ session, error: redactClaudeError((error as Error).message || 'Claude Code request failed.') });
    }
  } finally {
    if (liveTurn) inFlightLiveProcesses.delete(liveTurn);
    evictIdleLiveProcesses(MAX_LIVE_PROCESSES);
  }
}
