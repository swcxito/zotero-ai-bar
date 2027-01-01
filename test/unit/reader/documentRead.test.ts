// SPDX-License-Identifier: AGPL-3.0-only
import { assert } from 'chai';
import { readSchema, globalReadSchema, itemsSchema, globSchema, getFigureSchema } from '../../../src/utils/agentSchemas';
import { formatDocument } from '../../../src/utils/documentRead';
import { extractPDF } from '../../../src/utils/pdfText';
import { agentFigureSize, figureLabel, numberedFigures } from '../../../src/utils/pdfFigures';
import { splitToolPictures } from '../../../src/utils/toolPictures';

describe('Agent document targets', function () {
  it('rejects implicit reads, invalid ranges and obsolete arguments', function () {
    for (const value of [
      {},
      { itemId: 3 },
      { fullText: false },
      { contextLines: 2 },
      { figures: false },
      { lineRange: '1', figures: true },
      { pageRange: '1', lineRange: '1' },
      { pageRange: '1', fullText: true },
      { pageNumber: 1 },
      { pageRange: '1,,2' },
      { lineRange: '0' },
      { lineRange: '10-1' },
    ])
      assert.isFalse(readSchema.safeParse(value).success, JSON.stringify(value));
    assert.throws(() => readSchema.parse({}), /MISSING_READ_TARGET/);
    assert.isTrue(readSchema.safeParse({ fullText: true, figures: true }).success);
    assert.isFalse(globalReadSchema.safeParse({ fullText: true }).success);
    assert.isFalse(getFigureSchema.safeParse({ pageNumber: 1, index: 2 }).success);
    assert.isFalse(getFigureSchema.safeParse({ figureNumber: '1', quality: 'high' }).success);
    assert.isFalse(itemsSchema(true).safeParse({}).success);
    assert.isTrue(itemsSchema(true).safeParse({ itemIds: [3], limit: 100 }).success);
    assert.isFalse(itemsSchema().safeParse({ limit: 101 }).success);
    assert.isFalse(itemsSchema().safeParse({ itemIds: [3], source: 'selected' }).success);
    assert.equal(globSchema.parse({ query: 'q' }).limit, 50);
    assert.isTrue(globSchema.safeParse({ query: 'x', limit: 500, useRegex: true }).success);
    assert.isFalse(globSchema.safeParse({ query: 'x', limit: 501 }).success);
  });

  it('merges ranges, reports unavailable units and resumes disjoint requests', function () {
    const pages = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
    const output = formatDocument(pages, { pageRange: '5,1 - 2,2,8-9' }, 1000, true);
    assert.equal(output.text, '[Page 1]\nfirst\n\n[Page 2]\nsecond\n\n[Page 5]\nfifth');
    assert.include(output, { outOfBoundsPageRange: '8-9', returnedPageRange: '1-2,5' });
    const partial = formatDocument(pages, { pageRange: '1-2,5-6' }, 6, true);
    assert.include(partial, { truncated: true, remainingPageRange: '2,5-6' });
    assert.equal(
      formatDocument(pages, { lineRange: '3,5', contextLines: 1 }, 1000, true).text,
      '2 | second\n3 | third\n4 | fourth\n5 | fifth\n6 | sixth'
    );
  });

  it('reserves line caps for explicit line ranges', function () {
    const text = Array.from({ length: 5100 }, () => 'x'.repeat(55)).join('\n');
    const all = formatDocument([text], { fullText: true }, 150000, true);
    assert.equal(all.text, '[Page 1]\n' + text);
    assert.isFalse(all.truncated);
    const limited = formatDocument([text], { lineRange: '1-5100' }, 150000, true);
    assert.isAtMost(limited.text.length, 250000);
    assert.isTrue(limited.truncated);
  });

  it('resolves exact printed labels and cross-page panels, excluding tables', function () {
    for (const [source, expected] of [
      ['Fig. 2', '2'],
      ['圖十二', '12'],
      ['Figure 3(b)', '3b'],
      ['4–20', '4-20'],
      ['Figure A-3', 'A-3'],
      ['Supplementary Fig. S1', 'S1'],
      ['Extended Data 2', 'Extended Data 2'],
    ])
      assert.equal(figureLabel(source)?.number, expected);
    assert.isUndefined(figureLabel('Table 1'));
    const box = { left: 0, top: 0, right: 100, bottom: 50 };
    const rows = numberedFigures(
      new Map([
        [4, [{ ...box, panels: ['a'] }]],
        [
          5,
          [
            { ...box, panels: ['b'], caption: 'Figure 2 – Data' },
            { ...box, caption: 'Table 4' },
          ],
        ],
      ])
    );
    assert.lengthOf(rows, 1);
    assert.deepEqual(rows[0].pageNumbers, [4, 5]);
    assert.deepEqual(agentFigureSize({ ...box, pixels: [1042, 612] }), { width: 1042, height: 612 });
    assert.deepEqual(agentFigureSize({ ...box, pixels: [3000, 2000] }), { width: 1248, height: 832 });
    assert.deepEqual(agentFigureSize(box), { width: 1248, height: 624 });
    const split = splitToolPictures({
      images: [
        { pageNumber: 4, dataUrl: 'data:image/png;base64,AAAA' },
        { pageNumber: 5, dataUrl: 'data:image/png;base64,BBBB' },
      ],
    });
    assert.lengthOf(split.pictures, 2);
    assert.notInclude(JSON.stringify(split.rest), 'base64');
  });

  describe('Native PDF index coverage', function () {
    const scope = globalThis as any;
    const item = { id: 42 } as Zotero.Item;
    let old: any;
    let count: number;
    let rebuilds: number;

    beforeEach(function () {
      const pages = Array.from({ length: 249 }, (_, i) => 'page ' + (i + 1));
      old = scope.Zotero;
      count = 100;
      rebuilds = 0;
      scope.Zotero = {
        FullText: {
          getPages: async () => ({ indexedPages: count, total: 249 }),
          getItemCacheFile: () => ({ exists: () => true }),
          indexItems: async (ids: number[], options: unknown) => {
            assert.deepEqual(ids, [42]);
            assert.deepEqual(options, { complete: true });
            rebuilds++;
            count = 249;
          },
        },
        File: { getContentsAsync: async () => pages.slice(0, count).join('\f') },
        PDFWorker: { getFullText: async () => ({ text: pages.join('\f'), totalPages: 249, extractedPages: 249 }) },
      };
    });

    afterEach(function () {
      scope.Zotero = old;
    });

    it('coalesces full reads and verifies the native result before reuse', async function () {
      const results = await Promise.all([extractPDF(item, { reindex: true }), extractPDF(item, { reindex: true })]);
      for (const result of results) assert.equal(result.pages.at(-1), 'page 249');
      await extractPDF(item, { reindex: true });
      assert.equal(rebuilds, 1);
    });

    it('reads only missing pages for small requests and rebuilds for large gaps', async function () {
      const result = await extractPDF(item, {
        reindex: true,
        ranges: [
          [7, 7],
          [150, 150],
        ],
        readPages: async (id, ranges) => {
          assert.deepEqual(ranges, [[150, 150]]);
          const sparse = new Array<string>(249);
          sparse[149] = 'page 150';
          return { pages: sparse, totalPages: 249, failedPages: [] };
        },
      });
      assert.equal(result.pages[6], 'page 7');
      assert.equal(result.pages[149], 'page 150');
      assert.equal(rebuilds, 0);
      await extractPDF(item, { reindex: true, ranges: [[101, 110]] });
      assert.equal(rebuilds, 1);
    });

    it('falls back if indexItems silently skips the file or indexing is disabled', async function () {
      scope.Zotero.FullText.indexItems = async () => {
        rebuilds++;
      };
      assert.equal((await extractPDF(item, { reindex: true })).pages.length, 249);
      scope.Zotero.Prefs = { get: () => 0 };
      assert.equal((await extractPDF(item, { reindex: true })).pages.length, 249);
      assert.equal(rebuilds, 1);
    });

    it('skips queued native work once all of its waiters cancel', async function () {
      const controller = new AbortController();
      const indexed: number[] = [];
      let finish!: () => void;
      const blocked = new Promise<void>((resolve) => {
        finish = resolve;
      });
      scope.Zotero.FullText.indexItems = async ([id]: number[]) => {
        indexed.push(id);
        if (id === item.id) await blocked;
      };
      const first = extractPDF(item, { reindex: true });
      let queued!: () => void;
      const ready = new Promise<void>((resolve) => {
        queued = resolve;
      });
      const second = extractPDF({ id: 43 } as Zotero.Item, {
        signal: controller.signal,
        reindex: true,
        progress: () => queued(),
      }).catch((e) => e.name);
      await ready;
      controller.abort();
      finish();
      assert.equal(await second, 'AbortError');
      await first;
      await extractPDF({ id: 44 } as Zotero.Item, { reindex: true });
      assert.deepEqual(indexed, [42, 44]);
    });

    it('lets one waiter cancel without cancelling a shared index operation', async function () {
      const controller = new AbortController();
      let finish!: () => void;
      const started = new Promise<void>((resolve) => {
        scope.Zotero.FullText.indexItems = () =>
          new Promise<void>((done) => {
            resolve();
            finish = () => {
              count = 249;
              done();
            };
          });
      });
      const a = extractPDF(item, { reindex: true, signal: controller.signal }).catch((e) => e.name);
      const b = extractPDF(item, { reindex: true });
      await started;
      controller.abort();
      assert.equal(await a, 'AbortError');
      finish();
      assert.lengthOf((await b).pages, 249);
    });
  });
});
