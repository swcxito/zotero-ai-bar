// SPDX-License-Identifier: AGPL-3.0-only
import { figurePageOrder, findPdfFigures, type FigureRegion } from '../utils/pdfFigures';
import type { FigureProgress, PdfFigure } from '../ui/chat/contract';
import { waitForPdfJsDocument } from './capture';

type Reader = _ZoteroTypes.ReaderInstance<'pdf'>;

// Awaiting a reader promise reinstates Xrays on the resolved PDF.js object.
function unwrap(value: any) {
  return value.wrappedJSObject ?? value;
}

// Keep the option objects in the reader compartment: PDF.js cannot destructure
// plugin objects through Firefox Xrays. Render only the crop, even on large pages.
async function renderRegion(win: any, pageNumber: number, region: FigureRegion, thumbnail: boolean) {
  const page = unwrap(await win.PDFViewerApplication.pdfDocument.getPage(pageNumber));
  const padding = 2;
  const width = region.right - region.left + 2 * padding;
  const height = region.bottom - region.top + 2 * padding;
  const scale = Math.min(thumbnail ? 1 : 4, (thumbnail ? 360 : 2048) / Math.max(width, height));
  const canvas = win.document.createElement('canvas');
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  try {
    const viewport = page.getViewport(
      Components.utils.cloneInto(
        {
          scale,
          offsetX: (padding - region.left) * scale,
          offsetY: (padding - region.top) * scale,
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
    options.annotationMode = 0;
    await page.render(options).promise;
    return canvas.toDataURL(thumbnail ? 'image/jpeg' : 'image/png', 0.85) as string;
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
    let incomplete = false;
    try {
      const page = unwrap(await doc.getPage(pageNumber));
      const viewport = page.getViewport(Components.utils.cloneInto({ scale: 1 }, win));
      const [content, operators] = await Promise.all([
        page.getTextContent().catch(() => {
          incomplete = true;
          return { items: [] };
        }),
        page.getOperatorList(),
      ]);
      if (cancelled()) return;
      const regions = findPdfFigures({
        pageNumber,
        totalPages: total,
        width: viewport.width,
        height: viewport.height,
        transform: viewport.transform,
        text: unwrap(content).items,
        operators: unwrap(operators),
      });
      for (const region of regions) {
        if (cancelled()) return;
        try {
          const thumbnail = await renderRegion(win, pageNumber, region, true);
          figures.push({
            page: pageNumber,
            filtered: region.filtered,
            caption: region.caption,
            thumbnail,
            render: () => renderRegion(win, pageNumber, region, false),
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
