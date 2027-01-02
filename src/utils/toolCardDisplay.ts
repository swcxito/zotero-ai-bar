// SPDX-License-Identifier: AGPL-3.0-only

export const TOOL_TEXT_INITIAL_CHARS = 8_000;
export const TOOL_TEXT_STEP_CHARS = 24_000;

export interface SlicedToolText {
  visible: string;
  truncated: boolean;
  shown: number;
  total: number;
}

/**
 * Slice large tool outputs to a bounded initial viewport chunk, snapping to a
 * nearby newline boundary so expanding full-text or figure-index cards never
 * forces synchronous layout of hundreds of thousands of wrapped characters.
 */
export function sliceToolText(text: string, limit: number): SlicedToolText {
  const total = text.length;
  if (total <= limit) return { visible: text, truncated: false, shown: total, total };
  const safeLimit = Math.max(1, limit);
  const searchFloor = Math.max(0, safeLimit - 240);
  const newline = text.lastIndexOf('\n', safeLimit);
  const cut = newline >= searchFloor && newline > 0 ? newline : safeLimit;
  return { visible: text.slice(0, cut), truncated: true, shown: cut, total };
}

/**
 * Format a `read({ figures: true })` figure index into compact single-line
 * entries for UI inspection instead of verbose multi-line indented JSON.
 */
export function formatFigureIndexForUI(figures: readonly unknown[]): string {
  return figures
    .map((entry: any) => {
      if (!entry || typeof entry !== 'object') return String(entry);
      const num = entry.figureNumber != null ? `Fig. ${entry.figureNumber}` : 'Figure';
      const pages =
        Array.isArray(entry.pageNumbers) && entry.pageNumbers.length
          ? `p. ${entry.pageNumbers.join(', ')}`
          : entry.pageNumber != null
            ? `p. ${entry.pageNumber}`
            : '';
      const caption = typeof entry.caption === 'string' ? entry.caption.replace(/\s+/g, ' ').trim() : '';
      return [num, pages ? `(${pages})` : '', caption ? `— ${caption}` : ''].filter(Boolean).join(' ');
    })
    .join('\n');
}
