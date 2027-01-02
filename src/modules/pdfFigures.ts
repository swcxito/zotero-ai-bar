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
import { indexedPDFPages, type PageReader, type ReadProgress } from '../utils/pdfText';
import { getOrOpenPDFReaderForItem, waitForPdfJsDocument } from './capture';

type Reader = _ZoteroTypes.ReaderInstance<'pdf'>;

// Awaiting a reader promise reinstates Xrays on the resolved PDF.js object.
function unwrap(value: any) {
  return value.wrappedJSObject ?? value;
}

// Verify and refine vector/composite figure boundaries against rendered pixels,
// expanding to rescue clipped strokes/glyphs (strictly within barrier-free safeBounds)
// and trimming empty outer margins while preserving crisp visual breathing room.
async function refineRegionFromRender(win: any, page: any, region: FigureRegion): Promise<FigureRegion> {
  if (region.pixels) return region;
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
  if (!(pw >= 8 && ph >= 8)) return region;

  const scale = Math.min(1.5, 640 / Math.max(pw, ph));
  const cw = Math.max(1, Math.ceil(pw * scale));
  const ch = Math.max(1, Math.ceil(ph * scale));
  const canvas = win.document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  try {
    const ctx = canvas.getContext('2d', Components.utils.cloneInto({ willReadFrequently: true }, win));
    ctx.skipBlender = true;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, cw, ch);
    const viewport = page.getViewport(Components.utils.cloneInto({ scale, offsetX: -probe.left * scale, offsetY: -probe.top * scale }, win));
    const options = new win.Object();
    options.canvasContext = ctx;
    options.viewport = viewport;
    options.annotationMode = 0;
    await page.render(options).promise;

    const data = ctx.getImageData(0, 0, cw, ch).data as Uint8ClampedArray;
    // Estimate background color from outer corners (handles tinted/white pages alike).
    const corners = [0, (cw - 1) * 4, (ch - 1) * cw * 4, ((ch - 1) * cw + (cw - 1)) * 4];
    let bgR = 255,
      bgG = 255,
      bgB = 255;
    let lightCorners = 0;
    for (const off of corners) {
      if (data[off] >= 240 && data[off + 1] >= 240 && data[off + 2] >= 240) lightCorners++;
    }
    if (lightCorners < 2) {
      bgR = Math.round(corners.reduce((s, off) => s + data[off], 0) / 4);
      bgG = Math.round(corners.reduce((s, off) => s + data[off + 1], 0) / 4);
      bgB = Math.round(corners.reduce((s, off) => s + data[off + 2], 0) / 4);
    }

    const rowHasInk = new Uint8Array(ch);
    const colHasInk = new Uint8Array(cw);
    let inkCount = 0;
    for (let y = 0; y < ch; y++) {
      let rowOffset = y * cw * 4;
      for (let x = 0; x < cw; x++, rowOffset += 4) {
        if (Math.abs(data[rowOffset] - bgR) + Math.abs(data[rowOffset + 1] - bgG) + Math.abs(data[rowOffset + 2] - bgB) > 28) {
          rowHasInk[y] = 1;
          colHasInk[x] = 1;
          inkCount++;
        }
      }
    }
    if (inkCount < 12) return region;

    // Map original region into probe canvas pixel coordinates.
    const origL = Math.max(0, Math.floor((region.left - probe.left) * scale));
    const origT = Math.max(0, Math.floor((region.top - probe.top) * scale));
    const origR = Math.min(cw - 1, Math.ceil((region.right - probe.left) * scale));
    const origB = Math.min(ch - 1, Math.ceil((region.bottom - probe.top) * scale));

    // Scan outward from the original region edge across small gaps (<= 6pt) to rescue clipped ink
    // without jumping across whitespace into unrelated page markings.
    const maxBridgePx = Math.max(2, Math.ceil(6 * scale));
    const scanOut = (hasInk: Uint8Array, start: number, dir: -1 | 1, limit: number) => {
      let best = start;
      let gap = 0;
      for (let i = start + dir; dir < 0 ? i >= limit : i <= limit; i += dir) {
        if (hasInk[i]) {
          best = i;
          gap = 0;
        } else {
          gap++;
          if (gap > maxBridgePx) break;
        }
      }
      return best;
    };

    // Trim pure whitespace inside the original edge if no outward expansion occurred.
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

    if (pxR <= pxL + 2 || pxB <= pxT + 2) return region;

    const pad = 3.5;
    const refined = clampSafe({
      left: probe.left + pxL / scale - pad,
      top: probe.top + pxT / scale - pad,
      right: probe.left + (pxR + 1) / scale + pad,
      bottom: probe.top + (pxB + 1) / scale + pad,
    });
    if (refined.right - refined.left < 16 || refined.bottom - refined.top < 12) return region;
    return { ...region, ...refined };
  } catch {
    return region;
  } finally {
    canvas.width = canvas.height = 0;
  }
}

// Keep the option objects in the reader compartment: PDF.js cannot destructure
// plugin objects through Firefox Xrays. Render only the crop, even on large pages.
async function renderRegion(win: any, pageNumber: number, region: FigureRegion, thumbnail: boolean, agent = false) {
  const page = unwrap(await win.PDFViewerApplication.pdfDocument.getPage(pageNumber));
  const target = agent ? await refineRegionFromRender(win, page, region) : region;
  const padding = agent ? 0 : 2;
  const width = target.right - target.left + 2 * padding;
  const height = target.bottom - target.top + 2 * padding;
  const size = agentFigureSize(target);
  const scale = agent ? size.width / width : Math.min(thumbnail ? 1 : 4, (thumbnail ? 360 : 2048) / Math.max(width, height));
  const canvas = win.document.createElement('canvas');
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
    options.canvasContext = canvas.getContext('2d');
    // Zotero's PDF.js applies the active reader theme even on detached canvases.
    // Keep figure colors consistent with the source paper in dark mode.
    options.canvasContext.skipBlender = true;
    options.viewport = viewport;
    if (agent) options.transform = Components.utils.cloneInto([1, 0, 0, size.height / (height * scale), 0, 0], win);
    options.annotationMode = 0;
    await page.render(options).promise;
    return { dataUrl: canvas.toDataURL(thumbnail ? 'image/jpeg' : 'image/png', 0.85) as string, size };
  } finally {
    canvas.width = canvas.height = 0;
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
  let failed = 0;
  let scanned = 0;
  let moreBelow = true;
  for (const pageNumber of figurePageOrder(origin, total)) {
    if (cancelled()) return;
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
      incomplete = scan.incomplete;
      const regions = scan.regions;
      for (const region of regions) {
        if (cancelled()) return;
        try {
          const { dataUrl: thumbnail } = await renderRegion(win, pageNumber, region, true);
          figures.push({
            page: pageNumber,
            filtered: region.filtered,
            caption: region.caption,
            thumbnail,
            render: async () => (await renderRegion(win, pageNumber, region, false)).dataUrl,
          });
        } catch (error) {
          incomplete = true;
          ztoolkit.log('[PDF figures] Could not render thumbnail', pageNumber, error);
        }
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

async function scanNumbered(id: number, pageRange?: string, signal?: AbortSignal, progress?: ReadProgress, requested?: string) {
  const win = await openDocument(id, signal);
  const total = win.PDFViewerApplication.pdfDocument.numPages;
  const pages = new Map<number, FigureRegion[]>();
  const failedPages: number[] = [];
  const ranges = pageRange ? splitRanges(parseRanges(pageRange), total).before : [[1, total] as [number, number]];
  const targets = new Set(rangeNumbers(ranges));
  // Probe reliable cached captions first, including duplicate numbers. If
  // there is no reliable candidate the full scan still runs.
  if (requested && scans.get(win.PDFViewerApplication.pdfDocument)?.size !== total) {
    const text = await indexedPDFPages(Zotero.Items.get(id)).catch(() => undefined);
    if (text && text.length === total) {
      const candidates = [...targets].filter((n) => text[n - 1].split('\n').some((line) => figureLabel(line, true)?.parent === requested));
      if (candidates.length) {
        targets.clear();
        for (const n of candidates) targets.add(n);
      }
    }
  }
  const scan = new Set(targets);
  for (const n of targets) {
    if (n > 1) scan.add(n - 1);
    if (n < total) scan.add(n + 1);
  }
  const cached = scans.get(win.PDFViewerApplication.pdfDocument)?.size === total;
  for (const n of [...scan].sort((a, b) => a - b)) {
    signal?.throwIfAborted();
    try {
      const { regions, incomplete } = await scanPage(win, n);
      if (incomplete) failedPages.push(n);
      pages.set(n, regions);
    } catch {
      failedPages.push(n);
    }
    if (!cached && pages.size % 4 === 0) {
      progress?.('figures', pages.size, scan.size);
      await Zotero.Promise.delay(0);
    }
  }
  signal?.throwIfAborted();
  const entries = numberedFigures(pages).filter((x) => x.pageNumbers.some((n) => targets.has(n)));
  if (requested && targets.size < total && !entries.some((entry) => figureLabel(entry.caption, true)?.parent === requested)) {
    return scanNumbered(id, undefined, signal, progress);
  }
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
