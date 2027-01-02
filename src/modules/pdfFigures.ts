// SPDX-License-Identifier: AGPL-3.0-only
import {
  agentFigureSize,
  figureLabel,
  figurePageOrder,
  figureSafeBounds,
  findPdfFigures,
  numberedFigures,
  type Box,
  type FigureRegion,
} from '../utils/pdfFigures';
import type { FigureProgress, PdfFigure } from '../ui/chat/contract';
import { rangeNumbers, splitRanges, parseRanges } from '../utils/readRanges';
import { cachedIndexedPDFParts, type PageReader, type ReadProgress } from '../utils/pdfText';
import { getOrOpenPDFReaderForItem, waitForPdfJsDocument } from './capture';

type Reader = _ZoteroTypes.ReaderInstance<'pdf'>;

const SCAN_CONCURRENCY = 6;
const TEXT_CONCURRENCY = 12;
const FULLTEXT_WORKER_THRESHOLD = 80;
const PICKER_PREFETCH = 3;
const MAX_SINGLE_PASS_PROBE_PX = 1600;

// Awaiting a reader promise reinstates Xrays on the resolved PDF.js object.
function unwrap(value: any) {
  return value.wrappedJSObject ?? value;
}

function get2dContext(canvas: HTMLCanvasElement, win: any) {
  // Using software-backed canvases (`willReadFrequently: true`) avoids Windows
  // Direct2D swapchain churn and GPU->CPU readback stalls on detached canvases.
  const ctx = canvas.getContext('2d', Components.utils.cloneInto({ willReadFrequently: true }, win)) as any;
  // Zotero's PDF.js applies the active reader theme even on detached canvases.
  // Keep figure colors consistent with the source paper in dark mode.
  ctx.skipBlender = true;
  return ctx;
}

function findInkBounds(
  rawData: Uint8ClampedArray,
  cw: number,
  ch: number,
  region: FigureRegion,
  probe: Box,
  scale: number
): { pxL: number; pxT: number; pxR: number; pxB: number } | null {
  // Copy the canvas buffer into the plugin compartment once (~1ms) to avoid
  // millions of SpiderMonkey Cross-Compartment Wrapper (CCW) reads (~500ms).
  const data = new Uint8ClampedArray(rawData);
  const u32 = new Uint32Array(data.buffer);
  const corners = [0, (cw - 1) * 4, (ch - 1) * cw * 4, ((ch - 1) * cw + (cw - 1)) * 4];
  let bgR = 255,
    bgG = 255,
    bgB = 255;
  let lightCorners = 0;
  for (const off of corners) {
    if (data[off] >= 240 && data[off + 1] >= 240 && data[off + 2] >= 240) lightCorners++;
  }
  const whiteBg = lightCorners >= 2;
  if (!whiteBg) {
    bgR = Math.round(corners.reduce((s, off) => s + data[off], 0) / 4);
    bgG = Math.round(corners.reduce((s, off) => s + data[off + 1], 0) / 4);
    bgB = Math.round(corners.reduce((s, off) => s + data[off + 2], 0) / 4);
  }

  const rowHasInk = new Uint8Array(ch);
  const colHasInk = new Uint8Array(cw);
  let inkCount = 0;
  if (whiteBg) {
    for (let y = 0; y < ch; y++) {
      const rowBase = y * cw;
      let hasRow = 0;
      for (let x = 0; x < cw; x++) {
        // 0xffffffff is opaque white regardless of host endianness.
        if (u32[rowBase + x] === 0xffffffff) continue;
        const off = (rowBase + x) << 2;
        if (765 - data[off] - data[off + 1] - data[off + 2] > 28) {
          hasRow = 1;
          colHasInk[x] = 1;
          inkCount++;
        }
      }
      if (hasRow) rowHasInk[y] = 1;
    }
  } else {
    for (let y = 0; y < ch; y++) {
      let rowOffset = y * cw * 4;
      let hasRow = 0;
      for (let x = 0; x < cw; x++, rowOffset += 4) {
        if (Math.abs(data[rowOffset] - bgR) + Math.abs(data[rowOffset + 1] - bgG) + Math.abs(data[rowOffset + 2] - bgB) > 28) {
          hasRow = 1;
          colHasInk[x] = 1;
          inkCount++;
        }
      }
      if (hasRow) rowHasInk[y] = 1;
    }
  }
  if (inkCount < 12) return null;

  const origL = Math.max(0, Math.floor((region.left - probe.left) * scale));
  const origT = Math.max(0, Math.floor((region.top - probe.top) * scale));
  const origR = Math.min(cw - 1, Math.ceil((region.right - probe.left) * scale));
  const origB = Math.min(ch - 1, Math.ceil((region.bottom - probe.top) * scale));

  // Scan outward across small gaps (<= 6pt) to rescue clipped stroke overhangs
  // without crossing whitespace into unrelated page markings.
  const maxBridgePx = Math.max(2, Math.ceil(6 * scale));
  const scanOut = (hasInk: Uint8Array, start: number, dir: -1 | 1, limit: number) => {
    let best = start;
    let gap = 0;
    for (let i = start + dir; dir < 0 ? i >= limit : i <= limit; i += dir) {
      if (hasInk[i]) {
        best = i;
        gap = 0;
      } else if (++gap > maxBridgePx) {
        break;
      }
    }
    return best;
  };
  const trimIn = (hasInk: Uint8Array, start: number, dir: -1 | 1, limit: number) => {
    for (let i = start; dir > 0 ? i <= limit : i >= limit; i += dir) {
      if (hasInk[i]) return i;
    }
    return start;
  };

  let pxL = scanOut(colHasInk, origL, -1, 0);
  if (pxL === origL && !colHasInk[origL]) pxL = trimIn(colHasInk, origL, 1, origR);
  let pxR = scanOut(colHasInk, origR, 1, cw - 1);
  if (pxR === origR && !colHasInk[origR]) pxR = trimIn(colHasInk, origR, -1, origL);
  let pxT = scanOut(rowHasInk, origT, -1, 0);
  if (pxT === origT && !rowHasInk[origT]) pxT = trimIn(rowHasInk, origT, 1, origB);
  let pxB = scanOut(rowHasInk, origB, 1, ch - 1);
  if (pxB === origB && !rowHasInk[origB]) pxB = trimIn(rowHasInk, origB, -1, origT);

  if (pxR <= pxL + 2 || pxB <= pxT + 2) return null;
  return { pxL, pxT, pxR, pxB };
}

// Single-pass render + boundary verification + crop for agent vector/composite
// figures: renders the barrier-clamped probe region ONCE at target resolution,
// refines bounds from the rendered pixels, and crops via drawImage without a
// second PDF.js page.render() pass.
async function renderRefinedAgentRegion(
  win: any,
  page: any,
  region: FigureRegion
): Promise<{ dataUrl: string; size: { width: number; height: number } } | null> {
  const vp1 = page.getViewport(Components.utils.cloneInto({ scale: 1 }, win));
  const pageBox: Box = { left: 0, top: 0, right: vp1.width, bottom: vp1.height };
  const safe = figureSafeBounds(region) ?? pageBox;
  const clampSafe = (b: Box): Box => ({
    left: Math.max(pageBox.left, safe.left, b.left),
    top: Math.max(pageBox.top, safe.top, b.top),
    right: Math.min(pageBox.right, safe.right, b.right),
    bottom: Math.min(pageBox.bottom, safe.bottom, b.bottom),
  });

  const probeMargin = 16;
  const probe = clampSafe({
    left: region.left - probeMargin,
    top: region.top - probeMargin,
    right: region.right + probeMargin,
    bottom: region.bottom + probeMargin,
  });
  const pw = probe.right - probe.left;
  const ph = probe.bottom - probe.top;
  if (!(pw >= 8 && ph >= 8)) return null;

  const baseSize = agentFigureSize(region);
  const desiredScale = baseSize.width / Math.max(1, region.right - region.left);
  const probeScale = Math.min(desiredScale, MAX_SINGLE_PASS_PROBE_PX / Math.max(pw, ph));
  const cw = Math.max(1, Math.ceil(pw * probeScale));
  const ch = Math.max(1, Math.ceil(ph * probeScale));
  const probeCanvas = win.document.createElement('canvas') as HTMLCanvasElement;
  probeCanvas.width = cw;
  probeCanvas.height = ch;
  try {
    const ctx = get2dContext(probeCanvas, win);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    const viewport = page.getViewport(
      Components.utils.cloneInto({ scale: probeScale, offsetX: -probe.left * probeScale, offsetY: -probe.top * probeScale }, win)
    );
    const options = new win.Object();
    options.canvasContext = ctx;
    options.viewport = viewport;
    options.annotationMode = 0;
    await page.render(options).promise;

    const data = ctx.getImageData(0, 0, cw, ch).data as Uint8ClampedArray;
    const ink = findInkBounds(data, cw, ch, region, probe, probeScale);
    const pad = 3.5;
    let target: FigureRegion = region;
    if (ink) {
      const refined = clampSafe({
        left: probe.left + ink.pxL / probeScale - pad,
        top: probe.top + ink.pxT / probeScale - pad,
        right: probe.left + (ink.pxR + 1) / probeScale + pad,
        bottom: probe.top + (ink.pxB + 1) / probeScale + pad,
      });
      if (refined.right - refined.left >= 16 && refined.bottom - refined.top >= 12) {
        target = { ...region, ...refined };
      }
    }

    const size = agentFigureSize(target);
    const targetScale = size.width / Math.max(1, target.right - target.left);
    if (probeScale < targetScale * 0.85) {
      // Rare tiny figure where probe resolution was capped below final 1248px target:
      // re-render the refined box once at exact target scale.
      return await renderExactRegion(win, page, target, false, true);
    }

    const sx = Math.max(0, (target.left - probe.left) * probeScale);
    const sy = Math.max(0, (target.top - probe.top) * probeScale);
    const sw = Math.max(1, Math.min(cw - sx, (target.right - target.left) * probeScale));
    const sh = Math.max(1, Math.min(ch - sy, (target.bottom - target.top) * probeScale));
    const outCanvas = win.document.createElement('canvas') as HTMLCanvasElement;
    outCanvas.width = size.width;
    outCanvas.height = size.height;
    try {
      const outCtx = get2dContext(outCanvas, win);
      outCtx.fillStyle = '#ffffff';
      outCtx.fillRect(0, 0, size.width, size.height);
      outCtx.drawImage(probeCanvas, sx, sy, sw, sh, 0, 0, size.width, size.height);
      return { dataUrl: outCanvas.toDataURL('image/png', 0.85), size };
    } finally {
      outCanvas.width = outCanvas.height = 0;
    }
  } catch {
    return null;
  } finally {
    probeCanvas.width = probeCanvas.height = 0;
  }
}

// Keep the option objects in the reader compartment: PDF.js cannot destructure
// plugin objects through Firefox Xrays. Render only the crop, even on large pages.
async function renderExactRegion(win: any, page: any, target: FigureRegion, thumbnail: boolean, agent = false) {
  const padding = agent ? 0 : 2;
  const width = target.right - target.left + 2 * padding;
  const height = target.bottom - target.top + 2 * padding;
  const size = agentFigureSize(target);
  const scale = agent ? size.width / width : Math.min(thumbnail ? 1 : 4, (thumbnail ? 360 : 2048) / Math.max(width, height));
  const canvas = win.document.createElement('canvas') as HTMLCanvasElement;
  canvas.width = agent ? size.width : Math.ceil(width * scale);
  canvas.height = agent ? size.height : Math.ceil(height * scale);
  try {
    const viewport = page.getViewport(
      Components.utils.cloneInto(
        {
          scale,
          offsetX: (padding - target.left) * scale,
          offsetY: (padding - target.top) * scale,
        },
        win
      )
    );
    const options = new win.Object();
    options.canvasContext = get2dContext(canvas, win);
    options.viewport = viewport;
    if (agent) options.transform = Components.utils.cloneInto([1, 0, 0, size.height / (height * scale), 0, 0], win);
    options.annotationMode = 0;
    await page.render(options).promise;
    return { dataUrl: canvas.toDataURL(thumbnail ? 'image/jpeg' : 'image/png', 0.85), size };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function renderRegion(win: any, pageNumber: number, region: FigureRegion, thumbnail: boolean, agent = false) {
  const page = unwrap(await win.PDFViewerApplication.pdfDocument.getPage(pageNumber));
  if (agent && !region.pixels) {
    const singlePass = await renderRefinedAgentRegion(win, page, region);
    if (singlePass) return singlePass;
  }
  return renderExactRegion(win, page, region, thumbnail, agent);
}

// Render all thumbnails on a multi-figure page in one page.render() pass and
// crop each region via drawImage, avoiding K redundant PDF operator replays.
async function renderPageThumbnails(win: any, pageNumber: number, regions: FigureRegion[]): Promise<(string | null)[]> {
  if (regions.length <= 1) {
    const out: (string | null)[] = [];
    for (const region of regions) {
      try {
        out.push((await renderRegion(win, pageNumber, region, true)).dataUrl);
      } catch (error) {
        ztoolkit.log('[PDF figures] Could not render thumbnail', pageNumber, error);
        out.push(null);
      }
    }
    return out;
  }

  const page = unwrap(await win.PDFViewerApplication.pdfDocument.getPage(pageNumber));
  const vp1 = page.getViewport(Components.utils.cloneInto({ scale: 1 }, win));
  const pad = 2;
  let uL = Infinity,
    uT = Infinity,
    uR = -Infinity,
    uB = -Infinity;
  let maxScale = 0;
  for (const r of regions) {
    const rw = r.right - r.left + 2 * pad;
    const rh = r.bottom - r.top + 2 * pad;
    const s = Math.min(1, 360 / Math.max(rw, rh));
    if (s > maxScale) maxScale = s;
    uL = Math.min(uL, r.left - pad);
    uT = Math.min(uT, r.top - pad);
    uR = Math.max(uR, r.right + pad);
    uB = Math.max(uB, r.bottom + pad);
  }
  uL = Math.max(0, uL);
  uT = Math.max(0, uT);
  uR = Math.min(vp1.width, uR);
  uB = Math.min(vp1.height, uB);
  const uw = uR - uL;
  const uh = uB - uT;
  if (!(uw >= 4 && uh >= 4) || uw * maxScale > 1400 || uh * maxScale > 1800) {
    // Fallback for oversized poster pages so memory stays bounded.
    const out: (string | null)[] = [];
    for (const region of regions) {
      try {
        out.push((await renderExactRegion(win, page, region, true)).dataUrl);
      } catch (error) {
        ztoolkit.log('[PDF figures] Could not render thumbnail', pageNumber, error);
        out.push(null);
      }
    }
    return out;
  }

  const sheet = win.document.createElement('canvas') as HTMLCanvasElement;
  sheet.width = Math.max(1, Math.ceil(uw * maxScale));
  sheet.height = Math.max(1, Math.ceil(uh * maxScale));
  try {
    const sheetCtx = get2dContext(sheet, win);
    sheetCtx.fillStyle = '#ffffff';
    sheetCtx.fillRect(0, 0, sheet.width, sheet.height);
    const viewport = page.getViewport(Components.utils.cloneInto({ scale: maxScale, offsetX: -uL * maxScale, offsetY: -uT * maxScale }, win));
    const options = new win.Object();
    options.canvasContext = sheetCtx;
    options.viewport = viewport;
    options.annotationMode = 0;
    await page.render(options).promise;

    const out: (string | null)[] = [];
    const cropCanvas = win.document.createElement('canvas') as HTMLCanvasElement;
    try {
      for (const r of regions) {
        const rw = r.right - r.left + 2 * pad;
        const rh = r.bottom - r.top + 2 * pad;
        const s = Math.min(1, 360 / Math.max(rw, rh));
        const outW = Math.max(1, Math.ceil(rw * s));
        const outH = Math.max(1, Math.ceil(rh * s));
        cropCanvas.width = outW;
        cropCanvas.height = outH;
        const cropCtx = get2dContext(cropCanvas, win);
        cropCtx.fillStyle = '#ffffff';
        cropCtx.fillRect(0, 0, outW, outH);
        const sx = Math.max(0, (r.left - pad - uL) * maxScale);
        const sy = Math.max(0, (r.top - pad - uT) * maxScale);
        const sw = Math.max(1, Math.min(sheet.width - sx, rw * maxScale));
        const sh = Math.max(1, Math.min(sheet.height - sy, rh * maxScale));
        cropCtx.drawImage(sheet, sx, sy, sw, sh, 0, 0, outW, outH);
        out.push(cropCanvas.toDataURL('image/jpeg', 0.85));
      }
    } finally {
      cropCanvas.width = cropCanvas.height = 0;
    }
    return out;
  } catch {
    const out: (string | null)[] = [];
    for (const region of regions) {
      try {
        out.push((await renderExactRegion(win, page, region, true)).dataUrl);
      } catch (error) {
        ztoolkit.log('[PDF figures] Could not render thumbnail', pageNumber, error);
        out.push(null);
      }
    }
    return out;
  } finally {
    sheet.width = sheet.height = 0;
  }
}

/** The picker owns its page cache, which is discarded when its reader changes. */
export async function scanPdfFigures(
  reader: Reader,
  publish: (progress: FigureProgress) => void,
  cancelled: () => boolean,
  cache = new Map<number, PdfFigure[]>()
) {
  const frame = (reader as any)._iframeWindow;
  const app = await waitForPdfJsDocument(reader, frame, frame?.[0], 10000);
  if (cancelled()) return;
  if (!app) throw new Error('PDF document unavailable');
  const win = app.wrappedJSObject ?? app;
  const doc = win.PDFViewerApplication.pdfDocument;
  const total = doc.numPages;
  const current = win.PDFViewerApplication.pdfViewer?.currentPageNumber;
  const origin = Number.isInteger(current) && current >= 1 && current <= total ? current : 1;
  // A completed scan only needs to be positioned at the new reading page.
  if (cache.size === total) {
    const figures = [...cache.keys()].sort((a, b) => a - b).flatMap((page) => cache.get(page)!);
    publish({ origin, moreBelow: false, scanned: total, total, failed: 0, figures });
    return;
  }
  const order = [...figurePageOrder(origin, total)];
  let prefetchCursor = 0;
  const pumpPrefetch = (currentIdx: number) => {
    while (prefetchCursor < order.length && prefetchCursor <= currentIdx + PICKER_PREFETCH) {
      const nextPage = order[prefetchCursor++];
      if (!cache.has(nextPage)) void scanPage(win, nextPage).catch(() => undefined);
    }
  };

  let failed = 0;
  let scanned = 0;
  let moreBelow = true;
  for (let idx = 0; idx < order.length; idx++) {
    if (cancelled()) return;
    const pageNumber = order[idx];
    pumpPrefetch(idx);
    scanned++;
    if (pageNumber === total) moreBelow = false;
    const cached = cache.get(pageNumber);
    if (cached) {
      publish({ origin, moreBelow, scanned, total, failed, figures: cached });
      continue;
    }
    const figures: PdfFigure[] = [];
    let incomplete: boolean;
    try {
      const scan = await scanPage(win, pageNumber);
      if (cancelled()) return;
      incomplete = scan.incomplete;
      const regions = scan.regions;
      const thumbnails = await renderPageThumbnails(win, pageNumber, regions);
      if (cancelled()) return;
      for (let i = 0; i < regions.length; i++) {
        const thumbnail = thumbnails[i];
        if (!thumbnail) {
          incomplete = true;
          continue;
        }
        const region = regions[i];
        figures.push({
          page: pageNumber,
          filtered: region.filtered,
          caption: region.caption,
          thumbnail,
          render: async () => (await renderRegion(win, pageNumber, region, false)).dataUrl,
        });
      }
    } catch (error) {
      if (cancelled()) return;
      incomplete = true;
      ztoolkit.log('[PDF figures] Page failed', pageNumber, error);
    }
    if (cancelled()) return;
    if (incomplete) failed++;
    else cache.set(pageNumber, figures);
    publish({ origin, moreBelow, scanned, total, failed, figures });
    // Let input/cancellation events run even when PDF.js has cached the page.
    if (scanned % 4 === 0) await Zotero.Promise.delay(0);
  }
}

// Only retain geometry for the lifetime of the PDF.js document. In-flight
// scans are shared with the picker, without generating thumbnails for tools.
type PageScan = { regions: FigureRegion[]; incomplete: boolean };
const scans = new WeakMap<object, Map<number, Promise<PageScan>>>();
function scanPage(win: any, pageNumber: number) {
  const doc = win.PDFViewerApplication.pdfDocument;
  let cache = scans.get(doc);
  if (!cache) {
    cache = new Map();
    scans.set(doc, cache);
  }
  const existing = cache.get(pageNumber);
  if (existing) return existing;
  const work = (async () => {
    const page = unwrap(await doc.getPage(pageNumber));
    const viewport = page.getViewport(Components.utils.cloneInto({ scale: 1 }, win));
    let incomplete = false;
    const [content, operators] = await Promise.all([
      page.getTextContent().catch(() => {
        incomplete = true;
        return { items: [] };
      }),
      page.getOperatorList(),
    ]);
    const unwrappedContent = unwrap(content);
    const regions = findPdfFigures({
      pageNumber,
      totalPages: doc.numPages,
      width: viewport.width,
      height: viewport.height,
      transform: viewport.transform,
      text: unwrappedContent.items,
      styles: unwrappedContent.styles,
      operators: unwrap(operators),
    });
    return { regions, incomplete };
  })();
  cache.set(pageNumber, work);
  work.then(
    (r) => {
      if (r.incomplete) cache.delete(pageNumber);
    },
    () => cache.delete(pageNumber)
  );
  return work;
}

async function openDocument(id: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const reader = await getOrOpenPDFReaderForItem(id);
  if (!reader) throw new Error('No readable PDF for attachment ' + id);
  const frame = (reader as any)._iframeWindow;
  const app = await waitForPdfJsDocument(reader, frame, frame?.[0], 10000);
  signal?.throwIfAborted();
  if (!app) throw new Error('PDF document unavailable');
  return unwrap(app);
}

export const readPDFPages: PageReader = async (id, ranges, signal) => {
  const win = await openDocument(id, signal);
  const doc = win.PDFViewerApplication.pdfDocument;
  const totalPages = doc.numPages;
  const pages = new Array<string>(totalPages),
    failedPages: number[] = [];
  for (const n of rangeNumbers(ranges ? splitRanges(ranges, totalPages).before : [[1, totalPages]])) {
    signal?.throwIfAborted();
    try {
      const content = unwrap(await unwrap(await doc.getPage(n)).getTextContent());
      let text = '';
      for (const item of content.items) text += (item.str ?? '') + (item.hasEOL ? '\n' : '');
      pages[n - 1] = text;
    } catch {
      failedPages.push(n);
      pages[n - 1] = '';
    }
  }
  return { pages, totalPages, failedPages };
};

// Loose token check used ONLY as a fast candidate-page prefilter (every match is
// still verified by full `scanPage` + `numberedFigures`). Handles pdftotext
// column merges or broken lines where strict line-start matching misses.
function pageMentionsFigure(pageText: string, parentNumber: string): boolean {
  const escaped = parentNumber.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/-/g, '[-–.]');
  const re = new RegExp(`(?:^|[\\s(（])(?:(?:supplementary|extended\\s+data)\\s+)?(?:fig(?:ure)?\\.?|[图圖])\\s*${escaped}(?![\\d.])`, 'i');
  if (re.test(pageText)) return true;
  // Also catch split "Figure\n2.11" across line breaks in native text extraction.
  const bareNum = new RegExp(`(?:^|[\\s(（])${escaped}(?![\\d.])`, 'i');
  return /(?:fig(?:ure)?\.?|[图圖])/i.test(pageText) && bareNum.test(pageText);
}

async function runPooled<T>(items: T[], concurrency: number, signal: AbortSignal | undefined, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      signal?.throwIfAborted();
      const item = items[cursor++];
      await worker(item);
    }
  });
  await Promise.all(workers);
}

async function scanPagesPooled(
  win: any,
  targetSet: Set<number>,
  total: number,
  signal?: AbortSignal,
  progress?: ReadProgress,
  expandNeighbors = true
): Promise<{ pages: Map<number, FigureRegion[]>; failedPages: number[] }> {
  const scan = new Set(targetSet);
  if (expandNeighbors) {
    for (const n of targetSet) {
      if (n > 1) scan.add(n - 1);
      if (n < total) scan.add(n + 1);
    }
  }
  const ordered = [...scan].sort((a, b) => a - b);
  const pages = new Map<number, FigureRegion[]>();
  const failedPages: number[] = [];
  const doc = win.PDFViewerApplication.pdfDocument;
  const cached = scans.get(doc)?.size === total;
  let completed = 0;
  await runPooled(ordered, SCAN_CONCURRENCY, signal, async (n) => {
    try {
      const { regions, incomplete } = await scanPage(win, n);
      if (incomplete) failedPages.push(n);
      pages.set(n, regions);
    } catch {
      failedPages.push(n);
    }
    completed++;
    if (!cached && completed % 4 === 0) progress?.('figures', completed, ordered.length);
  });
  failedPages.sort((a, b) => a - b);
  return { pages, failedPages };
}

// Per-document text cache shared across repeated get_figure calls so large
// partially-indexed books never re-extract text on subsequent figure lookups.
type DocTextCache = {
  pages: Map<number, string>;
  loadedDiskIndex: boolean;
  leadEmptyPages?: number;
  fullTextWork?: Promise<boolean>;
};
const docTextCaches = new WeakMap<object, DocTextCache>();

function getDocTextCache(doc: object): DocTextCache {
  let cache = docTextCaches.get(doc);
  if (!cache) {
    cache = { pages: new Map(), loadedDiskIndex: false };
    docTextCaches.set(doc, cache);
  }
  return cache;
}

// Zotero's pdf-worker joins pages with `\f` and calls `.trim()`, stripping `\f`
// for any leading or trailing image-only/blank pages (e.g. textbook covers).
// Count leading text-free pages once via lightweight getTextContent() so all
// subsequent parts align to exact 1-based PDF page numbers.
async function alignTrimmedParts(win: any, cache: DocTextCache, parts: string[], expectedCount: number): Promise<boolean> {
  if (!parts.length || parts.length > expectedCount) return false;
  if (parts.length === expectedCount) {
    for (let i = 0; i < expectedCount; i++) {
      if (!cache.pages.has(i + 1)) cache.pages.set(i + 1, parts[i]);
    }
    return true;
  }
  const missing = expectedCount - parts.length;
  if (cache.leadEmptyPages === undefined) {
    const doc = win.PDFViewerApplication.pdfDocument;
    const maxLeadProbe = Math.min(expectedCount, missing + 1, 16);
    let lead = 0;
    for (let p = 1; p <= maxLeadProbe; p++) {
      try {
        const page = unwrap(await doc.getPage(p));
        const content = unwrap(await page.getTextContent());
        const items = content.items;
        let hasText = false;
        for (let i = 0, len = items.length; i < len; i++) {
          if ((items[i].str ?? '').trim().length > 0) {
            hasText = true;
            break;
          }
        }
        if (hasText) break;
        lead++;
      } catch {
        return false;
      }
    }
    cache.leadEmptyPages = lead;
  }
  const lead = cache.leadEmptyPages;
  if (lead > missing) return false;
  for (let p = 1; p <= lead; p++) {
    if (!cache.pages.has(p)) cache.pages.set(p, '');
  }
  for (let i = 0; i < parts.length; i++) {
    const p = lead + i + 1;
    if (!cache.pages.has(p)) cache.pages.set(p, parts[i]);
  }
  for (let p = lead + parts.length + 1; p <= expectedCount; p++) {
    if (!cache.pages.has(p)) cache.pages.set(p, '');
  }
  return true;
}

async function raceAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  signal.throwIfAborted();
  let cleanup!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => reject(signal.reason);
    cleanup = () => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    cleanup();
  }
}

async function loadFullTextWorker(id: number, win: any, doc: object, total: number, signal?: AbortSignal): Promise<boolean> {
  const cache = getDocTextCache(doc);
  if (cache.pages.size >= total) return true;
  if (!cache.fullTextWork) {
    cache.fullTextWork = (async () => {
      try {
        const result = await (Zotero.PDFWorker as any)?.getFullText?.(id, null, true);
        const text = result?.text;
        if (typeof text !== 'string' || !text) return false;
        const parts = text.split('\f');
        if (parts.length === total + 1 && !parts.at(-1)?.trim()) parts.pop();
        return await alignTrimmedParts(win, cache, parts, total);
      } catch {
        return false;
      } finally {
        cache.fullTextWork = undefined;
      }
    })();
  }
  return raceAbort(cache.fullTextWork, signal);
}

async function findCandidatePagesFromText(
  id: number,
  win: any,
  pageNumbers: number[],
  total: number,
  requested: string,
  signal?: AbortSignal
): Promise<number[]> {
  const doc = win.PDFViewerApplication.pdfDocument;
  const cache = getDocTextCache(doc);
  const missing = pageNumbers.filter((n) => !cache.pages.has(n));

  // For large unindexed page spans (e.g. pages 101-801 of a textbook), first
  // re-check disk cache in case read/grep completed full indexing since Phase 1,
  // then fall back to a single priority PDFWorker.getFullText pass (~2.5-3x
  // faster than hundreds of per-page IPC calls) and cache all pages.
  if (missing.length > FULLTEXT_WORKER_THRESHOLD) {
    const refreshed = await cachedIndexedPDFParts(Zotero.Items.get(id)).catch(() => undefined);
    if (refreshed && refreshed.indexedPages > cache.pages.size) {
      await alignTrimmedParts(win, cache, refreshed.parts, Math.min(total, refreshed.indexedPages));
    }
    if (pageNumbers.some((n) => !cache.pages.has(n))) {
      await loadFullTextWorker(id, win, doc, total, signal);
    }
  }

  const stillMissing = pageNumbers.filter((n) => !cache.pages.has(n));
  const failedText = new Set<number>();
  if (stillMissing.length) {
    await runPooled(stillMissing, TEXT_CONCURRENCY, signal, async (n) => {
      try {
        const page = unwrap(await doc.getPage(n));
        const content = unwrap(await page.getTextContent());
        const items = content.items;
        let text = '';
        for (let i = 0, len = items.length; i < len; i++) {
          const it = items[i];
          text += (it.str ?? '') + (it.hasEOL ? '\n' : ' ');
        }
        cache.pages.set(n, text);
      } catch {
        failedText.add(n);
      }
    });
  }

  const strict = pageNumbers.filter((n) => {
    const t = cache.pages.get(n);
    return t !== undefined && t.split('\n').some((line) => figureLabel(line, true)?.parent === requested);
  });
  if (strict.length) return [...new Set([...strict, ...failedText])].sort((a, b) => a - b);

  const loose = pageNumbers.filter((n) => {
    if (failedText.has(n)) return true;
    const t = cache.pages.get(n);
    return t !== undefined && pageMentionsFigure(t, requested);
  });
  return loose.sort((a, b) => a - b);
}

// Probe a set of candidate pages without blindly scanning neighbors; only pull
// page (n - 1) on demand when a matched figure starts at panel (b) on page n.
async function resolveRequestedFromCandidates(
  win: any,
  candidates: number[],
  allTargets: Set<number>,
  total: number,
  requested: string,
  signal?: AbortSignal,
  progress?: ReadProgress
) {
  const { pages, failedPages } = await scanPagesPooled(win, new Set(candidates), total, signal, progress, false);
  const needPrev = new Set<number>();
  for (const [pageNumber, regions] of pages) {
    if (pageNumber <= 1 || pages.has(pageNumber - 1) || !regions.length) continue;
    const first = regions[0];
    if (first.caption && figureLabel(first.caption, true)?.parent === requested && first.panels?.[0] === 'b') {
      needPrev.add(pageNumber - 1);
    }
  }
  if (needPrev.size) {
    const prev = await scanPagesPooled(win, needPrev, total, signal, progress, false);
    for (const [p, r] of prev.pages) pages.set(p, r);
    if (prev.failedPages.length) {
      failedPages.push(...prev.failedPages);
      failedPages.sort((a, b) => a - b);
    }
  }
  const entries = numberedFigures(pages).filter((x) => x.pageNumbers.some((n) => allTargets.has(n)));
  return { entries, failedPages };
}

async function scanNumbered(id: number, pageRange?: string, signal?: AbortSignal, progress?: ReadProgress, requested?: string) {
  const win = await openDocument(id, signal);
  const doc = win.PDFViewerApplication.pdfDocument;
  const total = doc.numPages;
  const ranges = pageRange ? splitRanges(parseRanges(pageRange), total).before : [[1, total] as [number, number]];
  const allTargets = new Set(rangeNumbers(ranges));
  const docScans = scans.get(doc);
  const fullyCached = docScans?.size === total;

  if (requested && !fullyCached) {
    const textCache = getDocTextCache(doc);
    if (!textCache.loadedDiskIndex) {
      textCache.loadedDiskIndex = true;
      // Load whatever pages Zotero has already cached on disk (even partial 100p
      // indexes on 800p textbooks) without triggering indexing.
      const indexed = await cachedIndexedPDFParts(Zotero.Items.get(id)).catch(() => undefined);
      if (indexed) {
        const expected = Math.min(total, indexed.indexedPages);
        await alignTrimmedParts(win, textCache, indexed.parts, expected);
      }
    }

    // Phase 1: probe pages already present in textCache (disk index + previous text passes).
    if (textCache.pages.size > 0) {
      const knownPages = [...allTargets].filter((n) => textCache.pages.has(n));
      const strictCandidates = knownPages.filter((n) =>
        textCache.pages
          .get(n)!
          .split('\n')
          .some((line) => figureLabel(line, true)?.parent === requested)
      );
      if (strictCandidates.length) {
        const { entries, failedPages } = await resolveRequestedFromCandidates(win, strictCandidates, allTargets, total, requested, signal, progress);
        if (entries.some((entry) => figureLabel(entry.caption, true)?.parent === requested)) {
          return { win, entries, failedPages, total };
        }
      }
      const strictSet = new Set(strictCandidates);
      const looseCandidates = knownPages.filter((n) => !strictSet.has(n) && pageMentionsFigure(textCache.pages.get(n)!, requested));
      if (looseCandidates.length) {
        const { entries, failedPages } = await resolveRequestedFromCandidates(win, looseCandidates, allTargets, total, requested, signal, progress);
        if (entries.some((entry) => figureLabel(entry.caption, true)?.parent === requested)) {
          return { win, entries, failedPages, total };
        }
      }
    }

    // Phase 2: for pages not yet in textCache (e.g. pages > 100 on large books or fresh PDFs),
    // prefilter via PDFWorker.getFullText (>80p) or concurrent getTextContent before getOperatorList.
    const unknownPages = [...allTargets].filter((n) => !textCache.pages.has(n));
    if (unknownPages.length > SCAN_CONCURRENCY * 2) {
      const textCandidates = await findCandidatePagesFromText(id, win, unknownPages, total, requested, signal);
      if (textCandidates.length) {
        const { entries, failedPages } = await resolveRequestedFromCandidates(win, textCandidates, allTargets, total, requested, signal, progress);
        if (entries.some((entry) => figureLabel(entry.caption, true)?.parent === requested)) {
          return { win, entries, failedPages, total };
        }
      }
      // If strict lines in newly loaded text were false positives (e.g. ToC/prose), retry loose mentions.
      const triedSet = new Set(textCandidates);
      const looseUnknown = unknownPages.filter((n) => {
        if (triedSet.has(n)) return false;
        const t = textCache.pages.get(n);
        return t !== undefined && pageMentionsFigure(t, requested);
      });
      if (looseUnknown.length) {
        const { entries, failedPages } = await resolveRequestedFromCandidates(win, looseUnknown, allTargets, total, requested, signal, progress);
        if (entries.some((entry) => figureLabel(entry.caption, true)?.parent === requested)) {
          return { win, entries, failedPages, total };
        }
      }
    }
  }

  const { pages, failedPages } = await scanPagesPooled(win, allTargets, total, signal, progress);
  signal?.throwIfAborted();
  const entries = numberedFigures(pages).filter((x) => x.pageNumbers.some((n) => allTargets.has(n)));
  return { win, entries, failedPages, total };
}

export async function figureIndex(id: number, pageRange?: string, signal?: AbortSignal, progress?: ReadProgress) {
  const { entries, failedPages, total } = await scanNumbered(id, pageRange, signal, progress);
  const figures = entries.map(({ figureNumber, caption, pageNumber, pageNumbers }) => ({
    figureNumber,
    caption,
    pageNumber,
    pageNumbers: pageNumbers.length > 1 ? pageNumbers : undefined,
  }));
  return { figures, figureCount: figures.length, figureIndexComplete: failedPages.length === 0, failedFigurePages: failedPages, totalPages: total };
}

export async function getNumberedFigure(id: number, requested: string, signal?: AbortSignal, progress?: ReadProgress) {
  const label = figureLabel(requested);
  if (!label) return { error: 'Invalid figure number. Use the printed label such as Fig. 3 or A-1.' };
  const { win, entries, failedPages } = await scanNumbered(id, undefined, signal, progress, label.parent);
  let matches = entries.filter((x) => x.figureNumber === label.number);
  if (!matches.length && label.panel) matches = entries.filter((x) => x.figureNumber === label.parent);
  if (!matches.length)
    return {
      error: 'No matching numbered figure. Locate the caption with grep and use capture_page.',
      errorCode: 'FIGURE_NOT_FOUND',
      failedPages,
      availableFigures: entries.map((x) => x.figureNumber),
    };
  if (matches.length > 1)
    return {
      error: 'Ambiguous figure number. Inspect candidate pages with capture_page.',
      errorCode: 'AMBIGUOUS_FIGURE',
      candidates: matches.map(({ pageNumbers, caption }) => ({ pageNumbers, caption })),
    };
  const { figureNumber, caption, parts, pageNumbers } = matches[0];
  const images = [];
  for (const { region, pageNumber } of parts) {
    signal?.throwIfAborted();
    const { dataUrl, size } = await renderRegion(win, pageNumber, region, false, true);
    images.push({ pageNumber, ...size, dataUrl });
  }
  return {
    figureNumber,
    caption,
    pageNumbers,
    images,
    failedPages,
    requestedPanel: label.panel || undefined,
    matchType: figureNumber === label.number ? 'exact' : 'parent-figure',
  };
}
