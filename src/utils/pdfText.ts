// SPDX-License-Identifier: AGPL-3.0-only
import { rangeNumbers, splitRanges, type Interval } from './readRanges';

const fullText = () => (Zotero as any).FullText ?? (Zotero as any).Fulltext;
export async function pdfIndexStatus(id: number) {
  const pages = await fullText()?.getPages?.(id);
  const indexedPages = pages?.indexedPages,
    totalPages = pages?.total;
  const indexStatus = !pages
    ? 'unindexed'
    : !(totalPages > 0 && indexedPages >= 0 && indexedPages != null)
      ? 'unknown'
      : indexedPages === totalPages
        ? 'complete'
        : indexedPages === 0
          ? 'unindexed'
          : 'partial';
  return { indexedPages, totalPages, indexStatus };
}

export type ReadProgress = (phase: 'index' | 'figures' | 'read', done: number, total: number, toolCallId?: string) => void;
const pending = new Map<number, { work: Promise<void>; waiters: Set<AbortSignal | undefined> }>();
let queue = Promise.resolve();

function rebuild(id: number, signal?: AbortSignal) {
  const existing = pending.get(id);
  if (existing) {
    existing.waiters.add(signal);
    return waitForIndex(existing.work, signal);
  }
  const waiters = new Set([signal]);
  const work = queue
    .then(async () => {
      // Avoid starting a native write for a request cancelled while queued.
      if ([...waiters].every((s) => s?.aborted)) return;
      await fullText().indexItems([id], { complete: true });
    })
    .finally(() => pending.delete(id));
  pending.set(id, { work, waiters });
  queue = work.catch(() => {});
  return waitForIndex(work, signal);
}

// Native indexing is not cancellable. Release an individual waiter without
// interrupting other turns waiting for the same attachment.
async function waitForIndex(work: Promise<void>, signal?: AbortSignal) {
  if (!signal) return work;
  signal.throwIfAborted();
  let cancel!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener('abort', cancel);
  }
}

function splitPages(text: string, count?: number) {
  const parts = text.split('\f');
  if (count && parts.length === count + 1 && !parts.at(-1)?.trim()) parts.pop();
  return !count || parts.length === count ? parts : undefined;
}

async function cachedPages(item: Zotero.Item) {
  const status = await pdfIndexStatus(item.id).catch(() => undefined);
  const file = fullText()?.getItemCacheFile?.(item);
  const text = file?.exists?.() ? await Zotero.File.getContentsAsync(file) : '';
  const pages = typeof text === 'string' && text && status?.indexedPages ? splitPages(text, status.indexedPages) : undefined;
  return { status, pages };
}

// Candidate lookup only. Opening a figure must never trigger indexing.
export async function indexedPDFPages(item: Zotero.Item) {
  const { status, pages } = await cachedPages(item);
  return status?.indexStatus === 'complete' ? pages : undefined;
}

// Returns whatever pages Zotero has already cached on disk (including partial
// indexes such as the default first 100 pages of large books) without indexing.
// Preserves raw form-feed parts because Zotero's pdf-worker calls `.trim()`,
// which strips leading/trailing `\f` separators when cover/blank pages have no text.
export async function cachedIndexedPDFParts(item: Zotero.Item): Promise<{ parts: string[]; indexedPages: number } | undefined> {
  const status = await pdfIndexStatus(item.id).catch(() => undefined);
  const indexedPages = status?.indexedPages;
  if (!(indexedPages && indexedPages > 0)) return undefined;
  const file = fullText()?.getItemCacheFile?.(item);
  const text = file?.exists?.() ? await Zotero.File.getContentsAsync(file) : '';
  if (typeof text !== 'string' || !text) return undefined;
  const parts = text.split('\f');
  if (parts.length === indexedPages + 1 && !parts.at(-1)?.trim()) parts.pop();
  if (!parts.length || parts.length > indexedPages) return undefined;
  return { parts, indexedPages };
}

export interface ExtractedPDF {
  pages: string[];
  failedPages: number[];
  totalPages: number;
}
export type PageReader = (id: number, ranges: Interval[] | undefined, signal?: AbortSignal) => Promise<ExtractedPDF>;

export async function extractPDF(
  item: Zotero.Item,
  options: { ranges?: Interval[]; reindex?: boolean; signal?: AbortSignal; readPages?: PageReader; progress?: ReadProgress } = {}
): Promise<ExtractedPDF> {
  const { ranges, signal, readPages, progress } = options;
  signal?.throwIfAborted();
  const cache = () => cachedPages(item).catch(() => ({ status: undefined, pages: undefined }));
  let { status, pages } = await cache();
  const total = status?.totalPages;
  const complete = () => status?.indexStatus === 'complete' && !!pages;
  if (complete()) return { pages: pages!, failedPages: [], totalPages: total };
  if (ranges && !(total > 0) && readPages && ranges.reduce((n, [a, b]) => n + b - a + 1, 0) < 10) {
    try {
      return await readPages(item.id, ranges, signal);
    } catch {
      signal?.throwIfAborted();
    }
  }
  if (ranges && total > 0) {
    const requested = splitRanges(ranges, total).before;
    const missing = splitRanges(requested, status?.indexedPages || 0).after;
    const count = missing.reduce((n, [a, b]) => n + b - a + 1, 0);
    if (!count && pages) {
      const requestedPages = new Array<string>(total);
      for (const n of rangeNumbers(requested)) requestedPages[n - 1] = pages[n - 1];
      return { pages: requestedPages, failedPages: [], totalPages: total };
    }
    if (readPages && count < 10 && count < total * 0.2) {
      try {
        const direct = await readPages(item.id, pages ? missing : requested, signal);
        if (pages) for (const n of rangeNumbers(requested)) if (n <= pages.length) direct.pages[n - 1] = pages[n - 1];
        return direct;
      } catch {
        signal?.throwIfAborted();
      }
    }
  }
  const ft = fullText();
  if (options.reindex && status?.indexStatus !== 'complete' && ft?.indexItems && Zotero.Prefs?.get?.('fulltext.pdfMaxPages') !== 0) {
    signal?.throwIfAborted();
    progress?.('index', status?.indexedPages || 0, total || 0);
    try {
      await rebuild(item.id, signal);
      signal?.throwIfAborted();
      ({ status, pages } = await cache());
      if (complete()) return { pages: pages!, failedPages: [], totalPages: status!.totalPages };
    } catch (error) {
      signal?.throwIfAborted();
      ztoolkit.log('Full-text reindex failed', error);
    }
  }
  signal?.throwIfAborted();
  progress?.('read', 0, total || 0);
  try {
    const result = await Zotero.PDFWorker.getFullText(item.id);
    signal?.throwIfAborted();
    const count = result?.totalPages || status?.totalPages;
    const extracted = result?.text && splitPages(result.text, count);
    if (extracted && (!result.extractedPages || result.extractedPages === extracted.length))
      return { pages: extracted, totalPages: extracted.length, failedPages: [] };
  } catch (error) {
    signal?.throwIfAborted();
    ztoolkit.log('PDF extraction failed', error);
  }
  if (readPages) return readPages(item.id, ranges, signal);
  throw new Error('Could not verify the complete PDF text or page boundaries.');
}
