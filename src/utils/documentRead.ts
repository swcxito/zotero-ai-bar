// SPDX-License-Identifier: AGPL-3.0-only
import { estimateTextTokens } from '../modules/contextCompaction';
import { parseRanges, formatRanges, splitRanges, rangeNumbers, type Interval } from './readRanges';
import type { ReadPayload } from './agentSchemas';

export function formatDocument(parts: string[], input: ReadPayload, budget: number, pdf: boolean) {
  const lines = !!input.lineRange;
  const lineMode = lines || !pdf;
  const units = lineMode ? parts.join('\n').split('\n') : parts;
  const raw = input.lineRange || input.pageRange;
  const ranges: Interval[] = raw ? parseRanges(raw) : [[1, units.length]];
  const { before, after } = splitRanges(ranges, units.length);
  const context = lines ? (input.contextLines ?? 2) : 0;
  const chunks: string[] = [];
  let last = 0,
    chars = 0,
    rowCount = 0;
  const sep = lineMode ? '\n' : '\n\n';
  // Only expand validated, clipped intervals. Never iterate to a caller-supplied endpoint.
  for (const n of rangeNumbers(before)) {
    const start = Math.max(1, n - context, last + 1);
    const end = Math.min(units.length, n + context);
    if (end <= last) continue;
    const rows: string[] = [];
    for (let j = start; j <= end; j++) {
      const value = units[j - 1];
      rows.push(lines ? j + ' | ' + value : pdf ? '[Page ' + j + ']\n' + value : value);
    }
    const chunk = rows.join(sep);
    const size = estimateTextTokens(JSON.stringify(chunk)) + 1;
    if (size > budget || (lines && (end - start + 1 + rowCount > 5000 || chars + chunk.length + (chunks.length ? 1 : 0) > 250000))) break;
    budget -= size;
    chars += chunk.length + (chunks.length ? 1 : 0);
    rowCount += rows.length;
    chunks.push(chunk);
    last = end;
  }
  // Include requested lines already delivered as context in the last chunk.
  const { before: returned, after: remaining } = splitRanges(before, last);
  return {
    text: chunks.join(sep),
    ...(lineMode
      ? {
          returnedLineRange: formatRanges(returned),
          remainingLineRange: formatRanges(remaining) || undefined,
          outOfBoundsLineRange: formatRanges(after) || undefined,
        }
      : {
          returnedPageRange: formatRanges(returned),
          remainingPageRange: formatRanges(remaining) || undefined,
          outOfBoundsPageRange: formatRanges(after) || undefined,
        }),
    truncated: !!remaining.length,
    ...(!before.length
      ? { error: 'Range out of bounds (1-' + units.length + ').' }
      : !last
        ? { error: 'Content exceeds available budget. Use smaller lineRange requests or a new conversation.' }
        : {}),
  };
}
