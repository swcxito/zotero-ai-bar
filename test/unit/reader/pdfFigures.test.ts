// SPDX-License-Identifier: AGPL-3.0-only
import { assert } from 'chai';
import { figurePageOrder, findPdfFigures } from '../../../src/utils/pdfFigures';

const page = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
function text(str: string, x: number, y: number, width: number, size = 10, fontName?: string) {
  return fontName
    ? { str, transform: [size, 0, 0, size, x, y], width, height: size, fontName }
    : { str, transform: [size, 0, 0, size, x, y], width, height: size };
}
function rotatedText(str: string, x: number, y: number, width: number, size = 10, angleDeg = 90) {
  const rad = (angleDeg * Math.PI) / 180;
  const c = Math.cos(rad) * size;
  const s = Math.sin(rad) * size;
  return { str, transform: [c, s, -s, c, x, y], width, height: size };
}
function rectPaths5x(...rects: Array<[number, number, number, number, number?, string?]>) {
  const fnArray: number[] = [];
  const argsArray: any[] = [];
  for (const [x, y, w, h, paintOp = 20, strokeOrFillColor] of rects) {
    fnArray.push(10);
    argsArray.push([]);
    if (strokeOrFillColor) {
      fnArray.push(paintOp === 22 || paintOp === 23 ? 59 : 58);
      argsArray.push([strokeOrFillColor]);
    }
    fnArray.push(91);
    argsArray.push([paintOp, [null], [x, y, x + w, y + h]]);
    fnArray.push(11);
    argsArray.push([]);
  }
  return { fnArray, argsArray };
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

  it('extracts side-placed vector figures (left and right) and partitions stacked side captions', function () {
    // Two stacked figures on the left (y=520..640 and y=300..420) with right-side captions,
    // plus a third figure on the right (y=120..230) with a left-side caption.
    const ops = rectPaths5x([80, 520, 190, 120], [110, 550, 40, 40], [80, 300, 190, 120], [310, 120, 200, 110]);
    const result = findPdfFigures({
      ...page,
      operators: ops,
      text: [
        text('Figure 2.11', 310, 585, 55, 9, 'F_bold'),
        text('MOSFET symbol with', 370, 585, 100, 9, 'F_cap'),
        text('bulk terminal.', 310, 573, 70, 9, 'F_cap'),
        text('Figure 2.12', 310, 365, 55, 9, 'F_bold'),
        text('Equivalent small-signal', 370, 365, 110, 9, 'F_cap'),
        text('circuit model.', 310, 353, 70, 9, 'F_cap'),
        text('Figure 2.13', 80, 175, 55, 9, 'F_bold'),
        text('Right-hand vector', 140, 175, 95, 9, 'F_cap'),
        text('schematic.', 80, 163, 60, 9, 'F_cap'),
      ],
    });
    assert.deepEqual(
      result.map((f) => f.caption),
      [
        'Figure 2.11 MOSFET symbol with bulk terminal.',
        'Figure 2.12 Equivalent small-signal circuit model.',
        'Figure 2.13 Right-hand vector schematic.',
      ]
    );
    // Top-left figure: x=80..270, top=160..280; must not bleed into Figure 2.12 below.
    assert.closeTo(result[0].left, 80, 2);
    assert.closeTo(result[0].right, 270, 2);
    assert.isBelow(result[0].bottom, result[1].top);
    // Middle-left figure: x=80..270, top=380..500.
    assert.closeTo(result[1].left, 80, 2);
    assert.closeTo(result[1].right, 270, 2);
    // Bottom-right figure: x=310..510.
    assert.closeTo(result[2].left, 310, 2);
    assert.closeTo(result[2].right, 510, 2);
  });

  it('assembles multi-row and horizontally wide disconnected vector subfigures under a short centered caption', function () {
    // Top row: two separated panels (x=70..230 and x=340..510) at y=580..680 (page top=120..220)
    // Bottom row: two panels (x=80..240 and x=330..500) at y=430..520 (page top=280..370)
    // Short centered caption at x=220..360, y=400 (page top=390..400).
    const ops = rectPaths5x([70, 580, 160, 100], [340, 580, 170, 100], [80, 430, 160, 90], [330, 430, 170, 90]);
    const result = findPdfFigures({
      ...page,
      operators: ops,
      text: [
        text('(a)', 145, 560, 14, 9),
        text('(b)', 420, 560, 14, 9),
        text('(c)', 155, 416, 14, 9),
        text('(d)', 410, 416, 14, 9),
        text('Figure 2.6', 220, 396, 48, 9, 'F_bold'),
        text('Four-panel circuit.', 272, 396, 90, 9, 'F_cap'),
      ],
    });
    assert.lengthOf(result, 1);
    assert.equal(result[0].caption, 'Figure 2.6 Four-panel circuit.');
    assert.isAtMost(result[0].left, 72);
    assert.isAtLeast(result[0].right, 508);
    assert.isAtMost(result[0].top, 122);
    assert.isAtLeast(result[0].bottom, 370);
    assert.deepEqual(result[0].panels, ['a', 'b', 'c', 'd']);
  });

  it('handles PDF.js 4.x Bezier constructPath with empty minMax, PDF.js 5.x clip clamping, and white background fills', function () {
    // 1) PDF.js 4.x constructPath (fn=91, args=[subOps, coords, [0,0,0,0]], followed by stroke=20):
    //    cubic curve arching from (100, 560) up to ~y=680 and ending at (300, 560).
    // 2) White background fill (59 with '#ffffff' + 91 fill=22) covering the entire page — must be ignored.
    // 3) PDF.js 5.x clipped path: clip rect [100, 320, 260, 420], stroked path [0, 200, 600, 500] — must clamp to clip rect.
    const operators = {
      fnArray: [
        10,
        59,
        91,
        11, // white page background in PDF.js 5.x format
        10,
        91,
        20,
        11, // PDF.js 4.x cubic Bezier stroke with empty minMax
        10,
        91,
        91,
        11, // PDF.js 5.x clip (op=29) + huge stroke (op=20)
      ],
      argsArray: [
        [],
        ['#ffffff'],
        [22, [null], [0, 0, 600, 800]],
        [],
        [],
        [
          [13, 15],
          [100, 560, 150, 720, 250, 720, 300, 560],
          [0, 0, 0, 0],
        ],
        [],
        [],
        [],
        [29, [null], [100, 320, 260, 420]],
        [20, [null], [0, 200, 600, 500]],
        [],
      ],
    };
    const result = findPdfFigures({
      ...page,
      operators,
      text: [text('Figure 1. Bezier curve with zero minMax.', 100, 536, 200, 9), text('Figure 2. Clipped vector region.', 100, 298, 170, 9)],
    });
    assert.deepEqual(
      result.map((f) => f.caption),
      ['Figure 1. Bezier curve with zero minMax.', 'Figure 2. Clipped vector region.']
    );
    // Cubic Bezier y(0.5) = 0.125*560 + 0.375*720 + 0.375*720 + 0.125*560 = 680 -> page top = 800 - 680 = 120.
    assert.closeTo(result[0].top, 120, 2);
    assert.closeTo(result[0].bottom, 240, 2);
    assert.closeTo(result[0].left, 100, 2);
    assert.closeTo(result[0].right, 300, 2);
    // Clipped PDF.js 5.x region: [100, 380, 260, 480] in top-down coordinates.
    assert.closeTo(result[1].left, 100, 2);
    assert.closeTo(result[1].right, 260, 2);
    assert.closeTo(result[1].top, 380, 2);
    assert.closeTo(result[1].bottom, 480, 2);
  });

  it('absorbs rotated y-axis labels into figures while ignoring outer-margin rotated download watermarks', function () {
    const ops = rectPaths5x([140, 460, 240, 150]);
    const result = findPdfFigures({
      ...page,
      operators: ops,
      text: [
        rotatedText('Output Voltage (V)', 124, 505, 85, 9, 90),
        rotatedText('Authorized licensed use limited to University Library downloaded on 2026', 14, 150, 380, 8, 90),
        text('Figure 4.10 Transfer characteristic.', 140, 438, 190, 9),
      ],
    });
    assert.lengthOf(result, 1);
    assert.equal(result[0].caption, 'Figure 4.10 Transfer characteristic.');
    // Absorbed rotated y-axis label at x ~ 115..124, but NOT the outer-margin watermark at x ~ 6..14.
    assert.isBelow(result[0].left, 126);
    assert.isAbove(result[0].left, 60);
    assert.isAtLeast(result[0].right, 378);
  });

  it('rejects wrapped/adverb/Chinese prose references while preserving capitalized noun titles, bare labels and wide-spaced IEEE captions', function () {
    const ops = rectPaths5x([100, 620, 220, 90], [100, 440, 220, 90], [100, 260, 220, 90]);
    const result = findPdfFigures({
      ...page,
      operators: ops,
      text: [
        // 1) Valid capitalized noun title ("Use of ..." must NOT be rejected by lowercase verb "uses")
        text('Figure 16.59 Use of a PLL to synthesize clocks.', 100, 600, 230, 9, 'F_cap'),
        // Wrapped mid-paragraph prose reference right below (must be rejected)
        text('Consider the circuit topology previously introduced in', 60, 575, 420, 10, 'F_body'),
        text('Fig. 16.11. For example, we observe that the gain drops rapidly.', 60, 563, 440, 10, 'F_body'),
        text('Figure 16.51 conceptually summarizes the phase noise trade-offs.', 60, 551, 440, 10, 'F_body'),
        // 2) Valid bare label
        text('Figure 2.14', 100, 420, 52, 9, 'F_bold'),
        // Comma reference + Chinese prose reference (both must be rejected)
        text('Fig. 2.41(a), where the channel length modulation becomes dominant.', 60, 395, 450, 10, 'F_body'),
        text('图1(c)和图1(d)展示了不同结构在调制带宽上的显著提升。', 60, 383, 420, 10, 'F_body'),
        // 3) Wide quad-spaced IEEE caption ("Fig. 3." followed by a 16pt gap before "(a)...")
        text('Fig. 3.', 100, 240, 28, 9, 'F_bold'),
        text('(a) Measured I-V curve and (b) optical power.', 144, 240, 210, 9, 'F_cap'),
      ],
    });
    assert.deepEqual(
      result.map((f) => f.caption),
      ['Figure 16.59 Use of a PLL to synthesize clocks.', 'Figure 2.14', 'Fig. 3. (a) Measured I-V curve and (b) optical power.']
    );
  });

  it('isolates figures from pure-text tables above, excludes overlapping margin sidebars, and keeps substrate rules above captions', function () {
    // Top: pure-text Table 4 (top rule y=740, header y=724, rows y=708/692, bottom rule y=680)
    // Middle: Figure 1 vector diagram (y=480..620) with a horizontal substrate line at y=482 just above caption at y=462
    // Bottom-right: shaded margin sidebar callout (y=260..420, x=420..560) strictly BELOW Figure 1 (must NOT clip Figure 1's right side)
    // Side-overlapping shaded callout next to Figure 2 (y=120..240, x=430..560) overlapping Figure 2 (x=80..360) vertically (must be clipped out).
    const ops = rectPaths5x(
      // Table 4 horizontal rules
      [60, 740, 480, 1],
      [60, 680, 480, 1],
      // Figure 1 diagram extending from x=80 to x=510 (wide) + substrate rule at y=482
      [80, 505, 430, 110],
      [100, 482, 380, 1],
      // Shaded sidebar strictly below Figure 1 (y=260..420, x=420..560)
      [420, 260, 140, 160, 22, '#e6eef5'],
      // Figure 2 diagram (x=80..360, y=120..220) + overlapping shaded sidebar (x=420..560, y=110..235)
      [80, 120, 280, 100],
      [420, 110, 140, 125, 22, '#e6eef5']
    );
    const result = findPdfFigures({
      ...page,
      operators: ops,
      text: [
        text('Table 4. Comparison of performance metrics.', 60, 748, 240, 9, 'F_bold'),
        text('Method   Gain   Bandwidth   Power', 70, 724, 300, 9, 'F_body'),
        text('Ref [1]  20 dB  1.2 GHz     10 mW', 70, 708, 300, 9, 'F_body'),
        text('Ours     28 dB  2.5 GHz     8 mW', 70, 692, 300, 9, 'F_body'),
        text('p-substrate', 250, 486, 55, 8, 'F_body'),
        text('Figure 1. Wide device cross-section.', 100, 460, 190, 9, 'F_bold'),
        // Sidebar 1 text (below Figure 1)
        text('Design note:', 430, 400, 80, 8, 'F_side'),
        text('Always verify biasing', 430, 388, 110, 8, 'F_side'),
        text('across process corners', 430, 376, 110, 8, 'F_side'),
        text('and temperature range', 430, 364, 110, 8, 'F_side'),
        text('before tape-out.', 430, 352, 90, 8, 'F_side'),
        // Sidebar 2 text (same row as Figure 2)
        text('Margin callout:', 430, 215, 90, 8, 'F_side'),
        text('This shaded box sits', 430, 203, 110, 8, 'F_side'),
        text('beside the schematic', 430, 191, 110, 8, 'F_side'),
        text('and must be excluded', 430, 179, 110, 8, 'F_side'),
        text('from the figure crop.', 430, 167, 110, 8, 'F_side'),
        text('Figure 2. Core amplifier stage.', 80, 96, 170, 9, 'F_bold'),
      ],
    });
    const fig1 = result.find((f) => f.caption === 'Figure 1. Wide device cross-section.');
    const fig2 = result.find((f) => f.caption === 'Figure 2. Core amplifier stage.');
    assert.exists(fig1);
    assert.exists(fig2);
    // Figure 1 must stay below Table 4's bottom rule (page top = 800 - 680 = 120)
    assert.isAtLeast(fig1!.top, 120);
    // Figure 1 must keep its full width (x=80..510) unclipped by Sidebar 1 below it, and include the substrate rule (y=482 -> bottom=318)
    assert.isAtLeast(fig1!.right, 508);
    assert.isAtLeast(fig1!.bottom, 317);
    // Figure 2 must NOT absorb Sidebar 2 (left=420)
    assert.isBelow(fig2!.right, 415);
  });

  it('prevents sidebars from forcing false two-column splits, protects circuit rails/labels below equations, and blocks heading banners', function () {
    // 1) Top figure (x=80..360, y=540..660) with a horizontal V_DD supply rail at y=650 connected to vertical wires
    //    sitting below an equation (7.112) at y=682..692 and prose line at y=706, plus a shaded margin sidebar
    //    at x=395..545 (must NOT trigger a false 2-column split at x=350 clipping the figure's right side at x=360!).
    // 2) Bottom side-captioned figure (x=80..270, y=260..380) sitting above a filled dark "Problems" section banner
    //    at x=70..490, y=215..233 (banner must be blocked as a heading barrier, NOT absorbed into the figure).
    const ops = rectPaths5x(
      // Shaded margin sidebar on the right (x=395..545, y=490..720)
      [395, 490, 150, 230, 22, '#e8edf2'],
      // Top figure: wide V_DD horizontal rail (y=650, width=280) + vertical circuit wires directly connected to it
      [80, 650, 280, 0.8],
      [120, 560, 1, 90],
      [220, 560, 1, 90],
      [320, 560, 1, 90],
      // Bottom side-captioned figure (x=80..270, y=260..380)
      [80, 260, 190, 120],
      // Filled dark "Problems" section banner below it (x=70..490, y=215..233)
      [70, 215, 420, 18, 22, '#808080']
    );
    const result = findPdfFigures({
      ...page,
      operators: ops,
      text: [
        // Body prose + displayed equation above top figure
        text('Consider the small-signal noise performance of the stage below:', 70, 708, 300, 10, 'F_body'),
        text('V_n = 4kT (g_m + 1/R_D)', 170, 682, 120, 10, 'F_body'),
        text('(7.112)', 340, 682, 32, 10, 'F_body'),
        // V_DD label sitting directly on top of the rail at y=652..661 (19pt below equation) + right-edge label V_in at x=345..365
        text('V_DD', 210, 653, 20, 9, 'F_fig'),
        text('V_in', 345, 575, 20, 9, 'F_fig'),
        text('Figure 7.52 Circuit with top supply rail.', 100, 534, 180, 9, 'F_bold'),
        // Shaded sidebar prose lines (would trigger a false 2-col split if not excluded)
        text('Design note on scaling:', 405, 700, 125, 8, 'F_side'),
        text('For W/L = 2um/40nm,', 405, 688, 125, 8, 'F_side'),
        text('the output swing drops', 405, 676, 125, 8, 'F_side'),
        text('as channel length shrinks', 405, 664, 125, 8, 'F_side'),
        text('below 100 nanometers.', 405, 652, 125, 8, 'F_side'),
        text('Verify across corners.', 405, 640, 125, 8, 'F_side'),
        // Side-captioned figure + Problems banner below
        text('Figure 17.18 Process corners.', 295, 315, 130, 9, 'F_bold'),
        text('Problems', 76, 219, 64, 13.5, 'F_head'),
        text('17.1. Explain what happens when oxide thickness scales down.', 70, 196, 360, 9, 'F_body'),
      ],
    });
    const fig1 = result.find((f) => f.caption === 'Figure 7.52 Circuit with top supply rail.');
    const fig2 = result.find((f) => f.caption === 'Figure 17.18 Process corners.');
    assert.exists(fig1);
    assert.exists(fig2);
    // Top figure keeps V_DD (top = 800 - 662 = 138) and full right V_in (right = 365) without sidebar bleed (left = 395)
    assert.isAtMost(fig1!.top, 140);
    assert.isAtLeast(fig1!.right, 364);
    assert.isBelow(fig1!.right, 392);
    // Bottom figure stops cleanly above the "Problems" banner (top = 800 - 233 = 567)
    assert.isBelow(fig2!.bottom, 555);
  });
});
