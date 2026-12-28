import { assert } from 'chai';
import { unregisterModelInfoAnchors } from '../../../src/ui/hosts/chat/modelSelection';

/** A one-page PDF, so the test opens a real reader without a remote fixture. */
function onePagePdf(): string {
  const stream = 'BT /F1 12 Tf 72 720 Td (Popup cleanup fixture) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return pdf;
}

describe('Reader selection popup cleanup in real Zotero', function () {
  let reader: any;
  let pdfPath: string;
  const created: number[] = [];

  before(async function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
    const paper = new Zotero.Item('journalArticle');
    paper.setField('title', 'Popup cleanup paper');
    await paper.saveTx();
    created.push(paper.id);
    pdfPath = PathUtils.join(PathUtils.tempDir, `zaibar-popup-cleanup-${Date.now()}.pdf`);
    await Zotero.File.putContentsAsync(pdfPath, onePagePdf());
    const attachment = await Zotero.Attachments.importFromFile({ file: pdfPath, parentItemID: paper.id });
    created.push(attachment.id);
    reader = await Zotero.Reader.open(attachment.id);
    await reader._initPromise;
  });

  after(async function () {
    reader?.close();
    for (const id of created.reverse()) {
      if (Zotero.Items.get(id)) await Zotero.Items.erase(id);
    }
    if (pdfPath) await IOUtils.remove(pdfPath, { ignoreAbsent: true });
  });

  it('drops anchors from destroyed windows before reading their owner document', function () {
    const dead = new Proxy({} as HTMLElement, {
      get() {
        throw new Error('dead object');
      },
    });
    addon.data.modelInfoAnchors.add(dead);
    try {
      unregisterModelInfoAnchors(Zotero.getMainWindow().document.documentElement);
      assert.isFalse(addon.data.modelInfoAnchors.has(dead));
    } finally {
      addon.data.modelInfoAnchors.delete(dead);
    }
  });

  it('unregisters a reader popup while the sidebar keeps a model selector in the main window', async function () {
    // Zotero renders the selection popup in the PDF view's document. Its nodes cannot take a
    // main-window node as an argument, where the chat sidebar's model selector lives.
    let viewDoc: Document | undefined;
    for (let attempt = 0; attempt < 50 && !viewDoc; attempt++) {
      viewDoc = reader._internalReader?._primaryView?._iframeWindow?.document;
      if (!viewDoc?.documentElement) {
        viewDoc = undefined;
        await Zotero.Promise.delay(100);
      }
    }
    if (!viewDoc) return assert.fail('the PDF view did not load');
    const popup = viewDoc.createElement('div');
    viewDoc.documentElement.appendChild(popup);
    const popupAnchor = viewDoc.createElement('span');
    popup.appendChild(popupAnchor);
    const mainDoc = Zotero.getMainWindow().document;
    const sidebarAnchor = mainDoc.createElement('span');
    mainDoc.documentElement.appendChild(sidebarAnchor);
    addon.data.modelInfoAnchors.add(popupAnchor);
    addon.data.modelInfoAnchors.add(sidebarAnchor);
    try {
      assert.doesNotThrow(() => unregisterModelInfoAnchors(popup));
      assert.isFalse(addon.data.modelInfoAnchors.has(popupAnchor), 'the popup’s own selector is released');
      assert.isTrue(addon.data.modelInfoAnchors.has(sidebarAnchor), 'the sidebar selector stays registered');
    } finally {
      addon.data.modelInfoAnchors.delete(popupAnchor);
      addon.data.modelInfoAnchors.delete(sidebarAnchor);
      popup.remove();
      sidebarAnchor.remove();
    }
  });
});
