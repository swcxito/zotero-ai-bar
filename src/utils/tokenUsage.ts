import { tokenUsage as createSdkTokenUsage, type LanguageModelUsage, type ModelMessage } from 'ai';
import { formatTokenCount, type ContextTokenInfo } from './tokenCount';
export { formatTokenCount, type ContextTokenInfo } from './tokenCount';
import type { TokenCounts, TokenUsage } from '../modules/chatManager';
import { estimateMessagesTokens } from '../modules/contextCompaction';
import { getString } from './locale';

const MAX_USAGE_RECORDS = 200;

function validCount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function hasReportedTokenUsage(raw: any): boolean {
  if (!raw || typeof raw !== 'object') return false;
  return (
    validCount(raw.inputTokens) !== undefined ||
    validCount(raw.promptTokens) !== undefined ||
    validCount(raw.outputTokens) !== undefined ||
    validCount(raw.completionTokens) !== undefined ||
    validCount(raw.totalTokens) !== undefined
  );
}

/**
 * Normalize AI SDK 7 `LanguageModelUsage` (with nested `inputTokenDetails` /
 * `outputTokenDetails`) as well as subscription backend and legacy usage shapes.
 * Distinguishes unreported (`undefined`) from reported zero (`0`).
 */
export function normalizeTokenCounts(raw: any): TokenCounts {
  const promptTokens = validCount(raw?.inputTokens) ?? validCount(raw?.promptTokens);
  const completionTokens = validCount(raw?.outputTokens) ?? validCount(raw?.completionTokens);
  const totalTokens =
    validCount(raw?.totalTokens) ?? (promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined);
  const cacheReadTokens =
    validCount(raw?.inputTokenDetails?.cacheReadTokens) ??
    validCount(raw?.cacheReadTokens) ??
    validCount(raw?.cachedInputTokens) ??
    validCount(raw?.cachedTokens);
  const cacheWriteTokens =
    validCount(raw?.inputTokenDetails?.cacheWriteTokens) ?? validCount(raw?.cacheWriteTokens) ?? validCount(raw?.cacheWriteInputTokens);
  const reasoningTokens = validCount(raw?.outputTokenDetails?.reasoningTokens) ?? validCount(raw?.reasoningTokens);
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(cacheReadTokens !== undefined ? { cachedTokens: cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(raw?.estimated === true ? { estimated: true } : {}),
  };
}

export function persistedTokenCounts(raw: unknown): TokenCounts | undefined {
  const counts = normalizeTokenCounts(raw);
  const entries = Object.entries(counts).filter(([, value]) => value !== undefined);
  return entries.length ? Object.fromEntries(entries) : undefined;
}

export function normalizeUsage(raw: any): TokenUsage {
  const usage: TokenUsage = normalizeTokenCounts(raw);
  if (raw?.cumulative) usage.cumulative = normalizeTokenCounts(raw.cumulative);
  if (raw?.context) usage.context = normalizeTokenCounts(raw.context);
  if (typeof raw?.contextWindow === 'number' && Number.isFinite(raw.contextWindow) && raw.contextWindow > 0) {
    usage.contextWindow = raw.contextWindow;
  }
  return usage;
}

/**
 * Per-session API usage aggregator backed by AI SDK 7's `tokenUsage()`.
 * Keeps cumulative billing totals (including labeled compaction calls)
 * strictly separate from the latest chat step's context occupancy, preserves
 * unreported vs reported-zero detail counts, and bounds record growth.
 */
export interface SessionUsageTracker {
  record(usage: LanguageModelUsage | undefined, meta?: { stepNumber?: number; label?: string }): TokenCounts | undefined;
  onStepEnd: (event: { readonly usage: LanguageModelUsage; readonly stepNumber?: number }) => void;
  recordCompaction(usage: LanguageModelUsage | undefined): TokenCounts | undefined;
  readonly lastChatStep: TokenCounts | undefined;
  readonly totals: TokenCounts | undefined;
  readonly recordCount: number;
  reset(): void;
}

export function createSessionUsageTracker(): SessionUsageTracker {
  let sdk = createSdkTokenUsage();
  let hasReportedCacheRead = false;
  let hasReportedCacheWrite = false;
  let hasReportedReasoning = false;
  let lastChatStep: TokenCounts | undefined;

  const foldOldestIfNeeded = () => {
    // Keep the last 200 steps intact, plus one aggregate for all earlier usage.
    const records = sdk.records;
    if (records.length <= MAX_USAGE_RECORDS + 1) return;
    const earlier = createSdkTokenUsage({ snapshot: { records: records.slice(0, -MAX_USAGE_RECORDS) } });
    sdk = createSdkTokenUsage({ snapshot: { records: [earlier.totals, ...records.slice(-MAX_USAGE_RECORDS)] } });
  };

  const record = (usage: LanguageModelUsage | undefined, meta?: { stepNumber?: number; label?: string }): TokenCounts | undefined => {
    if (!hasReportedTokenUsage(usage)) return undefined;
    const normalized = normalizeTokenCounts(usage);
    sdk.record(usage!, meta);
    if (normalized.cachedTokens !== undefined) hasReportedCacheRead = true;
    if (normalized.cacheWriteTokens !== undefined) hasReportedCacheWrite = true;
    if (normalized.reasoningTokens !== undefined) hasReportedReasoning = true;
    if (meta?.label !== 'compaction') {
      lastChatStep = normalized;
    }
    foldOldestIfNeeded();
    return normalized;
  };

  const onStepEnd = (event: { readonly usage: LanguageModelUsage; readonly stepNumber?: number }) => {
    record(event.usage, { stepNumber: event.stepNumber, label: 'step' });
  };

  const recordCompaction = (usage: LanguageModelUsage | undefined) => record(usage, { label: 'compaction' });

  const reset = () => {
    sdk.reset();
    hasReportedCacheRead = false;
    hasReportedCacheWrite = false;
    hasReportedReasoning = false;
    lastChatStep = undefined;
  };

  return {
    record,
    onStepEnd,
    recordCompaction,
    get lastChatStep() {
      return lastChatStep;
    },
    get totals() {
      if (!sdk.records.length) return undefined;
      const t = sdk.totals;
      return {
        promptTokens: t.inputTokens,
        completionTokens: t.outputTokens,
        totalTokens: t.totalTokens,
        ...(hasReportedCacheRead ? { cachedTokens: t.cachedInputTokens } : {}),
        ...(hasReportedCacheWrite ? { cacheWriteTokens: t.cacheWriteTokens } : {}),
        ...(hasReportedReasoning ? { reasoningTokens: t.reasoningTokens } : {}),
      };
    },
    get recordCount() {
      return Math.min(sdk.records.length, MAX_USAGE_RECORDS);
    },
    reset,
  };
}

/**
 * Assemble the three separated API usage metrics for a completed request:
 * - top-level: this request's total consumption (`await result.usage`)
 * - `context`: current context window occupancy from `(await result.finalStep).usage`,
 *   falling back to the last known chat step or local message token estimation
 *   when provider usage is unreported (never using multi-step cumulative totals!)
 * - `cumulative`: cross-request cumulative totals from `SessionUsageTracker`
 */
export function buildApiTurnTokenUsage(params: {
  totalUsage?: LanguageModelUsage;
  finalStepUsage?: LanguageModelUsage;
  tracker?: SessionUsageTracker;
  currentMessages?: readonly ModelMessage[];
  tools?: Record<string, unknown>;
  contextWindow?: number;
}): TokenUsage | undefined {
  const hasTotal = hasReportedTokenUsage(params.totalUsage);
  const hasFinal = hasReportedTokenUsage(params.finalStepUsage);
  const turnTotal = hasTotal ? normalizeTokenCounts(params.totalUsage) : {};

  let context: TokenCounts | undefined;
  if (hasFinal) {
    context = normalizeTokenCounts(params.finalStepUsage);
  } else if (params.tracker?.lastChatStep) {
    context = { ...params.tracker.lastChatStep };
  } else if (params.currentMessages?.length) {
    const estimated = estimateMessagesTokens(params.currentMessages, params.tools);
    context = {
      promptTokens: estimated,
      totalTokens: estimated,
      estimated: true,
    };
  }

  const cumulative = params.tracker?.totals;
  if (!hasTotal && !context && !cumulative) return undefined;

  return {
    ...turnTotal,
    ...(context ? { context } : {}),
    ...(cumulative ? { cumulative } : {}),
    ...(params.contextWindow && params.contextWindow > 0 ? { contextWindow: params.contextWindow } : {}),
  };
}

export function formatTokenIO(inputTokens: number | undefined, outputTokens: number | undefined, estimated?: boolean): string {
  const prefix = estimated ? '~' : '';
  const inputStr = typeof inputTokens === 'number' && Number.isFinite(inputTokens) ? `${prefix}${inputTokens.toLocaleString()}` : '—';
  const outputStr = typeof outputTokens === 'number' && Number.isFinite(outputTokens) ? `${prefix}${outputTokens.toLocaleString()}` : '—';
  return `${getString('token-usage-input')}: ${inputStr} · ${getString('token-usage-output')}: ${outputStr}`;
}

export function contextTokenInfo(usage: TokenUsage | undefined, contextLimit?: number): ContextTokenInfo {
  if (!usage) return { text: '', title: '' };
  const label = getString('token-usage-context');
  // Never fall back to multi-step cumulative billing totals for context window occupancy.
  const counts = usage.context ?? usage;
  const usedTokens = counts.totalTokens ?? counts.promptTokens;
  const effectiveLimit =
    (typeof usage.contextWindow === 'number' && usage.contextWindow > 0 ? usage.contextWindow : undefined) ??
    (typeof contextLimit === 'number' && contextLimit > 0 ? contextLimit : undefined);

  let ratio: number | undefined;
  let percentText: string | undefined;
  if (effectiveLimit && usedTokens !== undefined) {
    ratio = Math.min(1, Math.max(0, usedTokens / effectiveLimit));
    const pct = ratio * 100;
    const pctStr = pct > 0 && pct < 1 ? pct.toFixed(1) : Math.round(pct).toString();
    percentText = `${counts.estimated ? '~' : ''}${pctStr}%`;
  }

  const usedFormatted = `${counts.estimated && usedTokens !== undefined ? '~' : ''}${formatTokenCount(usedTokens)}`;
  const usageText = `${usedFormatted} / ${effectiveLimit ? formatTokenCount(effectiveLimit) : '—'}`;
  const ioText = formatTokenIO(counts.promptTokens, counts.completionTokens, counts.estimated);
  const text = percentText ? `${label}: ${usageText} · ${percentText}` : `${label}: ${usageText}`;
  return {
    text,
    title: ioText,
    label,
    usageText,
    ioText,
    ...(ratio !== undefined ? { ratio, percentText } : {}),
  };
}
