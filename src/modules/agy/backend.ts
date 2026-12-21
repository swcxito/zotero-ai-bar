import type { ModelMessage } from 'ai';
import type { Session, TokenUsage } from '../chatManager';
import { normalizeTranslationResultCandidate, type TranslationRequestMeta } from '../../utils/translation';
import { beginTurnDisplay, type TurnDisplayHandle } from '../../ui/hosts/chat/chatUI';
import { CumulativeTextAdapter, toTranslationData } from '../uiMessageStream';
import { getPref } from '../../utils/prefs';
import { agyEffort, agyModelSelection, buildAgyPrompt, redactAgyError } from './protocol';
import { runAgy } from './runtime';
import { agyEfforts, refreshAgyModels, updateAgyModelContextWindow } from './settings';
import { zoteroAgyToolServer } from './tools';

export async function streamAgy(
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

  try {
    display = beginTurnDisplay(session, 'agy', token);
    const chunks = display.runner.chunks;
    const textAdapter = new CumulativeTextAdapter(chunks, 'agy-seg');
    const messages = await messagesPromise;
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const agent = !translation && session.effectiveChatMode === 'agent';
    const model = agyModelSelection(translation?.modelKey, addon.data.userProviderConfigV2?.active);
    if (!model) throw new Error('Select an Antigravity model first.');
    const efforts = agyEfforts(model);
    const effort = agyEffort(
      efforts,
      translation && getPref('translate.thinkingDepth') !== 'follow-chat'
        ? efforts[0]
        : (session.pending.thinkingEffortOverride ?? session.agyThinkingEffort ?? session.thinkingEffort)
    );

    const server = agent
      ? zoteroAgyToolServer(
          session,
          signal,
          messages,
          async () => {
            textAdapter.splitSegment();
            chunks.flushBuffered();
          },
          (chunk) => chunks.push(chunk)
        )
      : undefined;

    const result = await runAgy(
      model,
      buildAgyPrompt(
        messages,
        !!translation,
        server?.tools.map((tool) => tool.name)
      ),
      signal,
      async (fullText, segmentText) => {
        if (translation || signal?.aborted) return;
        if (!agent) {
          textAdapter.pushSnapshot(fullText);
          return;
        }
        if (segmentText.trim()) textAdapter.pushSnapshot(segmentText);
      },
      effort,
      server
    );

    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    void refreshAgyModels(result.version).catch(() => undefined);
    if (result.contextWindow > 0) void updateAgyModelContextWindow(model, result.contextWindow).catch(() => undefined);
    if (result.usage) {
      const promptTokens = (result.usage.inputTokens || 0) + (result.usage.cachedReadTokens || 0) + (result.usage.cachedWriteTokens || 0);
      const completionTokens = result.usage.outputTokens || 0;
      const totalTokens = result.usage.totalTokens || promptTokens + completionTokens;
      usage = { promptTokens, completionTokens, totalTokens };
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
        throw new Error('Antigravity returned invalid translation JSON. Please retry.');
      }
      const normalized = normalizeTranslationResultCandidate(parsed, translation.selectedText);
      if (!normalized) throw new Error('Antigravity returned an incomplete translation. Please retry.');
      chunks.pushTranslation(`tr:${token.requestId}`, {
        data: toTranslationData(normalized),
        isToolTranslation: false,
        final: true,
        markdown: normalized.translatedText,
      });
    } else if (!agent) {
      textAdapter.pushSnapshot(result.text);
    } else if (result.segment.trim()) {
      textAdapter.pushSnapshot(result.segment);
    }

    await display.finish({ usage });
  } catch (error) {
    if (signal?.aborted || (error as Error).name === 'AbortError' || (error as Error).name === 'FullTextRequestCancelledError') {
      if (display) await display.finish({ usage, aborted: true });
    } else {
      controller?.abort();
      const target = display ?? beginTurnDisplay(session, 'agy', token);
      const rawMessage =
        (error as Error)?.message ||
        (typeof error === 'string' ? error : error != null ? `${(error as any)?.name || typeof error}: ${String(error)}` : '');
      await target.finish({ error: redactAgyError(rawMessage || 'Antigravity request failed.') });
    }
  }
}
