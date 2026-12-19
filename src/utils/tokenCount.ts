export function formatTokenCount(n: number | undefined): string {
  if (n === undefined || Number.isNaN(n)) return '—';
  if (n < 1000) return String(n);
  if (n < 100000) return (n / 1000).toFixed(1) + 'K';
  if (n < 1000000) return Math.round(n / 1000) + 'K';
  return (n / 1000000).toFixed(1) + 'M';
}

export interface ContextTokenInfo {
  text: string;
  title: string;
  /** Context window occupancy ratio in [0, 1] when both used tokens and contextLimit are known. */
  ratio?: number;
  /** Formatted percentage (e.g. "0.4%", "25%") when ratio is known. */
  percentText?: string;
  /** Line 2: used tokens and total context window size (e.g. "12.4K / 128K"). */
  usageText?: string;
  /** Line 3: input and output token breakdown (e.g. "Input: 10,200 · Output: 2,200"). */
  ioText?: string;
  /** Metric label ("Context"). */
  label?: string;
}
