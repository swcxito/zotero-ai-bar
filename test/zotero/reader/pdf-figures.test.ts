import { executeSharedTool, getSharedToolDefinitions } from '../../../src/modules/agentTools';
import { assert } from 'chai';
import { mountInputArea } from '../../../src/ui/hosts/chat/inputArea';
import { getString } from '../../../src/utils/locale';
import { scanPdfFigures } from '../../../src/modules/pdfFigures';
import type { PdfFigure } from '../../../src/ui/chat/contract';

// Tiny local document with an embedded RGB image, a vector graphic and a bare image.
function figurePdf(firstPage?: string) {
  const stream =
    firstPage ??
    [
      'q 180 0 0 100 72 620 cm /Photo Do Q',
      'BT /F1 10 Tf 72 600 Td (Fig. 1. Sample) Tj 0 -12 Td (second line.) Tj ET',
      'q 0 0 1 rg 72 400 180 100 re f Q',
      'BT /F1 10 Tf 72 380 Td (Figure 2. Vector plot) Tj ET',
      'q 120 0 0 90 72 120 cm /Photo Do Q',
    ].join('\n');
  const otherPage = [
    'q 60 0 0 54 30 725 cm /Photo Do Q',
    'BT /F1 8 Tf 156 540 Td (TABLE II) Tj -35 -10 Td (MEASURED RESPONSES) Tj ET',
    'q 200 0 0 100 72 420 cm /Photo Do Q',
  ].join('\n');
  const rgb = 'FF0000FF0000FF0000FF0000>';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 7 0 R 8 0 R 9 0 R 10 0 R 12 0 R] /Count 6 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> /XObject << /Photo 6 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    `<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${rgb.length} >>\nstream\n${rgb}\nendstream`,
  ];
  for (let i = 0; i < 4; i++) objects.push(objects[2].replace('/Contents 5 0 R', '/Contents 11 0 R'));
  objects.push(`<< /Length ${otherPage.length} >>\nstream\n${otherPage}\nendstream`);
  // The trailing page intentionally has no images.
  objects.push(objects[2].replace('/Contents 5 0 R', ''));
  let pdf = '%PDF-1.4\n';
  const offsets: string[] = [];
  objects.forEach((object, i) => {
    offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n \n');
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  return pdf + `xref\n0 13\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 13 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
}

describe('PDF figure picker in isolated Zotero', function () {
  let reader: _ZoteroTypes.ReaderInstance<'pdf'>;
  let file: string;
  let attachment: Zotero.Item;

  before(async function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
    file = PathUtils.join(PathUtils.tempDir, `zaibar-figures-${Date.now()}.pdf`);
    await Zotero.File.putContentsAsync(file, figurePdf());
    attachment = await Zotero.Attachments.importFromFile({ file });
    reader = (await Zotero.Reader.open(attachment.id)) as typeof reader;
    await reader._initPromise;
  });

  after(async function () {
    reader?.close();
    if (attachment) await Zotero.Items.erase(attachment.id);
    if (file) await IOUtils.remove(file, { ignoreAbsent: true });
  });

  it('extracts captions and renders actual cropped pixels', async function () {
    const figures: PdfFigure[] = [];
    await scanPdfFigures(
      reader,
      (progress) => {
        assert.equal(progress.failed, 0);
        figures.push(...progress.figures.filter((f) => f.page === 1));
      },
      () => false
    );
    assert.deepEqual(
      figures.map((f) => f.caption),
      ['Fig. 1. Sample second line.', 'Figure 2. Vector plot', undefined]
    );
    const doc = Zotero.getMainWindow().document;
    for (const [index, figure] of figures.entries()) {
      const image = doc.createElementNS('http://www.w3.org/1999/xhtml', 'img');
      image.src = await figure.render();
      await image.decode();
      assert.isAbove(image.naturalWidth, 450);
      const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
      const ctx = canvas.getContext('2d')!;
      const x = Math.floor(image.naturalWidth / 2);
      const y = Math.floor(image.naturalHeight / 2);
      ctx.drawImage(image, -x, -y);
      const rgb = ctx.getImageData(0, 0, 1, 1).data;
      const detail = 'Image ' + index + ' center: ' + Array.from(rgb).join(',');
      assert.isAbove(rgb[index === 1 ? 2 : 0], 225, detail);
      assert.isBelow(rgb[1], 40, detail);
    }
  });

  it('repairs a partial native index before reading or searching the full attachment', async function () {
    const ft = (Zotero as any).FullText ?? (Zotero as any).Fulltext;
    const key = 'fulltext.pdfMaxPages';
    const previous = Zotero.Prefs.get(key);
    const tools = getSharedToolDefinitions('article');
    const context = { sessionKind: 'article', defaultItemId: attachment.id };
    try {
      Zotero.Prefs.set(key, 1);
      await ft.indexItems([attachment.id]);
      assert.equal((await ft.getPages(attachment.id)).indexedPages, 1);
      const read = await executeSharedTool(tools.read, { fullText: true }, { context });
      assert.equal(read.totalPages, 6);
      assert.isTrue(read.extractionComplete);
      assert.include(read.text, '[Page 6]');
      assert.equal((await ft.getPages(attachment.id)).indexedPages, 6);
      await ft.indexItems([attachment.id]);
      const grep = await executeSharedTool(tools.grep, { pattern: 'MEASURED RESPONSES' }, { context });
      assert.equal(grep.excerpts.at(-1).page, 5);
      assert.equal((await ft.getPages(attachment.id)).indexedPages, 6);
    } finally {
      Zotero.Prefs.set(key, previous);
    }
  });

  it('reads disjoint ranges and delivers numbered vector and raster figures to vision', async function () {
    const tools = getSharedToolDefinitions('article');
    const context = { sessionKind: 'article', defaultItemId: attachment.id, imageSupport: true };
    const read = await executeSharedTool(tools.read, { pageRange: '1,3', figures: true }, { context });
    assert.include(read.text, '[Page 3]');
    assert.notInclude(read.text, '[Page 2]');
    assert.deepEqual(
      read.figures.map((x: any) => x.figureNumber),
      ['1', '2']
    );
    const vector = await executeSharedTool(tools.get_figure, { figureNumber: '图 2b' }, { context });
    assert.equal(vector.matchType, 'parent-figure');
    assert.equal(vector.images[0].width, 1248);
    const bitmap = await executeSharedTool(tools.get_figure, { figureNumber: 'Fig. 1' }, { context });
    assert.equal(bitmap.images[0].width, 2);
    assert.match(bitmap.images[0].dataUrl, /^data:image/);
    assert.equal((await executeSharedTool(tools.get_figure, { figureNumber: 'S1' }, { context })).errorCode, 'FIGURE_NOT_FOUND');
  });

  it('scans from the reading page and identifies optional logos', async function () {
    const viewer = (reader._iframeWindow[0] as any).wrappedJSObject.PDFViewerApplication.pdfViewer;
    viewer.currentPageNumber = 3;
    const order: number[] = [];
    await scanPdfFigures(
      reader,
      ({ figures, origin, moreBelow, scanned }) => {
        assert.equal(origin, 3);
        if (scanned === 6) {
          assert.isFalse(moreBelow, 'an empty final page also ends forward search');
          assert.isEmpty(figures);
          return;
        }
        assert.isTrue(moreBelow);
        order.push(figures[0].page);
        if (figures[0].page !== 1) {
          assert.equal(figures[1].caption, 'TABLE II MEASURED RESPONSES');
          assert.deepEqual(
            figures.map((f) => !!f.filtered),
            [true, false]
          );
        }
      },
      () => false
    );
    assert.deepEqual(order, [3, 2, 4, 1, 5]);
    assert.equal(viewer.currentPageNumber, 3);
  });

  it('anchors the real sidebar at the reading page during prepends, filtering and cached reopening', async function () {
    const viewer = (reader._iframeWindow[0] as any).wrappedJSObject.PDFViewerApplication.pdfViewer;
    viewer.currentPageNumber = 3;
    const root = Zotero.getMainWindow().document.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!;
    const button = root.querySelector<HTMLButtonElement>('.input-figures-btn');
    assert.exists(button, 'active PDF should expose the figure picker');
    button!.click();
    try {
      for (let i = 0; i < 80 && !root.querySelector('.figure-insert'); i++) await Zotero.Promise.delay(25);
      const panel = root.querySelector<HTMLElement>('.figure-picker')!;
      const list = panel.querySelector<HTMLElement>('.figure-list')!;
      const pageRow = (p: number) => panel.querySelector<HTMLElement>(`.figure-row[data-page="${p}"]`)!;
      const offset = (row: HTMLElement) => row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const originalHeight = panel.getBoundingClientRect().height;
      const anchor = pageRow(3);
      assert.exists(anchor);
      assert.closeTo(offset(anchor), 0, 1);
      list.scrollTop += 14;
      const position = offset(anchor);
      for (let i = 0; i < 100 && panel.dataset.scanning === 'true'; i++) await Zotero.Promise.delay(20);
      assert.isFalse(panel.dataset.scanning === 'true');
      assert.deepEqual(
        Array.from(panel.querySelectorAll<HTMLElement>('.figure-row'), (el) => el.dataset.page),
        ['1', '1', '1', '2', '3', '4', '5']
      );
      const tailHeight = pageRow(5).getBoundingClientRect().bottom - anchor.getBoundingClientRect().top;
      const finalPosition = Math.max(position, list.clientHeight - tailHeight);
      assert.closeTo(offset(anchor), finalPosition, 1, 'preserve the current row unless there are too few images below it');
      assert.isAtMost(list.getBoundingClientRect().bottom, pageRow(5).getBoundingClientRect().bottom + 1);
      const header = panel.querySelector<HTMLElement>('.figure-header')!;
      const heading = header.querySelector('strong')!;
      const expectHeader = (count: number) => {
        assert.equal(heading.textContent, getString('figures-title', { args: { count } }));
        assert.include(heading.textContent, String(count));
        const controls = header.querySelectorAll('label');
        assert.lengthOf(controls, 2);
        const mid = (node: Element) => {
          const rect = node.getBoundingClientRect();
          return rect.top + rect.height / 2;
        };
        for (const control of controls) assert.closeTo(mid(control), mid(heading), 1, 'checkboxes share the title row');
      };
      expectHeader(7);
      const filter = panel.querySelector<HTMLInputElement>('.figure-filter')!;
      assert.isTrue(filter.checked);
      filter.click();
      await Zotero.Promise.delay(20);
      assert.lengthOf(panel.querySelectorAll('.figure-row'), 11);
      expectHeader(11);
      panel.style.width = '260px';
      expectHeader(11);
      panel.style.removeProperty('width');
      assert.closeTo(offset(anchor), finalPosition, 1, 'filter toggle preserves an existing row');
      filter.click();
      await Zotero.Promise.delay(20);
      assert.closeTo(offset(anchor), finalPosition, 1);
      const rect = panel.getBoundingClientRect();
      assert.closeTo(rect.height, originalHeight, 1, 'panel height stays constant after the scan');
      assert.isAbove(rect.height, 80);
      assert.isAtLeast(rect.top, 0);
      assert.isAtMost(rect.bottom, button!.getBoundingClientRect().top);
      assert.isAtMost(panel.scrollWidth, panel.clientWidth + 1);
      assert.exists(panel.querySelector('.figure-insert'));
      const info = anchor.querySelector('.figure-info')!.getBoundingClientRect();
      const img = anchor.querySelector('img')!.getBoundingClientRect();
      assert.closeTo((info.top + info.bottom) / 2, (img.top + img.bottom) / 2, 1);
      const hit = root.elementFromPoint(info.left + 5, info.top + 4);
      assert.isTrue(!!hit?.closest('.figure-insert'), 'the page label is part of the image action');
      list.scrollTop = 0;
      const captionRow = pageRow(1);
      const captionInfo = captionRow.querySelector('.figure-info')!.getBoundingClientRect();
      const captionImage = captionRow.querySelector('img')!.getBoundingClientRect();
      assert.closeTo(
        (captionInfo.top + captionInfo.bottom) / 2,
        (captionImage.top + captionImage.bottom) / 2,
        1,
        'caption and action centered together'
      );
      const action = captionRow.querySelector('.figure-caption')!.getBoundingClientRect();
      assert.exists(root.elementFromPoint(action.left + 6, action.top + action.height / 2)?.closest('.figure-caption'));
      assert.isEmpty(captionRow.querySelector('.figure-insert')!.textContent!.trim());
      button!.click();
      await Zotero.Promise.delay(25);
      viewer.currentPageNumber = 6;
      button!.click();
      await Zotero.Promise.delay(75);
      const cachedList = root.querySelector<HTMLElement>('.figure-list')!;
      const end = root.querySelector<HTMLElement>('.figure-row[data-page="5"]')!;
      assert.closeTo(end.getBoundingClientRect().bottom, cachedList.getBoundingClientRect().bottom, 1, 'no padding after the final image');
      assert.closeTo(cachedList.scrollTop + cachedList.clientHeight, cachedList.scrollHeight, 1);
      assert.isAbove(end.getBoundingClientRect().top, cachedList.getBoundingClientRect().top, 'preceding images fill the remaining space');
    } finally {
      if (root.querySelector('.figure-picker')) button!.click();
      viewer.currentPageNumber = 1;
    }
  });

  it('bundles captions with images and only types a caption for the text-only action', async function () {
    const win = Zotero.getMainWindow();
    const host = win.document.createElement('div');
    win.document.documentElement.appendChild(host);
    const id = 'figures-test';
    const handle = mountInputArea(host, id, { sourceTabId: reader.tabID, register: false });
    const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
    async function until(ready: () => boolean) {
      for (let i = 0; i < 150; i++) {
        if (ready()) return;
        await Zotero.Promise.delay(20);
      }
      assert.fail('Figure picker timed out: ' + host.querySelector('.figure-picker')?.textContent?.slice(0, 160));
    }
    try {
      const field = host.querySelector('textarea')!;
      field.value = 'Prompt';
      field.dispatchEvent(new win.Event('input', { bubbles: true }));
      button('.input-figures-btn').click();
      await until(() => !!button('.figure-insert'));
      button('.figure-insert').click();
      await until(() => handle.images.getCount() === 1);
      assert.equal(field.value, 'Prompt');
      const caption = host.querySelector<HTMLElement>('.image-preview-strip .image-caption')!;
      assert.equal(caption.textContent, 'Fig. 1. Sample second line.');
      assert.equal(addon.data.inputImages.get(id)?.[0].caption, caption.textContent);
      assert.equal(win.getComputedStyle(caption).whiteSpace, 'nowrap');
      assert.include(win.getComputedStyle(caption).backgroundColor, 'rgba');
      const thumbnail = caption.closest('button')!;
      const image = thumbnail.querySelector('img')!;
      await image.decode();
      // Decoding can finish before the load handler applies the landscape ratio.
      await until(() => image.getBoundingClientRect().width > image.getBoundingClientRect().height);
      const bounds = image.getBoundingClientRect();
      assert.isAbove(bounds.height, 0);
      assert.closeTo(bounds.width / bounds.height, image.naturalWidth / image.naturalHeight, 0.03, 'figure preserves the PDF aspect ratio');
      assert.closeTo(bounds.width, thumbnail.getBoundingClientRect().width, 1, 'no side gutters');
      assert.closeTo(caption.getBoundingClientRect().bottom, bounds.bottom, 1, 'caption overlays the lower edge');
      button('.input-figures-btn').click();
      await until(() => !!button('.figure-caption'));
      button('.figure-caption').click();
      await until(() => !button('.figure-picker'));
      assert.equal(handle.images.getCount(), 1);
      assert.equal(field.value, 'Prompt\n\nFig. 1. Sample second line.');
      const withText = field.value;
      button('.input-figures-btn').click();
      await until(() => !!button('.figure-insert'));
      button('.figure-picker input').click();
      await Zotero.Promise.delay(20);
      button('.figure-insert').click();
      await until(() => handle.images.getCount() === 2);
      assert.equal(field.value, withText, 'image only keeps the original text');
      assert.lengthOf(host.querySelectorAll('.image-preview-strip .image-caption'), 1);
      const plain = host.querySelectorAll<HTMLButtonElement>('.image-preview-strip .chat-image-thumbnail')[1];
      assert.closeTo(thumbnail.getBoundingClientRect().height, plain.getBoundingClientRect().height, 1);
      handle.images.remove(0);
      assert.notExists(host.querySelector('.image-caption'), 'removing an attachment also removes its caption');
      assert.isUndefined(addon.data.inputImages.get(id)?.[0].caption);

      while (!handle.images.isFull()) handle.images.addImage('test-placeholder');
      button('.input-figures-btn').click();
      await until(() => !!button('.figure-insert'));
      assert.isTrue(button('.figure-insert').disabled);
      assert.isFalse(button('.figure-caption').disabled);
      handle.setContext({ sessionId: id, sessionKind: 'global-agent' });
      await until(() => !button('.figure-picker'));
      assert.notExists(button('.input-figures-btn'));
    } finally {
      handle.dispose();
      addon.data.inputImages.delete(id);
      addon.data.inputDraftTexts.delete(id);
      host.remove();
    }
  });

  it('keeps consecutive captions above their images in the PDF reader', async function () {
    const stream = [
      'BT /F1 10 Tf 72 700 Td (Fig. 1. First) Tj ET',
      'q 220 0 0 120 72 560 cm /Photo Do Q',
      'BT /F1 10 Tf 72 546 Td (Fig. 2. Second) Tj 0 -12 Td (continued.) Tj ET',
      'q 220 0 0 120 72 400 cm /Photo Do Q',
      'BT /F1 10 Tf 72 386 Td (Fig. 3. Third) Tj ET',
      'q 220 0 0 120 72 240 cm /Photo Do Q',
    ].join('\n');
    const path = PathUtils.join(PathUtils.tempDir, `zaibar-top-captions-${Date.now()}.pdf`);
    await Zotero.File.putContentsAsync(path, figurePdf(stream));
    const item = await Zotero.Attachments.importFromFile({ file: path });
    let other: typeof reader | undefined;
    try {
      other = (await Zotero.Reader.open(item.id)) as typeof reader;
      await other._initPromise;
      const captions: (string | undefined)[] = [];
      await scanPdfFigures(
        other,
        ({ figures }) => {
          for (const figure of figures) if (figure.page === 1) captions.push(figure.caption);
        },
        () => false
      );
      assert.deepEqual(captions, ['Fig. 1. First', 'Fig. 2. Second continued.', 'Fig. 3. Third']);
    } finally {
      other?.close();
      await Zotero.Items.erase(item.id);
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  });

  it('retrieves side-placed and multi-row vector figures while rejecting wrapped prose references', async function () {
    const stream = [
      // Figure 1: two stacked vector rows (red top row, blue bottom row) with (a)/(b) labels above caption
      'q 0.9 0.1 0.1 rg 90 660 150 65 re f Q',
      'q 0.9 0.1 0.1 rg 280 660 150 65 re f Q',
      'BT /F1 9 Tf 155 644 Td ((a)) Tj 190 0 Td ((b)) Tj ET',
      'q 0.1 0.2 0.9 rg 90 555 340 65 re f Q',
      'BT /F1 9 Tf 200 532 Td (Figure 1. Multi-row vector diagram.) Tj ET',
      // Figure 2: green vector diagram on the left, side-placed caption on the right
      'q 0.1 0.75 0.2 rg 80 350 180 110 re f Q',
      'BT /F1 9 Tf 295 415 Td (Figure 2. Side-placed caption) Tj 0 -12 Td (beside a vector schematic.) Tj ET',
      // Wrapped prose paragraph mentioning Fig. 3 at start of second line (must NOT be indexed as a figure)
      'BT /F1 10 Tf 72 260 Td (Consider the circuit behavior previously illustrated in) Tj 0 -13 Td (Fig. 3. For example, the gain drops as frequency increases.) Tj ET',
    ].join('\n');
    const path = PathUtils.join(PathUtils.tempDir, `zaibar-vector-layout-${Date.now()}.pdf`);
    await Zotero.File.putContentsAsync(path, figurePdf(stream));
    const item = await Zotero.Attachments.importFromFile({ file: path });
    let other: typeof reader | undefined;
    try {
      other = (await Zotero.Reader.open(item.id)) as typeof reader;
      await other._initPromise;
      const tools = getSharedToolDefinitions('article');
      const context = { sessionKind: 'article', defaultItemId: item.id, imageSupport: true };
      const read = await executeSharedTool(tools.read, { pageRange: '1', figures: true }, { context });
      assert.deepEqual(
        read.figures.map((x: any) => x.figureNumber),
        ['1', '2']
      );
      assert.equal((await executeSharedTool(tools.get_figure, { figureNumber: '3' }, { context })).errorCode, 'FIGURE_NOT_FOUND');

      const doc = Zotero.getMainWindow().document;
      const samplePixel = async (dataUrl: string, rx: number, ry: number) => {
        const img = doc.createElementNS('http://www.w3.org/1999/xhtml', 'img');
        img.src = dataUrl;
        await img.decode();
        const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        return {
          width: img.naturalWidth,
          height: img.naturalHeight,
          rgba: Array.from(ctx.getImageData(Math.floor(img.naturalWidth * rx), Math.floor(img.naturalHeight * ry), 1, 1).data),
        };
      };

      // Figure 1 must contain BOTH the top red row (ry=0.18) and the bottom blue row (ry=0.82).
      const fig1 = await executeSharedTool(tools.get_figure, { figureNumber: '1' }, { context });
      assert.equal(fig1.matchType, 'exact');
      const topRow = await samplePixel(fig1.images[0].dataUrl, 0.25, 0.18);
      const bottomRow = await samplePixel(fig1.images[0].dataUrl, 0.5, 0.82);
      assert.isAbove(topRow.rgba[0], 180, 'top row red channel: ' + topRow.rgba.join(','));
      assert.isBelow(topRow.rgba[2], 80, 'top row blue channel: ' + topRow.rgba.join(','));
      assert.isAbove(bottomRow.rgba[2], 180, 'bottom row blue channel: ' + bottomRow.rgba.join(','));
      assert.isBelow(bottomRow.rgba[0], 80, 'bottom row red channel: ' + bottomRow.rgba.join(','));

      // Figure 2 must recover the green left-side graphic.
      const fig2 = await executeSharedTool(tools.get_figure, { figureNumber: '2' }, { context });
      assert.equal(fig2.matchType, 'exact');
      const center = await samplePixel(fig2.images[0].dataUrl, 0.5, 0.5);
      assert.isAbove(center.rgba[1], 160, 'side figure green channel: ' + center.rgba.join(','));
      assert.isBelow(center.rgba[0], 80, 'side figure red channel: ' + center.rgba.join(','));
    } finally {
      other?.close();
      await Zotero.Items.erase(item.id);
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  });

  it('refines rendered vector crop boundaries to include thick stroke overhangs without bleeding into the caption', async function () {
    const stream = [
      // Thick red stroked rectangle: stroke width 14pt extends 7pt outside the nominal path bounds [120..300, 520..620].
      'q 0.9 0.1 0.1 RG 14 w 120 520 180 100 re S Q',
      'BT /F1 10 Tf 120 492 Td (Figure 1. Thick stroked vector frame.) Tj ET',
    ].join('\n');
    const path = PathUtils.join(PathUtils.tempDir, `zaibar-render-refine-${Date.now()}.pdf`);
    await Zotero.File.putContentsAsync(path, figurePdf(stream));
    const item = await Zotero.Attachments.importFromFile({ file: path });
    let other: typeof reader | undefined;
    try {
      other = (await Zotero.Reader.open(item.id)) as typeof reader;
      await other._initPromise;
      const tools = getSharedToolDefinitions('article');
      const context = { sessionKind: 'article', defaultItemId: item.id, imageSupport: true };
      const res = await executeSharedTool(tools.get_figure, { figureNumber: '1' }, { context });
      assert.equal(res.matchType, 'exact');
      const doc = Zotero.getMainWindow().document;
      const img = doc.createElementNS('http://www.w3.org/1999/xhtml', 'img');
      img.src = res.images[0].dataUrl;
      await img.decode();
      const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const isWhite = (x: number, y: number) => {
        const off = (y * canvas.width + x) * 4;
        return data[off] > 240 && data[off + 1] > 240 && data[off + 2] > 240;
      };
      // Outer 1px rim should remain clean white padding (no clipped stroke touching the image edge).
      assert.isTrue(isWhite(Math.floor(canvas.width / 2), 0), 'top border should have white margin');
      assert.isTrue(isWhite(Math.floor(canvas.width / 2), canvas.height - 1), 'bottom border should have white margin');
      assert.isTrue(isWhite(0, Math.floor(canvas.height / 2)), 'left border should have white margin');
      assert.isTrue(isWhite(canvas.width - 1, Math.floor(canvas.height / 2)), 'right border should have white margin');
      // And no dark black caption text should appear inside the rendered crop (all non-white ink is red stroke).
      let blackPixels = 0;
      let redPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] > 180 && data[i + 1] < 80 && data[i + 2] < 80) redPixels++;
        else if (data[i] < 80 && data[i + 1] < 80 && data[i + 2] < 80) blackPixels++;
      }
      assert.isAbove(redPixels, 5000, 'should capture the thick red vector frame');
      assert.equal(blackPixels, 0, 'caption text must not bleed into the refined crop');
    } finally {
      other?.close();
      await Zotero.Items.erase(item.id);
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  });

  it('locates figures across partial indexes with a text-free cover page without triggering reindexing', async function () {
    // Page 1: image-only cover (no text -> Zotero pdf-worker .trim() drops its leading \f).
    // Page 2: Figure 1 (inside partial 2-page index). Page 5: Figure 2 (outside partial index).
    const coverPage = 'q 200 0 0 120 72 520 cm /Photo Do Q';
    const fig1Page = ['q 0.1 0.2 0.9 rg 90 520 180 100 re f Q', 'BT /F1 10 Tf 90 495 Td (Figure 1. Inside partial index.) Tj ET'].join('\n');
    const fig2Page = ['q 0.1 0.7 0.2 rg 90 520 180 100 re f Q', 'BT /F1 10 Tf 90 495 Td (Figure 2. Beyond partial index.) Tj ET'].join('\n');
    const blankTextPage = 'BT /F1 10 Tf 72 700 Td (Body paragraph without figures.) Tj ET';
    const rgb = 'FF0000FF0000FF0000FF0000>';
    const pageStreams = [coverPage, fig1Page, blankTextPage, blankTextPage, fig2Page, blankTextPage];
    const objects: string[] = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      `<< /Type /Pages /Kids [${pageStreams.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pageStreams.length} >>`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length ${rgb.length} >>\nstream\n${rgb}\nendstream`,
    ];
    for (let i = 0; i < pageStreams.length; i++) {
      const streamObjNum = 6 + i * 2;
      objects.push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> /XObject << /Photo 4 0 R >> >> /Contents ${streamObjNum} 0 R >>`
      );
      objects.push(`<< /Length ${pageStreams[i].length} >>\nstream\n${pageStreams[i]}\nendstream`);
    }
    let pdf = '%PDF-1.4\n';
    const offsets: string[] = [];
    objects.forEach((object, i) => {
      offsets.push(String(pdf.length).padStart(10, '0') + ' 00000 n \n');
      pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

    const ft = (Zotero as any).FullText ?? (Zotero as any).Fulltext;
    const key = 'fulltext.pdfMaxPages';
    const previous = Zotero.Prefs.get(key);
    const path = PathUtils.join(PathUtils.tempDir, `zaibar-partial-cover-${Date.now()}.pdf`);
    await Zotero.File.putContentsAsync(path, pdf);
    const item = await Zotero.Attachments.importFromFile({ file: path });
    let other: typeof reader | undefined;
    try {
      Zotero.Prefs.set(key, 2);
      await ft.indexItems([item.id]);
      assert.equal((await ft.getPages(item.id)).indexedPages, 2);

      other = (await Zotero.Reader.open(item.id)) as typeof reader;
      await other._initPromise;
      const tools = getSharedToolDefinitions('article');
      const context = { sessionKind: 'article', defaultItemId: item.id, imageSupport: true };

      const fig1 = await executeSharedTool(tools.get_figure, { figureNumber: '1' }, { context });
      assert.equal(fig1.matchType, 'exact');
      assert.deepEqual(fig1.pageNumbers, [2]);

      const fig2 = await executeSharedTool(tools.get_figure, { figureNumber: '2' }, { context });
      assert.equal(fig2.matchType, 'exact');
      assert.deepEqual(fig2.pageNumbers, [5]);

      // Candidate probing must never trigger Zotero full-text reindexing.
      assert.equal((await ft.getPages(item.id)).indexedPages, 2);
    } finally {
      Zotero.Prefs.set(key, previous);
      other?.close();
      await Zotero.Items.erase(item.id);
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  });
});
