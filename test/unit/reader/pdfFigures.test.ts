// SPDX-License-Identifier: AGPL-3.0-only
import { assert } from 'chai';
import { figurePageOrder, findPdfFigures } from '../../../src/utils/pdfFigures';

const page = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
function text(str: string, x: number, y: number, width: number, size = 10) {
  return { str, transform: [size, 0, 0, size, x, y], width, height: size };
}
function images(...boxes: number[][]) {
  return {
    fnArray: boxes.flatMap(() => [10, 12, 85, 11]),
    argsArray: boxes.flatMap(([x, y, w, h]) => [[], [w, 0, 0, h, x, y], [], []]),
  };
}

describe('PDF figure layout', function () {
  it('keeps aligned columns separate, including wrapped Chinese and split English captions', function () {
    const result = findPdfFigures({
      ...page,
      operators: images([40, 560, 240, 150], [320, 560, 240, 150]),
      text: [
        text('图 1：样本的', 40, 540, 225),
        text('统计结果。', 40, 528, 50),
        text('Fig.', 320, 540, 16),
        text('S2. A long de-', 339, 540, 196),
        text('scription.', 320, 528, 65),
        text('正文', 40, 493, 210),
        text('Body text', 320, 512, 210, 12),
      ],
    });
    assert.deepEqual(
      result.map((f) => f.caption),
      ['图 1：样本的统计结果。', 'Fig. S2. A long description.']
    );
  });

  it('supports nested transformed forms, rotated images, and inline images without captions', function () {
    const result = findPdfFigures({
      ...page,
      text: [],
      operators: {
        fnArray: [74, 12, 86, 75, 12, 85],
        argsArray: [[[2, 0, 0, 2, 50, 100]], [0, 60, -40, 0, 60, 55], [], [], [200, 0, 0, 100, 50, 500], []],
      },
    });
    assert.deepEqual(result, [
      { left: 50, top: 200, right: 250, bottom: 300 },
      { left: 90, top: 470, right: 170, bottom: 590 },
    ]);
  });

  it('ignores page backgrounds, small decorations, repeated overlays and prose references', function () {
    const result = findPdfFigures({
      ...page,
      operators: images([0, 0, 600, 800], [5, 760, 15, 15], [55, 500, 220, 180], [55, 500, 220, 180]),
      text: [text('Figure 7 shows the results.', 55, 480, 200)],
    });
    assert.deepEqual(result, [{ left: 55, top: 120, right: 275, bottom: 300 }]);
  });

  it('groups adjacent panels that share a caption and preserves a separate unlabelled image below', function () {
    const result = findPdfFigures({
      ...page,
      operators: images([40, 560, 245, 150], [295, 560, 245, 150], [40, 345, 235, 170]),
      text: [text('Figure 3. Panels a and b', 40, 540, 480)],
    });
    assert.deepEqual(result, [
      { left: 40, top: 90, right: 540, bottom: 240, caption: 'Figure 3. Panels a and b' },
      { left: 40, top: 285, right: 275, bottom: 455 },
    ]);
  });

  it('matches a caption printed above the figure', function () {
    const [figure] = findPdfFigures({ ...page, operators: images([40, 480, 350, 220]), text: [text('圖 2：測試', 45, 719, 120)] });
    assert.equal(figure.caption, '圖 2：測試');
  });

  it('keeps three stacked top captions in order even when the next caption is closer', function () {
    const result = findPdfFigures({
      ...page,
      operators: images([40, 560, 230, 120], [40, 400, 230, 120], [40, 240, 230, 120]),
      text: [
        text('Figure 1. First', 40, 700, 150),
        text('Fig. 2. Second', 40, 546, 150),
        text('continued.', 40, 534, 100),
        text('图 3：第三张', 40, 386, 120),
      ],
    });
    assert.deepEqual(
      result.map((figure) => figure.caption),
      ['Figure 1. First', 'Fig. 2. Second continued.', '图 3：第三张']
    );
  });

  it('allows opposite caption placement in adjacent columns', function () {
    const result = findPdfFigures({
      ...page,
      operators: images([40, 560, 230, 120], [325, 560, 230, 120], [40, 400, 230, 120], [325, 400, 230, 120]),
      text: [
        text('Fig. 1. First', 40, 695, 150),
        text('Fig. 2. Second', 40, 545, 150),
        text('Fig. 3. Third', 325, 545, 150),
        text('Fig. 4. Fourth', 325, 385, 150),
      ],
    });
    assert.deepEqual(
      result.map((figure) => figure.caption),
      ['Fig. 1. First', 'Fig. 3. Third', 'Fig. 2. Second', 'Fig. 4. Fourth']
    );
  });

  it('keeps a short left-aligned caption with the centered plot above it', function () {
    const result = findPdfFigures({
      ...page,
      operators: images([129, 560, 336, 180], [117, 280, 360, 258]),
      text: [text('Fig. 22. Circuit', 40, 548, 142, 8), text('Fig. 23. Waveforms', 40, 268, 510, 8)],
    });
    assert.deepEqual(
      result.map((figure) => figure.caption),
      ['Fig. 22. Circuit', 'Fig. 23. Waveforms']
    );
  });

  it('pairs split Roman table headings with the raster below, even when closer to the preceding image', function () {
    const result = findPdfFigures({
      ...page,
      operators: images([40, 620, 240, 100], [40, 450, 240, 130], [40, 260, 240, 150]),
      text: [
        text('TABLE', 143, 608, 24, 8),
        text('II', 170, 608, 7, 8),
        text('MEASURED PULSE RESPONSES', 65, 599, 190, 8),
        text('TABLE III', 142, 438, 36, 8),
        text('PERFORMANCE COMPARISON', 60, 429, 200, 8),
        text('WITH PRIOR WORK', 90, 420, 140, 8),
        text('Table II summarizes the measurements.', 320, 608, 245, 8),
      ],
    });
    assert.deepEqual(
      result.map((f) => f.caption),
      [undefined, 'TABLE II MEASURED PULSE RESPONSES', 'TABLE III PERFORMANCE COMPARISON WITH PRIOR WORK']
    );
    assert.equal(result[1].bottom, 350, 'the next table number is outside this crop');
  });

  it('recognizes numbered table captions above or below and rejects references in prose', function () {
    const result = findPdfFigures({
      ...page,
      operators: images([40, 520, 230, 120], [325, 520, 230, 120], [40, 260, 230, 120], [325, 260, 230, 120]),
      text: [
        text('表 2：测试结果', 90, 650, 130),
        text('Table S3. Measurements', 345, 500, 190),
        text('Table IV lists the results.', 40, 390, 200),
        text('表三中列出了全部结果。', 325, 390, 200),
      ],
    });
    assert.deepEqual(
      result.map((f) => f.caption),
      ['表 2：测试结果', 'Table S3. Measurements', undefined, undefined]
    );
  });

  it('walks both ways from the current page, including the first and last page exactly once', function () {
    assert.deepEqual([...figurePageOrder(3, 6)], [3, 2, 4, 1, 5, 6]);
    assert.deepEqual([...figurePageOrder(1, 3)], [1, 2, 3]);
    assert.deepEqual([...figurePageOrder(3, 3)], [3, 2, 1]);
    assert.deepEqual([...figurePageOrder(1, 1)], [1]);
  });

  it('flags author portraits, institutional logos and first-page journal covers without discarding them', function () {
    const result = findPdfFigures({
      ...page,
      pageNumber: 1,
      totalPages: 12,
      operators: images([40, 410, 155, 225], [300, 350, 95, 90], [40, 155, 78, 98], [250, 105, 235, 120]),
      text: [text('Journal of Materials', 40, 646, 190), text('大学研究院', 410, 390, 89), text('Author biography', 130, 222, 122)],
    });
    assert.deepEqual(
      result.map((f) => !!f.filtered),
      [true, true, true, false]
    );
  });

  it('retains captioned small figures in page margins and normal images without captions', function () {
    const result = findPdfFigures({
      ...page,
      pageNumber: 10,
      totalPages: 10,
      operators: images([50, 695, 82, 85], [60, 330, 250, 180], [40, 115, 80, 100]),
      text: [text('图 1：校徽识别', 50, 679, 110)],
    });
    assert.deepEqual(
      result.map((f) => !!f.filtered),
      [false, false, true]
    );
  });

  it('filters large portrait columns on narrow journal pages without suppressing body figures of the same dimensions', function () {
    const narrow = { width: 439, height: 666, transform: [1, 0, 0, -1, 0, 666], totalPages: 29 };
    const positions = [143, 309, 470];
    const portraitRows = positions.map((y) => [47, 666 - y - 142, 108, 142]);
    const descriptions = positions.flatMap((top, i) => [
      text(i === 0 ? 'Assistant Professor' : 'Background and experience', 166, 666 - top - 9, 208),
      text('First line in the adjacent paragraph', 166, 666 - top - 20, 210),
      text('Next line in the adjacent paragraph', 166, 666 - top - 31, 212),
    ]);
    const result = findPdfFigures({ ...narrow, pageNumber: 29, operators: images(...portraitRows), text: descriptions });
    assert.deepEqual(
      result.map((f) => f.filtered),
      [true, true, true]
    );
    const body = findPdfFigures({ ...narrow, pageNumber: 8, operators: images(...portraitRows), text: descriptions });
    assert.deepEqual(
      body.map((f) => !!f.filtered),
      [true, false, false]
    );
    const plain = findPdfFigures({ ...narrow, pageNumber: 29, operators: images(...portraitRows), text: [] });
    assert.isFalse(plain.some((f) => f.filtered));
  });
});
