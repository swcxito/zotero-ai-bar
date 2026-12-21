import type { ModelMessage } from 'ai';
import type { Session, TokenUsage } from '../chatManager';
import { normalizeTranslationResultCandidate, type TranslationRequestMeta } from '../../utils/translation';
import { beginTurnDisplay, type TurnDisplayHandle } from '../../ui/hosts/chat/chatUI';
import { CumulativeTextAdapter, toTranslationData } from '../uiMessageStream';
import type { ChatUIMessageChunk } from '../../types/chatUIMessage';
import { getPref } from '../../utils/prefs';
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
  const token =
    typeof session.ensureRequestToken === 'function'
      ? session.ensureRequestToken()
      : {
          sessionId: session.id,
          requestId: session.pending.requestId ?? 1,
          pending: session.pending,
          abortController: session.pending.abortController,
        };
  const controller = session.pending.abortController;
  const signal = controller?.signal;
  let display: TurnDisplayHandle | undefined;
  let usage: TokenUsage | undefined;
  let liveTurn: ClaudeLiveProcess | undefined;
  let liveCommitted = false;

  try {
    display = beginTurnDisplay(session, 'claude-code', token);
    const chunks = display.runner.chunks;
    const textAdapter = new CumulativeTextAdapter(chunks, 'claude-seg');
    const messages = await messagesPromise;
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const agent = !translation && session.effectiveChatMode === 'agent';
    const model = claudeCodeModelSelection(translation?.modelKey, addon.data.userProviderConfigV2?.active);
    if (!model) throw new Error('Select a Claude Code model first.');
    const efforts = claudeCodeEfforts(model);
    const effort = claudeEffort(
      efforts,
      translation && getPref('translate.thinkingDepth') !== 'follow-chat'
        ? efforts[0]
        : (session.pending.thinkingEffortOverride ?? session.claudeThinkingEffort ?? session.thinkingEffort)
    );

    let segmented = agent;
    let lastFullText = '';
    const flushBeforeTool = async () => {
      textAdapter.splitSegment();
      chunks.flushBuffered();
    };
    const server = agent ? zoteroToolServer(session, signal, messages, flushBeforeTool, (c) => chunks.push(c)) : undefined;
    const onText = async (fullText: string, segmentText: string) => {
      if (translation || signal?.aborted) return;
      if (!segmented) {
        lastFullText = fullText;
        textAdapter.pushSnapshot(fullText);
        return;
      }
      if (segmentText.trim()) {
        textAdapter.pushSnapshot(segmentText);
      } else if (fullText !== lastFullText && !segmentText) {
        textAdapter.splitSegment();
      }
      lastFullText = fullText;
    };
    const onToolEvent = async (event: ClaudeToolEvent) => {
      if (signal?.aborted) return;
      segmented = true;
      if (event.kind === 'start') {
        await flushBeforeTool();
        if (!signal?.aborted) {
          chunks.push({
            type: 'tool-input-available',
            toolCallId: event.id,
            toolName: event.name,
            input: event.input ?? {},
            dynamic: true,
          } as ChatUIMessageChunk);
        }
      } else {
        chunks.push({
          type: 'tool-output-available',
          toolCallId: event.id,
          toolName: event.name,
          output: event.output ?? {},
          dynamic: true,
        } as ChatUIMessageChunk);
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
      chunks.pushTranslation(`tr:${token.requestId}`, {
        data: toTranslationData(normalized),
        isToolTranslation: false,
        final: true,
        markdown: normalized.translatedText,
      });
    } else if (!segmented) {
      textAdapter.pushSnapshot(result.text);
    } else if (result.segment.trim()) {
      textAdapter.pushSnapshot(result.segment);
    }

    await display.finish({ usage });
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
    if (signal?.aborted || (error as Error).name === 'AbortError' || (error as Error).name === 'FullTextRequestCancelledError') {
      if (display) await display.finish({ usage, aborted: true });
    } else {
      controller?.abort();
      const target = display ?? beginTurnDisplay(session, 'claude-code', token);
      await target.finish({ error: redactClaudeError((error as Error).message || 'Claude Code request failed.') });
    }
  } finally {
    if (liveTurn) inFlightLiveProcesses.delete(liveTurn);
    evictIdleLiveProcesses(MAX_LIVE_PROCESSES);
  }
}
