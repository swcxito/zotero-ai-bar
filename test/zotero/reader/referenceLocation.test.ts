import { assert } from 'chai';
import { config } from '../../../package.json';
import { createChatViewCommands } from '../../../src/ui/hosts/chat/chatUI';
import { ChatBox, disposeChatMessage } from '../../../src/ui/hosts/chat/messages';
import { getCurrentSelectionSnapshot } from '../../../src/ui/hosts/chat/selectionHint';
import type { ReferenceLocation } from '../../../src/modules/referenceLocation';

/** A two-page PDF, so the test opens a real reader without a remote fixture. */
function twoPagePdf(): string {
  const stream = 'BT /F1 12 Tf 72 400 Td (Quoted passage fixture) Tj ET';
  const page = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    page,
    page,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  const entries = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  pdf += `xref\n0 7\n0000000000 65535 f \n${entries}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

async function waitFor<T>(read: () => T, message: string): Promise<NonNullable<T>> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const value = read();
    if (value) return value as NonNullable<T>;
    await Zotero.Promise.delay(100);
  }
  throw new Error(message);
}

// Marking a passage uses internal reader fields. This suite runs in a real reader so that a
// Zotero release that changes them fails here.
describe('quoted passage location', function () {
  this.timeout(30000);
  const scope = globalThis as any;
  let originalGlobals: { addon: any; ztoolkit: any };
  let originalSelection: typeof addon.data.selection;
  let attachment: Zotero.Item;
  let location: ReferenceLocation;
  let pdfPath: string;
  let card: HTMLElement;
  let quote: HTMLElement;

  const openReader = () => (Zotero.Reader as any)._readers.find((reader: any) => reader.itemID === attachment.id && !reader._isTabClosed);
  const readerView = () => openReader()?._internalReader?._primaryView;
  const viewer = () => readerView()?._iframeWindow?.PDFViewerApplication?.pdfViewer;
  const loaded = () => waitFor(() => viewer()?.pagesCount === 2 && viewer()._location, 'the PDF did not load');
  const hover = (type: string) => quote.dispatchEvent(new (quote.ownerDocument.defaultView as any).MouseEvent(type));

  before(async function () {
    originalGlobals = { addon: scope.addon, ztoolkit: scope.ztoolkit };
    scope.addon = (Zotero as any)[config.addonInstance];
    scope.ztoolkit = scope.addon.data.ztoolkit;
    originalSelection = addon.data.selection;
    pdfPath = PathUtils.join(PathUtils.tempDir, `zaibar-reference-${Date.now()}.pdf`);
    await Zotero.File.putContentsAsync(pdfPath, twoPagePdf());
    attachment = await Zotero.Attachments.importFromFile({ file: pdfPath });
    location = { attachmentKey: attachment.key, position: { pageIndex: 1, rects: [[72, 398, 200, 412]] } };
    await Zotero.Reader.open(attachment.id);
    await loaded();
  });

  beforeEach(function () {
    const doc = Zotero.getMainWindow().document;
    card = ChatBox({
      doc,
      isUser: true,
      message: { text: 'question', reference: 'Quoted passage fixture', locate: createChatViewCommands({}).locateReference?.(location) },
    });
    doc.documentElement!.appendChild(card);
    quote = card.querySelector('.chat-reference-text') as HTMLElement;
  });

  afterEach(function () {
    disposeChatMessage(card);
    card.remove();
  });

  after(async function () {
    openReader()?.close();
    addon.data.selection = originalSelection;
    if (attachment) await Zotero.Items.erase(attachment.id);
    if (pdfPath) await IOUtils.remove(pdfPath, { ignoreAbsent: true });
    scope.addon = originalGlobals.addon;
    scope.ztoolkit = originalGlobals.ztoolkit;
  });

  it('records the location of the live selection', function () {
    const reader = { tabID: 'reference-test', itemID: attachment.id, _internalReader: { getSelectionPosition: () => location.position } };
    addon.data.selection = {
      text: 'Quoted passage fixture',
      currentReader: reader as any,
      currentAnnotation: { pageLabel: 'ii', position: location.position } as any,
    };
    assert.deepEqual(getCurrentSelectionSnapshot('reference-test').location, { ...location, pageLabel: 'ii' });
  });

  it('marks the passage while the quote is hovered, without scrolling', async function () {
    const container = readerView()._iframeWindow.document.getElementById('viewerContainer');
    const scrollTop = container.scrollTop;
    hover('mouseenter');
    assert.equal(readerView()._highlightedPosition?.pageIndex, 1);
    assert.equal(readerView()._highlightedPosition.rects[0][0], 72);
    await Zotero.Promise.delay(300);
    assert.equal(container.scrollTop, scrollTop);
    hover('mouseleave');
    assert.isNull(readerView()._highlightedPosition);
  });

  it('removes the mark when the hovered quote disappears', async function () {
    hover('mouseenter');
    assert.isOk(readerView()._highlightedPosition);
    card.remove();
    await waitFor(() => readerView()._highlightedPosition === null, 'the mark stayed');
  });

  it('goes to the passage on click', async function () {
    assert.equal(viewer().currentPageNumber, 1);
    hover('mouseenter');
    quote.click();
    await waitFor(() => viewer().currentPageNumber === 2, 'the reader did not scroll to page 2');
    hover('mouseleave');
    assert.isOk(readerView()._highlightedPosition, 'leaving the quote keeps the mark Zotero drew for the jump');
  });

  it('reopens a closed PDF at the passage', async function () {
    openReader().close();
    await waitFor(() => !openReader(), 'the reader did not close');
    quote.click();
    await loaded();
    await waitFor(() => viewer().currentPageNumber === 2, 'the reader did not open at page 2');
  });

  it('leaves quotes without a location as plain text', function () {
    const plain = ChatBox({ doc: Zotero.getMainWindow().document, isUser: true, message: { text: 'question', reference: 'Old quote' } });
    assert.equal((plain.querySelector('.chat-reference-text') as HTMLElement).title, '');
    disposeChatMessage(plain);
  });
});
