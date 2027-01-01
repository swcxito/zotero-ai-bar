// SPDX-License-Identifier: AGPL-3.0-only
export type Interval = [number, number];

export function parseRanges(raw: string): Interval[] {
  const sorted = raw
    .split(',')
    .map((part): Interval => {
      const match = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(part);
      if (!match) throw new Error('Expected one-based ranges such as 5-10,15,20-25.');
      const start = Number(match[1]),
        end = Number(match[2] ?? match[1]);
      if (!Number.isSafeInteger(end) || start < 1 || start > end) throw new Error('Expected positive, ascending range endpoints.');
      return [start, end];
    })
    .sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [];
  for (const [start, end] of sorted) {
    const last = merged.at(-1);
    if (last && start <= last[1] + 1) last[1] = Math.max(end, last[1]);
    else merged.push([start, end]);
  }
  return merged;
}

export function formatRanges(ranges: Interval[]) {
  return ranges.map(([a, b]) => (a === b ? String(a) : a + '-' + b)).join(',');
}

export function splitRanges(ranges: Interval[], last: number) {
  const before: Interval[] = [],
    after: Interval[] = [];
  for (const [a, b] of ranges) {
    if (a <= last) before.push([a, Math.min(b, last)]);
    if (b > last) after.push([Math.max(a, last + 1), b]);
  }
  return { before, after };
}

export function* rangeNumbers(ranges: Interval[]) {
  for (const [a, b] of ranges) for (let n = a; n <= b; n++) yield n;
}
