import { formatTokenCount, type ContextTokenInfo } from './tokenCount';
export { formatTokenCount, type ContextTokenInfo } from './tokenCount';
import type { TokenCounts, TokenUsage } from '../modules/chatManager';
import { getString } from './locale';

export function normalizeTokenCounts(raw: any): TokenCounts {
  const count = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined);
  const promptTokens = count(raw?.inputTokens) ?? count(raw?.promptTokens);
  const completionTokens = count(raw?.outputTokens) ?? count(raw?.completionTokens);
  const totalTokens =
    count(raw?.totalTokens) ?? (promptTokens !== undefined && completionTokens !== undefined ? promptTokens + completionTokens : undefined);
  const cachedTokens =
    count(raw?.cachedTokens) ?? count(raw?.cachedInputTokens) ?? count(raw?.inputTokenDetails?.cacheReadTokens) ?? count(raw?.cacheReadTokens);
  const cacheWriteTokens = count(raw?.cacheWriteTokens) ?? count(raw?.cacheWriteInputTokens) ?? count(raw?.inputTokenDetails?.cacheWriteTokens);
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(cachedTokens !== undefined && { cachedTokens }),
    ...(cacheWriteTokens !== undefined && { cacheWriteTokens }),
  };
}

/** Keep only valid per-turn counts when saving or loading a reply. */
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

export function formatTokenIO(inputTokens: number | undefined, outputTokens: number | undefined): string {
  const inputStr = typeof inputTokens === 'number' && Number.isFinite(inputTokens) ? inputTokens.toLocaleString() : '—';
  const outputStr = typeof outputTokens === 'number' && Number.isFinite(outputTokens) ? outputTokens.toLocaleString() : '—';
  return `${getString('token-usage-input')}: ${inputStr} · ${getString('token-usage-output')}: ${outputStr}`;
}

export function contextTokenInfo(usage: TokenUsage | undefined, contextLimit?: number): ContextTokenInfo {
  if (!usage) return { text: '', title: '' };
  const label = getString('token-usage-context');
  const counts = usage.context ?? usage.cumulative ?? usage;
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
    percentText = `${pctStr}%`;
  }

  const usageText = `${formatTokenCount(usedTokens)} / ${effectiveLimit ? formatTokenCount(effectiveLimit) : '—'}`;
  const ioText = formatTokenIO(counts.promptTokens, counts.completionTokens);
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
