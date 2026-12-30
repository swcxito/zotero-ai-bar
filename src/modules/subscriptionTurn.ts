import { normalizeTranslationResultCandidate } from '../utils/translation';
import { toTranslationData } from './uiMessageStream';
import type { OrderedUIChunkController } from './uiMessageStream';

export function isCancelledTurn(signal: AbortSignal | undefined, error: unknown): boolean {
  const name = (error as Error | undefined)?.name;
  return !!signal?.aborted || name === 'AbortError' || name === 'FullTextRequestCancelledError';
}

export function publishSubscriptionTranslation(
  chunks: OrderedUIChunkController,
  requestId: number,
  text: string,
  selectedText: string,
  errors: { invalid: string; incomplete: string }
): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*\n?/, '')
        .replace(/\n?```$/, '')
    );
  } catch {
    throw new Error(errors.invalid);
  }
  const normalized = normalizeTranslationResultCandidate(parsed, selectedText);
  if (!normalized) throw new Error(errors.incomplete);
  chunks.pushTranslation(`tr:${requestId}`, {
    data: toTranslationData(normalized),
    isToolTranslation: false,
    final: true,
    markdown: normalized.translatedText,
  });
}
