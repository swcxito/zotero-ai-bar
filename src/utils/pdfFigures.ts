// SPDX-License-Identifier: AGPL-3.0-only
/** All geometry uses the rotated PDF.js viewport at scale 1, with y increasing downwards. */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface TextStyle {
  fontFamily?: string;
  ascent?: number;
  descent?: number;
  vertical?: boolean;
}
interface TextRun extends Box {
  text: string;
  size: number;
  fontName?: string;
}
interface Line extends Box {
  text: string;
  size: number;
  fontName?: string;
  prefixFont?: string;
  restFont?: string;
  leadFontChanged?: boolean;
  prefixRight?: number;
}
interface RotatedText extends Box {
  text: string;
  size: number;
}
interface ImageBox extends Box {
  pixels?: [number, number];
}
export interface FigureRegion extends Box {
  filtered?: boolean;
  pixels?: [number, number];
  panels?: string[];
  caption?: string;
}
interface TextItem {
  transform: number[];
  width: number;
  height: number;
  str: string;
  fontName?: string;
  hasEOL?: boolean;
  dir?: string;
}
interface PageLayout {
  pageNumber?: number;
  totalPages?: number;
  width: number;
  height: number;
  transform: number[];
  text: TextItem[];
  styles?: Record<string, TextStyle>;
  operators: { fnArray: number[]; argsArray: any[][] };
}

// PDF.js OPS values shared by the Zotero 7–10 readers (PDF.js 4.x and 5.x).
const enum Op {
  SetLineWidth = 2,
  SetGState = 9,
  Save = 10,
  Restore = 11,
  Transform = 12,
  MoveTo = 13,
  LineTo = 14,
  CurveTo = 15,
  CurveTo2 = 16,
  CurveTo3 = 17,
  ClosePath = 18,
  Rectangle = 19,
  Stroke = 20,
  CloseStroke = 21,
  Fill = 22,
  EoFill = 23,
  FillStroke = 24,
  EoFillStroke = 25,
  CloseFillStroke = 26,
  CloseEOFillStroke = 27,
  EndPath = 28,
  Clip = 29,
  EoClip = 30,
  SetStrokeColor = 52,
  SetStrokeColorN = 53,
  SetFillColor = 54,
  SetFillColorN = 55,
  SetStrokeGray = 56,
  SetFillGray = 57,
  SetStrokeRGBColor = 58,
  SetFillRGBColor = 59,
  SetStrokeCMYKColor = 60,
  SetFillCMYKColor = 61,
  ShadingFill = 62,
  FormBegin = 74,
  FormEnd = 75,
  Mask = 83,
  MaskGroup = 84,
  Image = 85,
  Inline = 86,
  InlineGroup = 87,
  Repeat = 88,
  MaskRepeat = 89,
  Path = 91,
  SetStrokeTransparent = 92,
  SetFillTransparent = 93,
}

const safeBoundsMap = new WeakMap<FigureRegion, Box>();

/** Safe barrier-free expansion corridor for render-based crop refinement. */
export function figureSafeBounds(region: FigureRegion): Box | undefined {
  return safeBoundsMap.get(region);
}

function multiply(m1: number[], m2: number[]) {
  const a = m1[0],
    b = m1[1],
    c = m1[2],
    d = m1[3],
    e = m1[4],
    f = m1[5];
  const g = m2[0],
    h = m2[1],
    i = m2[2],
    j = m2[3],
    k = m2[4],
    l = m2[5];
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function bounds(m: number[], r: number[]): Box {
  const a = m[0],
    b = m[1],
    c = m[2],
    d = m[3],
    e = m[4],
    f = m[5];
  const x = r[0],
    y = r[1],
    u = r[2],
    v = r[3];
  const ax = a * x,
    au = a * u;
  const bx = b * x,
    bu = b * u;
  const cy = c * y,
    cv = c * v;
  const dy = d * y,
    dv = d * v;
  return {
    left: e + (ax < au ? ax : au) + (cy < cv ? cy : cv),
    right: e + (ax > au ? ax : au) + (cy > cv ? cy : cv),
    top: f + (bx < bu ? bx : bu) + (dy < dv ? dy : dv),
    bottom: f + (bx > bu ? bx : bu) + (dy > dv ? dy : dv),
  };
}

const width = (b: { left: number; right: number }) => b.right - b.left;
const height = (b: { top: number; bottom: number }) => b.bottom - b.top;
const overlapX = (a: { left: number; right: number }, b: { left: number; right: number }) => Math.min(a.right, b.right) - Math.max(a.left, b.left);
const overlapY = (a: { top: number; bottom: number }, b: { top: number; bottom: number }) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
const union = (a: Box, b: Box): Box => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
});
function intersect(a: Box, b: Box): Box | null {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right);
  const bottom = Math.min(a.bottom, b.bottom);
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}
function clampBox(b: Box, limit: Box): Box {
  return {
    left: Math.max(limit.left, b.left),
    top: Math.max(limit.top, b.top),
    right: Math.min(limit.right, b.right),
    bottom: Math.min(limit.bottom, b.bottom),
  };
}
const byPosition = (a: Box, b: Box) => a.top - b.top || a.left - b.left;
function joinText(a: string, b: string) {
  if (/[a-z]-$/i.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  return a + (/[\u3400-\u9fff]$/.test(a) || /^[\u3400-\u9fff，。、：；]/.test(b) ? '' : ' ') + b;
}

const bareLabelPrefix =
  /^(?:(?:supplementary|extended\s+data)\s+)?(?:fig(?:ure)?\.?|tab(?:le)?\.?|[图圖表])(?:\s*(?:[a-z][-–.]?\d+(?:[.\-–]\d+)*|\d+(?:[.\-–]\d+)*|[ivxlcdm]+|[一二三四五六七八九十]+)(?:[a-z]|\([a-z]\))?\.?[:：—–-]?)?$/i;
const bareWordPrefix = /^(?:(?:supplementary|extended\s+data)\s+)?(?:fig(?:ure)?\.?|tab(?:le)?\.?|[图圖表])$/i;
const startsWithLabelNumber = /^(?:[a-z][-–.]?\d+(?:[.\-–]\d+)*|\d+(?:[.\-–]\d+)*|[ivxlcdm]+|[一二三四五六七八九十]+)(?![a-z0-9])/i;

// PDF.js can split even the prefix "Fig. 1" across several font runs, and IEEE/textbook
// captions often insert a wide em/quad space between "Fig. 3." and the caption text.
// Preserve rotated text separately so axis labels and rotated figure annotations are kept.
function extractText(page: PageLayout): { lines: Line[]; rotated: RotatedText[] } {
  const runs: TextRun[] = [];
  const rotated: RotatedText[] = [];
  const pt = page.transform;
  const pageTransform = [pt[0], pt[1], pt[2], pt[3], pt[4], pt[5]];
  const pageScale = Math.hypot(pageTransform[0], pageTransform[1]) || 1;
  const textItems = page.text;
  for (let idx = 0, n = textItems.length; idx < n; idx++) {
    const item = textItems[idx];
    const rawStr = item.str;
    if (!rawStr) continue;
    const text = rawStr.trim();
    if (!text) continue;
    const it = item.transform;
    const a = pageTransform[0] * it[0] + pageTransform[2] * it[1];
    const b = pageTransform[1] * it[0] + pageTransform[3] * it[1];
    const c = pageTransform[0] * it[2] + pageTransform[2] * it[3];
    const d = pageTransform[1] * it[2] + pageTransform[3] * it[3];
    const x = pageTransform[0] * it[4] + pageTransform[2] * it[5] + pageTransform[4];
    const y = pageTransform[1] * it[4] + pageTransform[3] * it[5] + pageTransform[5];
    const size = Math.hypot(c, d) || Math.hypot(a, b) || item.height * pageScale;
    if (!(size > 0)) continue;
    if (a > 0 && Math.abs(b) <= a * 0.2) {
      const w = Math.max(0, item.width * pageScale);
      runs.push({
        text,
        size,
        fontName: item.fontName,
        left: x,
        right: x + w,
        top: y - size,
        bottom: y,
      });
    } else {
      const ab = Math.hypot(a, b) || 1;
      const adv = Math.max(0, (item.width || 0) * pageScale);
      const dx = (a / ab) * adv;
      const dy = (b / ab) * adv;
      const xs = [x, x + dx, x + c, x + dx + c, x - c * 0.2, x + dx - c * 0.2];
      const ys = [y, y + dy, y + d, y + dy + d, y - d * 0.2, y + dy - d * 0.2];
      const box: RotatedText = {
        text,
        size,
        left: Math.max(0, Math.min(...xs)),
        right: Math.min(page.width, Math.max(...xs)),
        top: Math.max(0, Math.min(...ys)),
        bottom: Math.min(page.height, Math.max(...ys)),
      };
      if (box.right > box.left && box.bottom > box.top) rotated.push(box);
    }
  }
  runs.sort((a, b) => a.bottom - b.bottom || a.left - b.left);
  const rawLines: { runs: TextRun[]; bottom: number; size: number }[] = [];
  for (let i = 0; i < runs.length; ) {
    const start = i++;
    const baseBottom = runs[start].bottom;
    const baseSize = runs[start].size;
    while (i < runs.length && runs[i].bottom - baseBottom < Math.max(1.5, baseSize * 0.28)) i++;
    const group = runs.slice(start, i).sort((a, b) => a.left - b.left);
    let current: TextRun[] = [];
    for (const run of group) {
      const prev = current.at(-1);
      if (!prev) {
        current = [run];
        continue;
      }
      const gap = run.left - prev.right;
      const curText = current
        .map((r) => r.text)
        .join(' ')
        .trim();
      const maxNormalGap = Math.max(8, prev.size * 1.15);
      const canPrefixJoin =
        gap >= 0 &&
        bareLabelPrefix.test(curText) &&
        Math.abs(run.size - prev.size) <= Math.max(2, prev.size * 0.35) &&
        (bareWordPrefix.test(curText)
          ? gap < Math.max(18, prev.size * 2.4) && startsWithLabelNumber.test(run.text)
          : gap < Math.max(16, prev.size * 2.1));
      if (gap < maxNormalGap || canPrefixJoin) {
        current.push(run);
      } else {
        rawLines.push({ runs: current, bottom: baseBottom, size: Math.max(...current.map((r) => r.size)) });
        current = [run];
      }
    }
    if (current.length) rawLines.push({ runs: current, bottom: baseBottom, size: Math.max(...current.map((r) => r.size)) });
  }

  // Merge small subscript/superscript runs back into their host line so mathematical
  // expressions like V_DS or CO_2 stay intact instead of splitting captions or paragraphs.
  const absorbed = new Set<number>();
  for (let i = 0; i < rawLines.length; i++) {
    const sub = rawLines[i];
    if (sub.runs.length > 2) continue;
    const subText = sub.runs.map((r) => r.text).join('');
    if (subText.length > 6) continue;
    const subLeft = Math.min(...sub.runs.map((r) => r.left));
    const subRight = Math.max(...sub.runs.map((r) => r.right));
    const subTop = Math.min(...sub.runs.map((r) => r.top));
    const subBottom = Math.max(...sub.runs.map((r) => r.bottom));
    let hostIdx = -1;
    let bestDist = Infinity;
    for (let j = Math.max(0, i - 4); j < Math.min(rawLines.length, i + 5); j++) {
      if (j === i || absorbed.has(j)) continue;
      const host = rawLines[j];
      if (sub.size >= host.size * 0.85) continue;
      const hLeft = Math.min(...host.runs.map((r) => r.left));
      const hRight = Math.max(...host.runs.map((r) => r.right));
      const hTop = Math.min(...host.runs.map((r) => r.top));
      const hBottom = Math.max(...host.runs.map((r) => r.bottom));
      if (subBottom < hTop - host.size * 0.25 || subTop > hBottom + host.size * 0.35) continue;
      const hGap = Math.max(hLeft - subRight, subLeft - hRight, 0);
      if (hGap > host.size * 0.35) continue;
      const dist = hGap + Math.abs((subTop + subBottom) / 2 - (hTop + hBottom) / 2);
      if (dist < bestDist) {
        bestDist = dist;
        hostIdx = j;
      }
    }
    if (hostIdx !== -1) {
      rawLines[hostIdx].runs.push(...sub.runs);
      rawLines[hostIdx].runs.sort((a, b) => a.left - b.left);
      absorbed.add(i);
    }
  }

  const lines: Line[] = [];
  for (let i = 0; i < rawLines.length; i++) {
    if (absorbed.has(i)) continue;
    const lineRuns = rawLines[i].runs;
    let text = lineRuns[0].text;
    let left = lineRuns[0].left;
    let right = lineRuns[0].right;
    let top = lineRuns[0].top;
    let bottom = lineRuns[0].bottom;
    const size = Math.max(...lineRuns.map((r) => r.size));
    for (let j = 1; j < lineRuns.length; j++) {
      const prev = lineRuns[j - 1];
      const run = lineRuns[j];
      const gap = run.left - prev.right;
      text = gap < Math.min(prev.size, run.size) * 0.13 ? text + run.text : joinText(text, run.text);
      left = Math.min(left, run.left);
      right = Math.max(right, run.right);
      top = Math.min(top, run.top);
      bottom = Math.max(bottom, run.bottom);
    }
    const fontCounts = new Map<string, number>();
    for (const r of lineRuns) {
      if (r.fontName) fontCounts.set(r.fontName, (fontCounts.get(r.fontName) ?? 0) + r.text.length);
    }
    let dominantFont: string | undefined;
    let maxFontChars = -1;
    for (const [fn, cnt] of fontCounts) {
      if (cnt > maxFontChars) {
        maxFontChars = cnt;
        dominantFont = fn;
      }
    }
    const prefixFont = lineRuns[0].fontName;
    let prefixRight = lineRuns[0].right;
    let restFont: string | undefined;
    for (let j = 1; j < lineRuns.length; j++) {
      if (
        lineRuns[j].fontName === prefixFont &&
        j <= 2 &&
        bareLabelPrefix.test(
          lineRuns
            .slice(0, j + 1)
            .map((r) => r.text)
            .join(' ')
        )
      ) {
        prefixRight = Math.max(prefixRight, lineRuns[j].right);
      } else if (lineRuns[j].text.length >= 2 && lineRuns[j].fontName) {
        restFont = lineRuns[j].fontName;
        break;
      }
    }
    lines.push({
      text,
      size,
      left,
      top,
      right,
      bottom,
      fontName: dominantFont,
      prefixFont,
      restFont,
      leadFontChanged: !!(prefixFont && restFont && prefixFont !== restFont),
      prefixRight,
    });
  }
  return { lines: lines.sort(byPosition), rotated };
}

const figureStart =
  /^(?:(?:(supplementary|extended\s+data)\s+)?fig(?:ure)?\.?\s*|[图圖]\s*)([a-z][-–.]?\d+(?:[.\-–]\d+)*|\d+(?:[.\-–]\d+)*|[一二三四五六七八九十]+)(?:([a-z])|\(([a-z])\))?(?![a-z0-9])/i;

export function figureLabel(value: string, caption = false) {
  let text = value.normalize('NFKC').trim().replace(/[–—−]/g, '-');
  if (!caption && !figureStart.test(text))
    text = /^(supplementary|extended\s+data)\s+/i.test(text) ? text.replace(/^(supplementary|extended\s+data)\s+/i, '$1 Figure ') : 'Figure ' + text;
  const match = figureStart.exec(text);
  if (!match || (!caption && match[0] !== text)) return;
  let number = match[2].toUpperCase();
  if (/^[一二三四五六七八九十]+$/.test(number)) {
    const digits = '〇一二三四五六七八九';
    const [a, b] = number.split('十');
    number = String(b === undefined ? digits.indexOf(a) : (a ? digits.indexOf(a) : 1) * 10 + digits.indexOf(b));
  }
  if (match[1]) number = /extended/i.test(match[1]) ? 'Extended Data ' + number : /^S\d/.test(number) ? number : 'Supplementary ' + number;
  const panel = (match[3] || match[4] || '').toLowerCase();
  return { number: number + panel, parent: number, panel };
}

const tableStart = /^(?:(?:supplementary\s+)?tab(?:le)?\.?|表)\s*(?:[a-z]?\d+(?:[.\-–]\d+)*[a-z]?|[ivxlcdm]+|[一二三四五六七八九十]+)(?![a-z0-9])/i;

interface Caption extends Line {
  table: boolean;
  lineIndices: number[];
  firstLineLeft: number;
}

interface ColumnBand {
  left: number;
  right: number;
  contentWidth: number;
}

interface PageAnalysis {
  columns: ColumnBand[];
  spreadSplit?: number;
  bodySize: number;
  bodyFont?: string;
  bodyLeading: number;
  headerFooter: Set<number>;
  equationLines: Set<number>;
  headingLines: Set<number>;
  proseLines: Set<number>;
  isolatedRules: Set<number>;
  sidebarBoxes: Box[];
}

function cubicExtrema(p0: number, p1: number, p2: number, p3: number, update: (v: number) => void) {
  update(p0);
  update(p3);
  const a = -p0 + 3 * p1 - 3 * p2 + p3;
  const b = 2 * (p0 - 2 * p1 + p2);
  const c = p1 - p0;
  const evalAt = (t: number) => {
    if (t > 0 && t < 1) {
      const mt = 1 - t;
      update(mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3);
    }
  };
  if (Math.abs(a) < 1e-9) {
    if (Math.abs(b) > 1e-9) evalAt(-c / b);
    return;
  }
  const disc = b * b - 4 * a * c;
  if (disc < 0) return;
  const s = Math.sqrt(disc);
  evalAt((-b + s) / (2 * a));
  evalAt((-b - s) / (2 * a));
}

// Compute tight local bounding box of a PDF.js 4.x constructPath (including Bezier curves,
// whose extrema PDF.js 4.x omits from args[2]).
function pathRect4x(subOps: number[], coords: number[] | undefined, fallbackMinMax: number[] | undefined): number[] | undefined {
  if (!coords || !coords.length) return fallbackMinMax?.length === 4 ? fallbackMinMax : undefined;
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  let cx = 0,
    cy = 0,
    sx = 0,
    sy = 0;
  let k = 0;
  const updX = (x: number) => {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
  };
  const updY = (y: number) => {
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  };
  for (let i = 0; i < subOps.length; i++) {
    switch (subOps[i]) {
      case Op.MoveTo:
        if (k + 1 >= coords.length) break;
        cx = sx = coords[k++];
        cy = sy = coords[k++];
        updX(cx);
        updY(cy);
        break;
      case Op.LineTo:
        if (k + 1 >= coords.length) break;
        cx = coords[k++];
        cy = coords[k++];
        updX(cx);
        updY(cy);
        break;
      case Op.CurveTo:
        if (k + 5 >= coords.length) break;
        {
          const x1 = coords[k++],
            y1 = coords[k++],
            x2 = coords[k++],
            y2 = coords[k++],
            x3 = coords[k++],
            y3 = coords[k++];
          cubicExtrema(cx, x1, x2, x3, updX);
          cubicExtrema(cy, y1, y2, y3, updY);
          cx = x3;
          cy = y3;
        }
        break;
      case Op.CurveTo2:
        if (k + 3 >= coords.length) break;
        {
          const x2 = coords[k++],
            y2 = coords[k++],
            x3 = coords[k++],
            y3 = coords[k++];
          cubicExtrema(cx, cx, x2, x3, updX);
          cubicExtrema(cy, cy, y2, y3, updY);
          cx = x3;
          cy = y3;
        }
        break;
      case Op.CurveTo3:
        if (k + 3 >= coords.length) break;
        {
          const x1 = coords[k++],
            y1 = coords[k++],
            x3 = coords[k++],
            y3 = coords[k++];
          cubicExtrema(cx, x1, x3, x3, updX);
          cubicExtrema(cy, y1, y3, y3, updY);
          cx = x3;
          cy = y3;
        }
        break;
      case Op.ClosePath:
        cx = sx;
        cy = sy;
        break;
      case Op.Rectangle:
        if (k + 3 >= coords.length) break;
        {
          const x = coords[k++],
            y = coords[k++],
            w = coords[k++],
            h = coords[k++];
          updX(x);
          updX(x + w);
          updY(y);
          updY(y + h);
          cx = sx = x;
          cy = sy = y;
        }
        break;
    }
  }
  if (!Number.isFinite(minX)) return fallbackMinMax?.length === 4 ? fallbackMinMax : undefined;
  return [minX, minY, maxX, maxY];
}

function isWhiteRGB(args: any[]): boolean {
  if (!args || !args.length) return false;
  const first = args[0];
  if (typeof first === 'string') {
    const hex = /^#([0-9a-f]{6})$/i.exec(first.trim());
    if (hex) {
      const n = parseInt(hex[1], 16);
      return ((n >> 16) & 255) >= 250 && ((n >> 8) & 255) >= 250 && (n & 255) >= 250;
    }
    return false;
  }
  if (args.length >= 3 && typeof first === 'number') {
    return first >= 250 && args[1] >= 250 && args[2] >= 250;
  }
  return false;
}

interface GraphicsState {
  matrix: number[];
  clip: Box | null;
  fillWhite: boolean;
  strokeWhite: boolean;
  fillTransparent: boolean;
  strokeTransparent: boolean;
  lineWidth: number;
}

function extractGraphics(page: PageLayout, includePaths: boolean) {
  const pageBox: Box = { left: 0, top: 0, right: page.width, bottom: page.height };
  const pt = page.transform;
  const baseTransform = [pt[0], pt[1], pt[2], pt[3], pt[4], pt[5]];
  const initial = (): GraphicsState => ({
    matrix: baseTransform,
    clip: null,
    fillWhite: false,
    strokeWhite: false,
    fillTransparent: false,
    strokeTransparent: false,
    lineWidth: 1,
  });
  let state = initial();
  const stack: GraphicsState[] = [];
  const images: ImageBox[] = [];
  const smallImages: Box[] = [];
  const inkPaths: Box[] = [];
  const rulePaths: Box[] = [];
  const filledRects: Box[] = [];
  const unitRect = [0, 0, 1, 1];

  function addBox(m: number[], rect: number[], kind: 'image' | 'path', pixels?: [number, number], strokePad = 0, isFilledBox = false) {
    let box = bounds(m, rect);
    if (strokePad > 0) {
      box = {
        left: box.left - strokePad,
        top: box.top - strokePad,
        right: box.right + strokePad,
        bottom: box.bottom + strokePad,
      };
    }
    if (state.clip) {
      const clipped = intersect(box, state.clip);
      if (!clipped) return;
      box = clipped;
    }
    box = clampBox(box, pageBox);
    const w = width(box);
    const h = height(box);
    if (!(w >= 0 && h >= 0) || (w > page.width * 0.94 && h > page.height * 0.94)) return;
    if (kind === 'path') {
      if (w + h <= 1.2 || inkPaths.length + rulePaths.length >= 45000) return;
      if (isFilledBox && w >= 85 && h >= 120 && w <= page.width * 0.45) filledRects.push(box);
      const isRule = (h <= 3.2 && w > Math.max(70, page.width * 0.16)) || (w <= 3.2 && h > Math.max(70, page.height * 0.18));
      if (isRule) rulePaths.push(box);
      else inkPaths.push(box);
    } else if (w >= 24 && h >= 24 && w * h >= 1600) {
      const img: ImageBox = { ...box };
      if (pixels && pixels[0] > 0 && pixels[1] > 0) {
        img.pixels = Math.abs(m[1]) > Math.abs(m[0]) ? [pixels[1], pixels[0]] : pixels;
      }
      images.push(img);
    } else if (includePaths && w >= 6 && h >= 6 && w * h >= 64) {
      smallImages.push(box);
    }
  }

  // Cache length and read argsArray[i] lazily inside matching cases to avoid
  // Firefox cross-compartment wrapper (CCW) overhead on ignored text/state ops.
  const fnArray = page.operators.fnArray;
  const argsArray = page.operators.argsArray;
  const opCount = fnArray.length;
  for (let i = 0; i < opCount; i++) {
    const op = fnArray[i];
    switch (op) {
      case Op.Save:
        stack.push({ ...state });
        break;
      case Op.FormBegin: {
        stack.push({ ...state });
        const args = argsArray[i];
        const fm = args?.[0];
        if (fm) state.matrix = multiply(state.matrix, fm);
        const fbox = args?.[1];
        if (fbox && fbox.length === 4) {
          const fb = clampBox(bounds(state.matrix, fbox), pageBox);
          state.clip = state.clip ? intersect(state.clip, fb) : fb;
        }
        break;
      }
      case Op.Restore:
      case Op.FormEnd:
        state = stack.pop() ?? initial();
        break;
      case Op.Transform: {
        const args = argsArray[i];
        if (args) state.matrix = multiply(state.matrix, args);
        break;
      }
      case Op.SetLineWidth: {
        if (!includePaths) break;
        const args = argsArray[i];
        const lw = args?.[0];
        if (typeof lw === 'number') state.lineWidth = lw;
        break;
      }
      case Op.SetGState: {
        if (!includePaths) break;
        const list = argsArray[i]?.[0];
        if (Array.isArray(list)) {
          for (let j = 0, m = list.length; j < m; j++) {
            const entry = list[j];
            if (Array.isArray(entry) && entry.length >= 2) {
              const key = entry[0];
              const val = entry[1];
              if (key === 'ca' && typeof val === 'number') state.fillTransparent = val <= 0.001;
              else if (key === 'CA' && typeof val === 'number') state.strokeTransparent = val <= 0.001;
            }
          }
        }
        break;
      }
      case Op.SetFillRGBColor:
        if (!includePaths) break;
        state.fillTransparent = false;
        state.fillWhite = isWhiteRGB(argsArray[i]);
        break;
      case Op.SetStrokeRGBColor:
        if (!includePaths) break;
        state.strokeTransparent = false;
        state.strokeWhite = isWhiteRGB(argsArray[i]);
        break;
      case Op.SetFillGray: {
        if (!includePaths) break;
        state.fillTransparent = false;
        const g = argsArray[i]?.[0];
        state.fillWhite = typeof g === 'number' && g >= 0.98;
        break;
      }
      case Op.SetStrokeGray: {
        if (!includePaths) break;
        state.strokeTransparent = false;
        const g = argsArray[i]?.[0];
        state.strokeWhite = typeof g === 'number' && g >= 0.98;
        break;
      }
      case Op.SetFillCMYKColor: {
        if (!includePaths) break;
        state.fillTransparent = false;
        const args = argsArray[i];
        state.fillWhite = Boolean(args && args.length >= 4 && args[0] <= 0.02 && args[1] <= 0.02 && args[2] <= 0.02 && args[3] <= 0.02);
        break;
      }
      case Op.SetStrokeCMYKColor: {
        if (!includePaths) break;
        state.strokeTransparent = false;
        const args = argsArray[i];
        state.strokeWhite = Boolean(args && args.length >= 4 && args[0] <= 0.02 && args[1] <= 0.02 && args[2] <= 0.02 && args[3] <= 0.02);
        break;
      }
      case Op.SetFillColor:
      case Op.SetFillColorN:
        state.fillTransparent = false;
        state.fillWhite = false;
        break;
      case Op.SetStrokeColor:
      case Op.SetStrokeColorN:
        state.strokeTransparent = false;
        state.strokeWhite = false;
        break;
      case Op.SetFillTransparent:
        state.fillTransparent = true;
        break;
      case Op.SetStrokeTransparent:
        state.strokeTransparent = true;
        break;
      case Op.Mask:
      case Op.Image:
      case Op.Inline: {
        const args = argsArray[i];
        const a0 = args?.[0];
        addBox(state.matrix, unitRect, 'image', [args?.[1] ?? a0?.width, args?.[2] ?? a0?.height]);
        break;
      }
      case Op.MaskGroup:
      case Op.InlineGroup: {
        const group = argsArray[i]?.[1];
        if (Array.isArray(group)) {
          for (let j = 0, m = group.length; j < m; j++) addBox(multiply(state.matrix, group[j].transform), unitRect, 'image');
        }
        break;
      }
      case Op.Repeat:
      case Op.MaskRepeat: {
        const args = argsArray[i];
        if (args) {
          const sx = args[1],
            sy = args[2],
            points = args[3];
          if (points) {
            for (let j = 0, m = points.length; j < m; j += 2) {
              addBox(multiply(state.matrix, [sx, 0, 0, sy, points[j], points[j + 1]]), unitRect, 'image');
            }
          }
        }
        break;
      }
      case Op.ShadingFill:
        if (includePaths && state.clip) {
          const w = width(state.clip);
          const h = height(state.clip);
          if (w > 4 && h > 4 && !(w > page.width * 0.92 && h > page.height * 0.92)) {
            inkPaths.push({ ...state.clip });
          }
        }
        break;
      case Op.Path: {
        const args = argsArray[i];
        if (!args) break;
        const a0 = args[0];
        let paintOp: number | undefined;
        let rect: number[] | undefined;
        if (typeof a0 === 'number') {
          // PDF.js 5.x (Zotero 9–10): args = [paintOp, [Float32Array | Path2D], minMax]
          paintOp = a0;
          if (paintOp === Op.EndPath) break;
          const isClip = paintOp === Op.Clip || paintOp === Op.EoClip;
          if (!isClip) {
            if (!includePaths) break;
            const isStroke = paintOp === Op.Stroke || paintOp === Op.CloseStroke;
            const isFill = paintOp === Op.Fill || paintOp === Op.EoFill;
            const isBoth =
              paintOp === Op.FillStroke || paintOp === Op.EoFillStroke || paintOp === Op.CloseFillStroke || paintOp === Op.CloseEOFillStroke;
            if (!isStroke && !isFill && !isBoth) break;
            if (isFill && (state.fillTransparent || state.fillWhite)) break;
            if (isStroke && (state.strokeTransparent || state.strokeWhite)) break;
            if (isBoth && (state.fillTransparent || state.fillWhite) && (state.strokeTransparent || state.strokeWhite)) break;
          }
          const a2 = args[2];
          if (!a2 || a2.length !== 4) break;
          if (isClip) {
            const cb = clampBox(bounds(state.matrix, a2), pageBox);
            state.clip = state.clip ? intersect(state.clip, cb) : cb;
            break;
          }
          const isStroke = paintOp === Op.Stroke || paintOp === Op.CloseStroke;
          const isFill = paintOp === Op.Fill || paintOp === Op.EoFill;
          const isBoth =
            paintOp === Op.FillStroke || paintOp === Op.EoFillStroke || paintOp === Op.CloseFillStroke || paintOp === Op.CloseEOFillStroke;
          const scale = Math.hypot(state.matrix[0], state.matrix[1]) || 1;
          const pad = isStroke || isBoth ? Math.min(3.5, Math.max(0.4, (state.lineWidth * scale) / 2)) : 0;
          addBox(state.matrix, a2, 'path', undefined, pad, isFill || isBoth);
          break;
        }
        if (Array.isArray(a0)) {
          // PDF.js 4.x (Zotero 7–8): args = [subOps, coords, minMax], paintOp is next op
          paintOp = fnArray[i + 1];
          const isClip = paintOp === Op.Clip || paintOp === Op.EoClip;
          if (!isClip && (!includePaths || paintOp === Op.EndPath)) break;
          rect = pathRect4x(a0, args[1], args[2]);
        } else {
          const a2 = args[2];
          rect = a2 && a2.length === 4 ? a2 : undefined;
        }
        if (!rect) break;
        if (paintOp === Op.Clip || paintOp === Op.EoClip) {
          const cb = clampBox(bounds(state.matrix, rect), pageBox);
          state.clip = state.clip ? intersect(state.clip, cb) : cb;
          break;
        }
        if (!includePaths || paintOp === Op.EndPath) break;
        const isStroke = paintOp === Op.Stroke || paintOp === Op.CloseStroke;
        const isFill = paintOp === Op.Fill || paintOp === Op.EoFill;
        const isBoth = paintOp === Op.FillStroke || paintOp === Op.EoFillStroke || paintOp === Op.CloseFillStroke || paintOp === Op.CloseEOFillStroke;
        if (isFill && (state.fillTransparent || state.fillWhite)) break;
        if (isStroke && (state.strokeTransparent || state.strokeWhite)) break;
        if (isBoth && (state.fillTransparent || state.fillWhite) && (state.strokeTransparent || state.strokeWhite)) break;
        if (paintOp !== undefined && !isStroke && !isFill && !isBoth) break;
        const scale = Math.hypot(state.matrix[0], state.matrix[1]) || 1;
        const pad = isStroke || isBoth ? Math.min(3.5, Math.max(0.4, (state.lineWidth * scale) / 2)) : 0;
        addBox(state.matrix, rect, 'path', undefined, pad, isFill || isBoth);
        break;
      }
    }
  }
  return { images, smallImages, inkPaths, rulePaths, filledRects };
}

function detectColumns(
  page: PageLayout,
  lines: Line[],
  images: ImageBox[],
  headerFooter: Set<number>,
  sidebarBoxes: Box[]
): { columns: ColumnBand[]; spreadSplit?: number } {
  const candidates = lines.filter(
    (l, idx) =>
      !headerFooter.has(idx) &&
      !sidebarBoxes.some((sb) => l.left >= sb.left - 4 && l.right <= sb.right + 4 && l.top >= sb.top - 4 && l.bottom <= sb.bottom + 4)
  );

  const findGutter = (
    items: Box[],
    minX: number,
    maxX: number,
    minPerSide: number,
    minGutterW: number,
    maxCrossRatio: number
  ): number | undefined => {
    const span = maxX - minX;
    if (span < 220) return undefined;
    const relevant = items.filter((b) => {
      const w = width(b);
      return b.left >= minX - 4 && b.right <= maxX + 4 && w >= span * 0.14 && w <= span * 0.49;
    });
    if (relevant.length < minPerSide * 2) return undefined;
    const centerMin = minX + span * 0.36;
    const centerMax = minX + span * 0.64;
    const binSize = 2;
    const bins = Math.ceil((centerMax - centerMin) / binSize);
    const counts = new Uint16Array(bins);
    for (const b of relevant) {
      const b0 = Math.max(0, Math.floor((b.left - centerMin) / binSize));
      const b1 = Math.min(bins - 1, Math.floor((b.right - centerMin) / binSize));
      for (let x = b0; x <= b1; x++) counts[x]++;
    }
    let bestStart = -1,
      bestLen = 0;
    const maxCross = Math.floor(relevant.length * maxCrossRatio);
    for (let x = 0; x < bins; ) {
      if (counts[x] > maxCross) {
        x++;
        continue;
      }
      const s = x;
      while (x < bins && counts[x] <= maxCross) x++;
      const len = x - s;
      if (len > bestLen) {
        bestLen = len;
        bestStart = s;
      }
    }
    if (bestStart === -1 || bestLen * binSize < minGutterW) return undefined;
    const gLeft = centerMin + bestStart * binSize;
    const gRight = gLeft + bestLen * binSize;
    const mid = (gLeft + gRight) / 2;
    const leftItems = relevant.filter((b) => b.right <= mid + 2);
    const rightItems = relevant.filter((b) => b.left >= mid - 2);
    if (leftItems.length < minPerSide || rightItems.length < minPerSide) return undefined;
    let yPairs = 0;
    for (const lb of leftItems) {
      if (rightItems.some((rb) => overlapY(lb, rb) > -16)) yPairs++;
    }
    if (yPairs < minPerSide) return undefined;
    return mid;
  };

  // Detect 2-up landscape spreads (e.g. bilingual side-by-side PDFs).
  let spreadSplit: number | undefined;
  if (page.width > page.height * 1.25) {
    const mid = page.width / 2;
    const leftCount = candidates.filter((l) => l.right <= mid + 6).length;
    const rightCount = candidates.filter((l) => l.left >= mid - 6).length;
    const crossCount = candidates.filter((l) => l.left < mid - 10 && l.right > mid + 10).length;
    if (leftCount >= 5 && rightCount >= 5 && crossCount <= Math.min(leftCount, rightCount) * 0.08) {
      spreadSplit = mid;
    }
  }

  const halves = spreadSplit
    ? [
        { left: 0, right: spreadSplit },
        { left: spreadSplit, right: page.width },
      ]
    : [{ left: 0, right: page.width }];

  const rawCols: { left: number; right: number }[] = [];
  for (const half of halves) {
    let split = findGutter(candidates, half.left, half.right, 3, 8, 0.03);
    if (split === undefined && images.length >= 2) {
      // Sparse 2-column pages (e.g. side-by-side captioned figures with few lines):
      // split only when ZERO text lines or images cross a clean central gutter >= 20pt.
      const combined: Box[] = [...candidates, ...images];
      const candSplit = findGutter(combined, half.left, half.right, 2, 20, 0);
      if (candSplit !== undefined) {
        const anyCrossing = combined.some(
          (b) => b.left >= half.left - 4 && b.right <= half.right + 4 && b.left < candSplit - 6 && b.right > candSplit + 6
        );
        if (!anyCrossing) split = candSplit;
      }
    }
    if (split !== undefined) {
      rawCols.push({ left: half.left, right: split }, { left: split, right: half.right });
    } else {
      rawCols.push(half);
    }
  }

  // Estimate actual text content width inside each column (excluding wide page margins).
  const columns: ColumnBand[] = rawCols.map((col) => {
    const colW = col.right - col.left;
    const colLines = candidates
      .filter((l) => l.left >= col.left - 4 && l.right <= col.right + 4 && width(l) >= colW * 0.35)
      .map((l) => width(l))
      .sort((a, b) => a - b);
    const contentWidth = colLines.length >= 2 ? colLines[Math.floor(colLines.length * 0.85)] : colW * 0.8;
    return { ...col, contentWidth: Math.max(120, Math.min(colW, contentWidth)) };
  });

  return { columns, spreadSplit };
}

function columnOf(box: Box, columns: ColumnBand[]): ColumnBand {
  const cx = (box.left + box.right) / 2;
  for (const col of columns) {
    if (cx >= col.left && cx <= col.right) return col;
  }
  return columns[0];
}

function analyzePage(page: PageLayout, lines: Line[], inkPaths: Box[], rulePaths: Box[], images: ImageBox[], filledRects: Box[]): PageAnalysis {
  const headerFooter = new Set<number>();
  const topZone = Math.min(56, page.height * 0.082);
  const bottomZone = page.height - Math.min(50, page.height * 0.072);
  const allVisuals: Box[] = [...images, ...inkPaths];

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (figureStart.test(l.text) || tableStart.test(l.text)) continue;
    const isPageNum = /^(?:\d{1,4}|[ivxlcdm]{1,6})$/i.test(l.text.trim());
    const isMeta = /\b(?:chap\.|sec\.|section|authorized licensed|doi:|issn|copyright|©|vol\.|pp\.)\b/i.test(l.text);
    const nearVisual = allVisuals.some((v) => overlapX(v, l) > -10 && overlapY(v, l) > -12);
    if (l.top < topZone && !nearVisual) {
      const nextBelow = lines.find((o, j) => j !== i && o.top > l.bottom && overlapX(o, l) > -40);
      const gap = nextBelow ? nextBelow.top - l.bottom : Infinity;
      if (isPageNum || isMeta || gap >= Math.max(12, l.size * 1.4)) headerFooter.add(i);
    } else if (l.bottom > bottomZone && !nearVisual) {
      const prevAbove = [...lines].reverse().find((o) => o !== l && o.bottom < l.top && overlapX(o, l) > -40);
      const gap = prevAbove ? l.top - prevAbove.bottom : Infinity;
      if (isPageNum || isMeta || gap >= Math.max(12, l.size * 1.4)) headerFooter.add(i);
    }
  }

  // Identify shaded margin callout/sidebar boxes (e.g. "Box 1", "Nanometer Design Notes")
  // before column detection so margin sidebars do not trigger false two-column splits.
  const sidebarBoxes: Box[] = [];
  for (const fr of filledRects) {
    const atMargin = fr.left < page.width * 0.16 || fr.right > page.width * 0.84;
    if (!atMargin) continue;
    const insideLines = lines.filter(
      (l, idx) => !headerFooter.has(idx) && l.left >= fr.left - 4 && l.right <= fr.right + 4 && l.top >= fr.top - 4 && l.bottom <= fr.bottom + 4
    );
    const hasFormalCaption = insideLines.some((l) => (figureStart.test(l.text) || tableStart.test(l.text)) && !hasObviousProseVerb(l.text));
    const proseLikeCount = insideLines.filter((l) => l.text.length >= 16).length;
    if (proseLikeCount >= 4 && !hasFormalCaption) {
      sidebarBoxes.push(fr);
    }
  }

  const { columns, spreadSplit } = detectColumns(page, lines, images, headerFooter, sidebarBoxes);

  // Modal body font size & fontName from long horizontal lines.
  const sizeWeights = new Map<number, number>();
  const fontWeights = new Map<string, number>();
  for (let i = 0; i < lines.length; i++) {
    if (headerFooter.has(i)) continue;
    const l = lines[i];
    if (l.text.length < 24) continue;
    const bucket = Math.round(l.size * 2) / 2;
    sizeWeights.set(bucket, (sizeWeights.get(bucket) ?? 0) + l.text.length);
    if (l.fontName) fontWeights.set(l.fontName, (fontWeights.get(l.fontName) ?? 0) + l.text.length);
  }
  let bodySize = 10;
  let maxSizeWeight = -1;
  for (const [sz, wt] of sizeWeights) {
    if (wt > maxSizeWeight) {
      maxSizeWeight = wt;
      bodySize = sz;
    }
  }
  let bodyFont: string | undefined;
  let maxFontWeight = -1;
  for (const [fn, wt] of fontWeights) {
    if (wt > maxFontWeight) {
      maxFontWeight = wt;
      bodyFont = fn;
    }
  }

  // Median line leading in body text.
  const leadings: number[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (headerFooter.has(i) || headerFooter.has(i - 1)) continue;
    const cur = lines[i];
    if (Math.abs(cur.size - bodySize) > bodySize * 0.15) continue;
    for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
      const prev = lines[j];
      if (headerFooter.has(j) || Math.abs(prev.size - cur.size) > cur.size * 0.15) continue;
      if (overlapX(prev, cur) <= Math.min(width(prev), width(cur)) * 0.4) continue;
      const dy = cur.bottom - prev.bottom;
      if (dy >= cur.size * 0.9 && dy <= cur.size * 1.75) {
        leadings.push(dy);
        break;
      }
    }
  }
  leadings.sort((a, b) => a - b);
  const bodyLeading = leadings.length ? leadings[Math.floor(leadings.length / 2)] : bodySize * 1.22;

  const equationLines = new Set<number>();
  const headingLines = new Set<number>();
  const proseLines = new Set<number>();
  const headingRe =
    /^(?:(?:[IVXLCDM]+\.|[A-Z]\.|\d+(?:\.\d+)+)\s+[A-Z\u4e00-\u9fff]|(?:Examples?|Problems?|Exercises?|Solutions?|Proof|Theorem|Lemma|Corollary|Abstract|Introduction|Background|Methods?|Results?|Discussion|Conclusions?|Summary|References|Bibliography|Appendix|Appendices|Acknowledgments?)\b|\d+\.\d+\s+[A-Z]|第[一二三四五六七八九十\d]+[章节节])/;
  const equationNumRe = /^\(\d+(?:[.-]\d+)*[a-z]?\)$/;

  // Identify small diagram boxes (e.g. flowchart nodes) vs large shaded sidebar containers.
  const smallDiagramBoxes = allVisuals.filter((v) => width(v) < page.width * 0.35 && height(v) < 95);

  for (let i = 0; i < lines.length; i++) {
    if (headerFooter.has(i)) continue;
    const l = lines[i];
    const col = columnOf(l, columns);
    const colW = width(col);
    const contentW = col.contentWidth;
    if (equationNumRe.test(l.text.trim()) && l.right >= col.right - colW * 0.25) {
      equationLines.add(i);
      continue;
    }

    const insideSmallDiagram = smallDiagramBoxes.some(
      (v) => v.left <= l.left + 4 && v.right >= l.right - 4 && v.top <= l.top + 4 && v.bottom >= l.bottom - 4
    );
    if (insideSmallDiagram) continue;

    // Never seed proseLines with a candidate formal caption line (a prose reference like
    // "Figure 11.30 shows ..." is still recognized below if its text clearly fails caption syntax).
    const looksFormalCap = (figureStart.test(l.text) || tableStart.test(l.text)) && !hasObviousProseVerb(l.text);
    if (looksFormalCap) continue;

    if (headingRe.test(l.text.trim()) && l.left <= col.left + colW * 0.35) {
      headingLines.add(i);
    }

    const letters = (l.text.match(/[a-zA-Z\u4e00-\u9fff]/g) ?? []).length;
    const cjk = (l.text.match(/[\u4e00-\u9fff]/g) ?? []).length;
    const isShortPanelSub = /^\([a-z]\)(?:\s|$)/i.test(l.text.trim()) && l.text.length <= 55 && width(l) < contentW * 0.72;
    const bodySized = l.size >= bodySize * 0.82;
    const isLongProse =
      bodySized &&
      !isShortPanelSub &&
      width(l) >= contentW * 0.54 &&
      (l.text.length >= 30 || cjk >= 14) &&
      letters >= Math.max(12, l.text.length * 0.38);
    // Also recognize single-line body sentences (e.g. "Figure 11.30 shows ... with Vref = 0.5 V.")
    // and multi-line narrow shaded sidebar prose blocks (e.g. "Nanometer Design Notes").
    const isSingleSentenceProse =
      bodySized &&
      !isShortPanelSub &&
      l.text.length >= 40 &&
      letters >= l.text.length * 0.45 &&
      /[.?!:。？！]$/.test(l.text.trim()) &&
      /\s/.test(l.text.trim());
    if (isLongProse || isSingleSentenceProse) {
      proseLines.add(i);
    }
  }

  // Expand equation lines vertically to include numerators/denominators of displayed fractions,
  // without pulling in figure labels sitting directly on top of a diagram below the equation.
  for (const eqIdx of [...equationLines]) {
    const eq = lines[eqIdx];
    const col = columnOf(eq, columns);
    for (let i = 0; i < lines.length; i++) {
      if (headerFooter.has(i)) continue;
      const l = lines[i];
      if (columnOf(l, columns) !== col) continue;
      if (l.bottom < eq.top - eq.size * 1.4 || l.top > eq.bottom + eq.size * 1.15) continue;
      if (
        l.top > eq.bottom + eq.size * 0.3 &&
        allVisuals.some((v) => height(v) >= 6 && overlapX(v, l) > -2 && v.top >= l.bottom - 2 && v.top - l.bottom <= 4)
      ) {
        continue;
      }
      equationLines.add(i);
    }
  }

  // Expand prose paragraphs vertically (both down to short last lines — including wrapped "(c) ..."
  // continuations — and up to indented first lines).
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < lines.length; i++) {
      if (proseLines.has(i) || headerFooter.has(i) || equationLines.has(i)) continue;
      const l = lines[i];
      if (figureStart.test(l.text) || tableStart.test(l.text)) continue;
      const col = columnOf(l, columns);
      const contentW = col.contentWidth;
      for (let j = Math.max(0, i - 6); j < Math.min(lines.length, i + 7); j++) {
        if (j === i || !proseLines.has(j)) continue;
        const p = lines[j];
        if (columnOf(p, columns) !== col) continue;
        if (Math.abs(p.size - l.size) > Math.max(1.5, p.size * 0.18)) continue;
        const dy = i > j ? l.bottom - p.bottom : p.bottom - l.bottom;
        if (dy < p.size * 0.65 || dy > Math.max(bodyLeading * 1.45, p.size * 1.75)) continue;
        if (overlapX(p, l) <= 0) continue;
        // A bare panel label "(a)" is never prose; a wrapped sentence continuation "(c) impose ..." IS prose.
        if (/^\([a-z]\)$/i.test(l.text.trim())) continue;
        const leftAligned = Math.abs(l.left - p.left) <= p.size * 2.5;
        const listHangIndent =
          i > j && l.left > p.left && l.left - p.left <= p.size * 4.5 && /^(?:\d+(?:\.\d+)*\.?|\([a-z0-9]+\)|[•▪–-])\s/i.test(p.text.trim());
        const firstLineIndent = i < j && l.left > p.left && l.left - p.left <= p.size * 3.8 && l.right >= p.right - contentW * 0.15;
        const lastLineShort = i > j && Math.abs(l.left - p.left) <= p.size * 2.5 && width(l) >= p.size * 1.2;
        if (leftAligned || listHangIndent || firstLineIndent || lastLineShort) {
          proseLines.add(i);
          changed = true;
          break;
        }
      }
    }
  }

  return {
    columns,
    spreadSplit,
    bodySize,
    bodyFont,
    bodyLeading,
    headerFooter,
    equationLines,
    headingLines,
    proseLines,
    isolatedRules: new Set(),
    sidebarBoxes,
  };
}

function hasObviousProseVerb(text: string): boolean {
  const m = text.match(tableStart) ?? text.match(figureStart);
  if (!m) return false;
  const after = text.slice(m[0].length);
  if (/^\s*[,，;；)\]]/.test(after)) return true;
  if (/^\s*(?:[:：—–-]|[.](?:\s|$))/.test(after)) return false;
  // Case-sensitive lowercase English third-person reporting verbs (with optional -ly/manner adverb)
  // and prose connectives.
  if (
    /^\s*(?:(?:\([a-z]\)|[a-z])?\s*(?:(?:[a-z]+ly|also|then|still|further|directly|briefly|clearly)\s+)?(?:shows?|illustrates?|depicts?|presents?|summarizes?|lists?|compares?|demonstrates?|indicates?|displays?|plots?|gives?|provides?|describes?|contains?|reveals?|confirms?|exhibits?|represents?|corresponds?|consists?|uses|employs?|implements?|measures?|reports?|highlights?|explains?|remains?|is|are|was|were|has|have|can|could|may|might|must|will|would|should|with\s+Equation)\b)/.test(
      after
    )
  ) {
    return true;
  }
  if (/^\s*(?:(?:\([a-z]\))?\s*(?:and|or|to|with|for|in|of|at|on|from|by|as|where|which|that|who|when|while|if|then|thus|we|it)\b)/.test(after)) {
    return true;
  }
  if (
    /^\s*(?:(?:[（(][a-z][)）])?\s*(?:[和与及、]\s*(?:[图圖表]?\s*[a-z]?\d+(?:[.\-–]\d+)*(?:[（(][a-z][)）]|[a-z])?|[（(][a-z][)）])\s*)?(?:分别)?(?:所示|显示|展示|给出|列出|表明|说明|描绘|绘制|对比|比较|描述|呈[现現]|可见|可以[看发]|中|为|是|的))/.test(
      after
    )
  ) {
    return true;
  }
  return false;
}

function isProseReference(line: Line, index: number, lines: Line[], prefixLen: number, table: boolean, analysis: PageAnalysis): boolean {
  if (hasObviousProseVerb(line.text)) return true;
  const after = line.text.slice(prefixLen);

  // Wrapped continuation line inside an ongoing body paragraph.
  const col = columnOf(line, analysis.columns);
  const colW = width(col);
  for (let j = index - 1; j >= Math.max(0, index - 8); j--) {
    if (analysis.headerFooter.has(j)) continue;
    const prev = lines[j];
    const dy = line.bottom - prev.bottom;
    if (dy > Math.max(analysis.bodyLeading * 1.5, line.size * 1.75)) break;
    if (dy < line.size * 0.6) continue;
    if (overlapX(prev, line) <= Math.min(width(prev), width(line)) * 0.35) continue;
    if (Math.abs(prev.size - line.size) > line.size * 0.16) continue;
    if (figureStart.test(prev.text) || tableStart.test(prev.text)) break;
    const sameFont = !prev.fontName || !line.prefixFont || prev.fontName === line.prefixFont;
    if (!sameFont) break;
    const prevTrim = prev.text.trim();
    const endsSentence = /[.?!:。？！"”\]）)]$/.test(prevTrim);
    const wrappedPrev = !endsSentence || (prev.right >= col.right - Math.max(30, colW * 0.12) && dy <= analysis.bodyLeading * 1.2);
    const looksBodyFont = !line.leadFontChanged && line.size >= analysis.bodySize * 0.94;
    if (!endsSentence || (wrappedPrev && looksBodyFont)) return true;
    break;
  }

  // Single-panel reference with body font/size followed by an independent prose sentence (e.g. "Fig. 2.33(b). What is...").
  if (!table && !line.leadFontChanged && line.size >= analysis.bodySize * 0.94) {
    const lbl = figureLabel(line.text, true);
    if (
      lbl?.panel &&
      /^\s*\.\s*(?:What|Why|How|When|Where|For\s+example|First|Second|However|Note\s+that|Here|Thus|Therefore|Similarly|In\s+|We\s+|The\s+(?:behavior|specific|circuit|output|input|reader))/i.test(
        after
      )
    ) {
      return true;
    }
  }
  return false;
}

function captionsOf(lines: Line[], analysis: PageAnalysis): Caption[] {
  const captions: Caption[] = [];
  const consumed = new Set<number>();
  for (let index = 0; index < lines.length; index++) {
    if (consumed.has(index) || analysis.headerFooter.has(index)) continue;
    const line = lines[index];
    const table = line.text.match(tableStart);
    const prefix = table ?? line.text.match(figureStart);
    if (!prefix) continue;
    if (isProseReference(line, index, lines, prefix[0].length, !!table, analysis)) continue;

    const col = columnOf(line, analysis.columns);
    const caption: Caption = { ...line, table: !!table, lineIndices: [index], firstLineLeft: line.left };
    consumed.add(index);
    let lastBottom = line.bottom;
    let capLeading = 0;

    for (let i = index + 1; i < lines.length; i++) {
      if (analysis.headerFooter.has(i) || analysis.equationLines.has(i) || analysis.headingLines.has(i)) break;
      const next = lines[i];
      const dyPts = next.bottom - lastBottom;
      const dy = dyPts / line.size;
      if (dy > 1.62) break;
      if (capLeading > 0 && dyPts > capLeading * 1.38) break;
      if (dy < 0.62) continue;
      if (overlapX(caption, next) <= 0) continue;
      const lineInSingleCol = line.left >= col.left - 4 && line.right <= col.right + 4;
      if (lineInSingleCol && (next.right > col.right + 12 || next.left < col.left - 12)) continue;
      if (figureStart.test(next.text) || tableStart.test(next.text)) break;
      if (Math.abs(next.size - line.size) > line.size * 0.16) break;

      const centered = Math.abs(next.left + next.right - line.left - line.right) < line.size * 3.2;
      const leftMatch = Math.abs(next.left - line.left) <= line.size * 2;
      const hangingIndent = line.prefixRight !== undefined && next.left > line.left && next.left <= line.prefixRight + line.size * 2.2;
      if (!centered && !leftMatch && !hangingIndent) break;

      const prevEnded = /[.?!。？！]$/.test(caption.text.trim());
      if (prevEnded && next.left > caption.firstLineLeft + line.size * 0.65 && !hangingIndent && !centered) break;
      if (prevEnded && caption.lineIndices.length >= 2 && line.size < analysis.bodySize * 0.94 && next.size >= analysis.bodySize * 0.96) {
        break;
      }

      if (capLeading === 0) capLeading = dyPts;
      Object.assign(caption, union(caption, next));
      caption.text = joinText(caption.text, next.text);
      caption.lineIndices.push(i);
      consumed.add(i);
      lastBottom = next.bottom;
    }
    captions.push(caption);
  }
  return captions;
}

// Classify horizontal layout divider rules (footnote rules, example end-bars, section dividers)
// AFTER formal captions are known, so substrate lines and plot axes right above captions are preserved.
function classifyIsolatedRules(rulePaths: Box[], inkPaths: Box[], images: ImageBox[], lines: Line[], captions: Caption[], analysis: PageAnalysis) {
  const proseAndHeading: Box[] = [];
  for (const idx of analysis.proseLines) proseAndHeading.push(lines[idx]);
  for (const idx of analysis.headingLines) proseAndHeading.push(lines[idx]);
  for (const idx of analysis.equationLines) proseAndHeading.push(lines[idx]);
  for (const idx of analysis.headerFooter) proseAndHeading.push(lines[idx]);

  for (let i = 0; i < rulePaths.length; i++) {
    const r = rulePaths[i];
    if (height(r) > 3.2) continue;
    const col = columnOf(r, analysis.columns);
    // A rule immediately above a figure caption (with no prose between them) is almost always
    // a figure baseline (e.g. substrate line or x-axis), NOT a page/section divider!
    const directlyAboveCaption = captions.some(
      (c) =>
        !c.table &&
        r.bottom <= c.top + 2 &&
        c.top - r.bottom <= 42 &&
        overlapX(r, c) > 0 &&
        !proseAndHeading.some((b) => overlapX(b, r) > 10 && b.top >= r.bottom - 2 && b.bottom <= c.top + 2)
    );
    if (directlyAboveCaption) continue;

    // A horizontal rule directly connected to vertical/2D drawing strokes (e.g. a shared V_DD/ground
    // supply rail or plot axis) is part of a vector graphic, never a standalone layout divider.
    const connectedToDrawing =
      images.some((im) => overlapX(im, r) > -2 && overlapY(im, r) > -3) ||
      inkPaths.some((p) => height(p) >= 6 && overlapX(p, r) > -2 && overlapY(p, r) > -3);
    if (connectedToDrawing) continue;

    // A full-width horizontal divider sitting immediately adjacent to prose/heading/equation
    // (like an example end-bar or section divider) acts as a clean layout barrier.
    const wideRule = width(r) >= col.contentWidth * 0.72;
    const touchesProseOrHeading = proseAndHeading.some((b) => overlapX(b, r) > 12 && overlapY(b, r) > -26);
    if (wideRule && touchesProseOrHeading) {
      analysis.isolatedRules.add(i);
      continue;
    }

    // Any other horizontal rule completely isolated from figure graphics (no nearby ink or image)
    // and near prose/footnote text is a layout divider (e.g. footnote separator).
    const hasNearbyInk =
      images.some((im) => overlapX(im, r) > -8 && overlapY(im, r) > -28) ||
      inkPaths.some((p) => width(p) + height(p) > 16 && overlapX(p, r) > -8 && overlapY(p, r) > -28);
    if (!hasNearbyInk && touchesProseOrHeading) {
      analysis.isolatedRules.add(i);
    }
  }
}

interface VisualCluster extends Box {
  hasImage: boolean;
  hasInk: boolean;
  imageIndices: number[];
  pathCount: number;
  pixels?: [number, number];
}

// Fast sweep-line spatial clustering of boxes with merge tolerance (gapX, gapY).
function clusterBoxes<T extends Box>(items: T[], gapX: number, gapY: number): { box: Box; members: T[] }[] {
  if (!items.length) return [];
  const sorted = [...items].sort(byPosition);
  const clusters: { box: Box; members: T[] }[] = [];
  for (const item of sorted) {
    let mergedBox: Box = { left: item.left, top: item.top, right: item.right, bottom: item.bottom };
    const mergedMembers: T[] = [item];
    for (let i = clusters.length - 1; i >= 0; i--) {
      const other = clusters[i];
      if (other.box.bottom + gapY < mergedBox.top) continue;
      if (overlapX(other.box, mergedBox) < -gapX || overlapY(other.box, mergedBox) < -gapY) continue;
      mergedBox = union(mergedBox, other.box);
      mergedMembers.push(...other.members);
      clusters.splice(i, 1);
    }
    clusters.push({ box: mergedBox, members: mergedMembers });
  }
  return clusters;
}

/** A soft filter only: the picker can reveal every candidate without rescanning. */
function looksDecorative(box: Box, page: PageLayout, lines: Line[], figures: FigureRegion[]) {
  const w = width(box) / page.width;
  const h = height(box) / page.height;
  const aspect = width(box) / Math.max(1, height(box));
  const first = page.pageNumber === 1;
  const last = page.pageNumber !== undefined && page.totalPages !== undefined && page.pageNumber >= page.totalPages - 1;
  const edge = box.top < page.height * 0.14 || box.bottom > page.height * 0.89;
  const small = w <= 0.22 && h <= 0.2;
  const nearby = lines
    .filter((line) => line.bottom >= box.top - 42 && line.top <= box.bottom + 42 && overlapX(line, box) > -90)
    .map((line) => line.text)
    .join(' ');
  const branding = /university|institute of|college of|publisher|springer|elsevier|wiley|press\b|大学|学院|研究所|出版社|校徽|校标|logo\b/i;
  const journal =
    /\b(?:journal|issn|volume|vol\.|issue|contents lists|cover image|magazine|transactions on|proceedings of)\b|期刊|杂志|封面|第.{1,6}卷/i;
  const biography =
    /\b(?:born|received (?:the|his|her)|ph\.?d|professor|biograph(?:y|ies)|research interests|about the authors?|author profiles?|(?:completed|earned|obtained) (?:his|her|a|the))\b|作者简介|作者介绍|博士|教授|研究方向/i;
  if (small && (edge || branding.test(nearby) || (w < 0.11 && h < 0.09))) return true;
  if (h < 0.11 && aspect > 2.5 && (edge || (first && branding.test(nearby)))) return true;
  if (first && aspect > 0.48 && aspect < 0.9 && (journal.test(nearby) || (w > 0.58 && h > 0.6 && lines.length < 8))) return true;
  if (aspect < 0.53 || aspect > 1.15 || w > 0.35 || h > 0.32) return false;
  if (small && (biography.test(nearby) || (last && w <= 0.16 && h <= 0.16))) return true;
  const alignedPortrait = figures.some(
    (other) =>
      other !== box &&
      !other.caption &&
      Math.abs(width(other) - width(box)) < 3 &&
      Math.abs(height(other) - height(box)) < 3 &&
      Math.abs(other.left - box.left) < 4 &&
      (other.top >= box.bottom || other.bottom <= box.top)
  );
  if (small && alignedPortrait) return true;
  const beside = lines.filter(
    (line) =>
      line.bottom > box.top &&
      line.top < box.bottom &&
      width(line) > page.width * 0.15 &&
      ((line.left >= box.right - 2 && line.left - box.right <= 36) || (line.right <= box.left + 2 && box.left - line.right <= 36))
  );
  if (beside.length >= 3) return biography.test(beside.map((line) => line.text).join(' ')) || (last && alignedPortrait);
  return false;
}

/** Start at the reading position, then alternate without revisiting either boundary. */
export function* figurePageOrder(start: number, total: number) {
  yield start;
  for (let offset = 1; start - offset >= 1 || start + offset <= total; offset++) {
    if (start - offset >= 1) yield start - offset;
    if (start + offset <= total) yield start + offset;
  }
}

type Placement = 'above' | 'below' | 'left' | 'right';

interface GraphicPrimitive extends Box {
  kind: 'image' | 'smallImage' | 'ink' | 'rule';
  index: number;
  pixels?: [number, number];
}

interface CandidateZone {
  placement: Placement;
  zone: Box;
  region: Box;
  safeBounds: Box;
  claimedIds: Set<string>;
  imageIds: number[];
  singleRasterPixels?: [number, number];
  gapToCaption: number;
  hasTextBridge: boolean;
}

function captionMentionsMultiPanel(text: string): boolean {
  return /\([a-z]\).*\([b-z]\)|\b(?:left|right|top|bottom|upper|lower)\b.*\b(?:left|right|top|bottom|upper|lower)\b/i.test(text);
}

export function findPdfFigures(page: PageLayout): FigureRegion[] {
  const { lines, rotated } = extractText(page);
  const mayHaveCaption = lines.some((l) => figureStart.test(l.text) || tableStart.test(l.text));
  const { images, smallImages, inkPaths, rulePaths, filledRects } = extractGraphics(page, mayHaveCaption);
  const analysis = analyzePage(page, lines, inkPaths, rulePaths, images, filledRects);
  const captions = mayHaveCaption ? captionsOf(lines, analysis) : [];
  classifyIsolatedRules(rulePaths, inkPaths, images, lines, captions, analysis);

  const captionLineSet = new Set<number>();
  for (const c of captions) for (const idx of c.lineIndices) captionLineSet.add(idx);

  // Any line starting with Fig./Table that was rejected as an inline prose reference
  // is a prose barrier, never a figure label.
  for (let i = 0; i < lines.length; i++) {
    if (captionLineSet.has(i) || analysis.headerFooter.has(i)) continue;
    if (figureStart.test(lines[i].text) || tableStart.test(lines[i].text)) analysis.proseLines.add(i);
  }

  const insideSidebar = (b: Box) =>
    analysis.sidebarBoxes.some((s) => b.left >= s.left - 4 && b.right <= s.right + 4 && b.top >= s.top - 4 && b.bottom <= s.bottom + 4);

  // Build barrier boxes (prose lines, headings, equations, headers/footers, isolated divider rules).
  // Sidebar interior lines are excluded here because sidebars act as horizontal domain exclusions.
  const staticBarriers: Box[] = [];
  const proseBoxes: Box[] = [];
  const figureTextLines: Line[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (captionLineSet.has(i)) continue;
    if (insideSidebar(lines[i])) continue;
    if (analysis.headerFooter.has(i) || analysis.equationLines.has(i) || analysis.headingLines.has(i) || analysis.proseLines.has(i)) {
      staticBarriers.push(lines[i]);
      if (analysis.proseLines.has(i)) proseBoxes.push(lines[i]);
    } else {
      figureTextLines.push(lines[i]);
    }
  }
  for (const idx of analysis.isolatedRules) staticBarriers.push(rulePaths[idx]);

  // Identify thin top/bottom running page banners (e.g. journal header colored strips) as barriers
  // rather than figure graphics.
  const headerFooterBoxes = [...analysis.headerFooter].map((idx) => lines[idx]);
  const topBannerLimit = Math.min(72, page.height * 0.092);
  const bottomBannerLimit = page.height - Math.min(54, page.height * 0.072);
  const isPageBanner = (b: Box) => {
    const col = columnOf(b, analysis.columns);
    if (b.bottom <= topBannerLimit && height(b) <= 44) {
      if (b.bottom <= Math.min(46, page.height * 0.062)) return true;
      if (height(b) <= 3.2 && width(b) >= col.contentWidth * 0.45) return true;
      if (headerFooterBoxes.some((hf) => overlapX(hf, b) > -12 && overlapY(hf, b) > -10)) return true;
      if (b.top <= 42 && height(b) <= 36 && width(b) >= col.contentWidth * 0.45) return true;
    }
    if (b.top >= bottomBannerLimit && height(b) <= 44) {
      if (height(b) <= 3.2 && width(b) >= col.contentWidth * 0.45) return true;
      return (
        b.top >= page.height - Math.min(42, page.height * 0.058) || headerFooterBoxes.some((hf) => overlapX(hf, b) > -12 && overlapY(hf, b) > -10)
      );
    }
    return false;
  };
  const headingBoxes = [...analysis.headingLines].map((idx) => lines[idx]);
  const isHeadingBanner = (b: Box) => {
    const col = columnOf(b, analysis.columns);
    if (height(b) > 36 || width(b) < col.contentWidth * 0.65) return false;
    return headingBoxes.some(
      (h) => h.left >= b.left - 4 && h.left <= b.left + 36 && h.right <= b.right + 4 && h.top >= b.top - 4 && h.bottom <= b.bottom + 4
    );
  };
  // Filter rotated edge watermarks / download timestamps in outer page margins.
  const isMarginWatermark = (rt: RotatedText) =>
    rt.left < page.width * 0.032 || rt.right > page.width * 0.968 || /\b(?:downloaded|licensed|copyright|\d{2}:\d{2}:\d{2})\b/i.test(rt.text);
  const figureRotated = rotated.filter((rt) => !isMarginWatermark(rt) && !insideSidebar(rt));

  const primitives: GraphicPrimitive[] = [];
  for (let i = 0; i < images.length; i++) {
    primitives.push({ ...images[i], kind: 'image', index: i, pixels: images[i].pixels });
  }
  for (let i = 0; i < smallImages.length; i++) {
    if (!isPageBanner(smallImages[i]) && !insideSidebar(smallImages[i])) primitives.push({ ...smallImages[i], kind: 'smallImage', index: i });
  }
  for (let i = 0; i < inkPaths.length; i++) {
    const p = inkPaths[i];
    if (insideSidebar(p)) continue;
    // Ignore tiny inline vector glyphs (e.g. angle/radical symbols) sitting directly inside prose text.
    if (width(p) < 28 && height(p) < 20 && proseBoxes.some((pb) => overlapX(pb, p) > 0 && overlapY(pb, p) > 0)) continue;
    if (isPageBanner(p) || isHeadingBanner(p)) {
      staticBarriers.push(p);
    } else {
      primitives.push({ ...p, kind: 'ink', index: i });
    }
  }
  for (let i = 0; i < rulePaths.length; i++) {
    const r = rulePaths[i];
    if (!analysis.isolatedRules.has(i) && !isPageBanner(r) && !insideSidebar(r)) {
      primitives.push({ ...r, kind: 'rule', index: i });
    }
  }
  const primId = (p: GraphicPrimitive) => p.kind + ':' + p.index;

  function captionDomain(c: Caption): [number, number] {
    const pageHalfLeft = analysis.spreadSplit && (c.left + c.right) / 2 >= analysis.spreadSplit ? analysis.spreadSplit : 0;
    const pageHalfRight = analysis.spreadSplit && (c.left + c.right) / 2 < analysis.spreadSplit ? analysis.spreadSplit : page.width;
    const halfCols = analysis.columns.filter((col) => col.left >= pageHalfLeft - 1 && col.right <= pageHalfRight + 1);
    const spannedCols = halfCols.filter((col) => overlapX(c, col) > Math.min(width(c) * 0.15, 16));
    let domL = spannedCols.length ? Math.min(...spannedCols.map((col) => col.left)) : pageHalfLeft;
    let domR = spannedCols.length ? Math.max(...spannedCols.map((col) => col.right)) : pageHalfRight;

    // If a short left/right-aligned caption sits inside one column of a multi-column page,
    // only expand across the column gutter when a graphic on the caption's primary side
    // crosses the gutter AND the adjacent column has no prose/caption conflict at that y-band.
    if (spannedCols.length === 1 && halfCols.length > 1) {
      const sideCheck = (p: GraphicPrimitive) =>
        c.table ? p.top >= c.bottom - 4 && p.top - c.bottom <= 60 : p.bottom <= c.top + 4 && c.top - p.bottom <= 60;
      const crossing = primitives.find(
        (p) =>
          (p.kind === 'image' || p.kind === 'ink') &&
          sideCheck(p) &&
          ((p.left < domR - 12 && p.right > domR + 12) || (p.left < domL - 12 && p.right > domL + 12))
      );
      if (crossing) {
        const adjLeft = crossing.right > domR + 12 ? domR : pageHalfLeft;
        const adjRight = crossing.right > domR + 12 ? pageHalfRight : domL;
        const adjConflict =
          staticBarriers.some((b) => overlapX(b, { left: adjLeft, right: adjRight }) > 12 && overlapY(b, crossing) > 0) ||
          captions.some((o) => o !== c && overlapX(o, { left: adjLeft, right: adjRight }) > 12 && overlapY(o, crossing) > -24);
        if (!adjConflict) {
          domL = pageHalfLeft;
          domR = pageHalfRight;
        }
      }
    }

    // Split horizontally against any sibling caption on roughly the same baseline.
    for (const other of captions) {
      if (other === c) continue;
      if (overlapY(c, other) <= -8 && Math.abs(c.top - other.top) > 22) continue;
      if (other.right <= c.left) domL = Math.max(domL, (other.right + c.left) / 2);
      else if (other.left >= c.right) domR = Math.min(domR, (c.right + other.left) / 2);
    }
    return [domL, domR];
  }

  // Clip a candidate zone horizontally outside any shaded margin sidebar box that actually
  // overlaps that zone vertically (so a sidebar below a figure never clips the figure above it).
  function clipZoneAroundSidebars(zone: Box, c: Caption): Box {
    let { left, right } = zone;
    for (const sb of analysis.sidebarBoxes) {
      if (overlapY(zone, sb) <= 8) continue;
      if (sb.right <= c.left + 4 && sb.right > left) left = sb.right + 2;
      else if (sb.left >= c.right - 4 && sb.left < right) right = sb.left - 2;
    }
    return { ...zone, left, right };
  }

  function verticalBarriersFor(c: Caption, xLeft: number, xRight: number, extraBarriers: Box[]): { topAbove: number; bottomBelow: number } {
    let topAbove = 0;
    let bottomBelow = page.height;
    const band: Box = { left: xLeft, top: 0, right: xRight, bottom: page.height };
    const check = (b: Box) => {
      const ov = overlapX(b, band);
      if (ov <= Math.min(width(b) * 0.25, 14)) return;
      if (b.bottom <= c.top + 2) topAbove = Math.max(topAbove, b.bottom);
      if (b.top >= c.bottom - 2) bottomBelow = Math.min(bottomBelow, b.top);
    };
    for (const b of staticBarriers) check(b);
    for (const other of captions) {
      if (other === c) continue;
      check(other);
    }
    for (const b of extraBarriers) check(b);
    return { topAbove, bottomBelow };
  }

  function sideVerticalBounds(
    c: Caption,
    xLeft: number,
    xRight: number,
    claimedRegions: Box[],
    claimedPrims: Set<string>
  ): { top: number; bottom: number } {
    let top = 0;
    let bottom = page.height;
    const band: Box = { left: xLeft, top: 0, right: xRight, bottom: page.height };
    const check = (b: Box, isCaptionOrClaim = false) => {
      const ov = overlapX(b, band);
      if (ov <= Math.min(width(b) * 0.25, 14)) return;
      if (b.bottom <= c.top + (isCaptionOrClaim ? 2 : 12)) top = Math.max(top, b.bottom);
      if (b.top >= c.bottom - (isCaptionOrClaim ? 2 : 6)) bottom = Math.min(bottom, b.top);
    };
    for (const b of staticBarriers) check(b);
    for (const cr of claimedRegions) check(cr, true);

    let nextCapBelow: Caption | undefined;
    for (const other of captions) {
      if (other === c) continue;
      const sameCorridor = overlapX(other, c) > 0 || overlapX(other, band) > 10;
      if (!sameCorridor) continue;
      if (other.bottom <= c.top - 4) top = Math.max(top, other.bottom + 2);
      if (other.top >= c.bottom + 4 && (!nextCapBelow || other.top < nextCapBelow.top)) {
        nextCapBelow = other;
      }
    }

    if (nextCapBelow) {
      bottom = Math.min(bottom, nextCapBelow.top - 1);
      // When another caption sits below a side caption, stop at the first horizontal whitespace gap
      // (>= 12pt) below c.bottom so a bottom-aligned side caption cannot steal the top of the next figure.
      const corridorPrims = primitives.filter(
        (p) => !claimedPrims.has(primId(p)) && p.kind !== 'rule' && p.right > xLeft && p.left < xRight && p.bottom >= c.top - 18 && p.top <= bottom
      );
      const hasGraphicAboveCaptionBottom = corridorPrims.some((p) => p.top < c.bottom);
      if (hasGraphicAboveCaptionBottom) {
        // Project vertical intervals of corridor primitives + figure text to find the first clear gap >= 12pt below c.bottom.
        const intervals: [number, number][] = corridorPrims.map((p) => [p.top, p.bottom]);
        for (const l of figureTextLines) {
          if (l.right > xLeft && l.left < xRight && l.bottom >= c.top - 18 && l.top <= bottom) intervals.push([l.top, l.bottom]);
        }
        for (const rt of figureRotated) {
          if (rt.right > xLeft && rt.left < xRight && rt.bottom >= c.top - 18 && rt.top <= bottom) intervals.push([rt.top, rt.bottom]);
        }
        intervals.sort((a, b) => a[0] - b[0]);
        let mergedEnd = c.top;
        for (const [s, e] of intervals) {
          if (s >= c.bottom - 2 && s - mergedEnd >= 12) {
            bottom = Math.min(bottom, (mergedEnd + s) / 2);
            break;
          }
          if (e > mergedEnd) mergedEnd = e;
        }
        // Even if no lower graphic exists yet, cap bottom near c.bottom + 24 when a caption sits below.
        if (mergedEnd <= c.bottom + 24) bottom = Math.min(bottom, Math.max(mergedEnd + 4, c.bottom + 20));
      }
    }
    return { top, bottom };
  }

  // Build a figure candidate inside `zone` anchored to caption `c`.
  function buildCandidate(c: Caption, placement: Placement, zone: Box, claimedPrims: Set<string>, allBarriers: Box[]): CandidateZone | null {
    if (width(zone) < 16 || height(zone) < 12) return null;

    const inZonePrims = primitives.filter((p) => {
      if (claimedPrims.has(primId(p))) return false;
      const cx = (p.left + p.right) / 2;
      const cy = (p.top + p.bottom) / 2;
      return cx >= zone.left - 1 && cx <= zone.right + 1 && cy >= zone.top + 0.5 && cy <= zone.bottom - 0.5;
    });
    const nonRulePrims = inZonePrims.filter((p) => p.kind !== 'rule');
    if (!nonRulePrims.length) return null;

    const zonePrims = inZonePrims.filter((p) => {
      if (p.kind !== 'rule') return true;
      return nonRulePrims.some((g) => overlapX(g, p) > -16 && overlapY(g, p) > -24);
    });

    const rawClusters = clusterBoxes(zonePrims, 14, 14);
    const clusters: VisualCluster[] = rawClusters.map(({ box, members }) => {
      const imageIndices = members.filter((m) => m.kind === 'image').map((m) => m.index);
      const hasInk = members.some((m) => m.kind === 'ink' || m.kind === 'smallImage');
      const singlePixels = members.length === 1 && members[0].kind === 'image' ? members[0].pixels : undefined;
      return {
        ...box,
        hasImage: imageIndices.length > 0,
        hasInk,
        imageIndices,
        pathCount: members.length,
        pixels: singlePixels,
      };
    });

    const zoneTexts: (Box & { text: string; size: number; isPanel: boolean; rotated: boolean })[] = [];
    for (const l of figureTextLines) {
      const cx = (l.left + l.right) / 2;
      const cy = (l.top + l.bottom) / 2;
      if (cx >= zone.left - 1 && cx <= zone.right + 1 && cy >= zone.top + 0.5 && cy <= zone.bottom - 0.5) {
        if (allBarriers.some((b) => overlapX(b, l) > 0 && overlapY(b, l) > 0)) continue;
        zoneTexts.push({
          left: l.left,
          top: l.top,
          right: l.right,
          bottom: Math.min(zone.bottom, l.bottom + l.size * 0.22),
          text: l.text,
          size: l.size,
          isPanel: /^\([a-z]\)(?:\s|$)/i.test(l.text.trim()) && l.text.length <= 65,
          rotated: false,
        });
      }
    }
    for (const rt of figureRotated) {
      const cx = (rt.left + rt.right) / 2;
      const cy = (rt.top + rt.bottom) / 2;
      if (cx >= zone.left - 1 && cx <= zone.right + 1 && cy >= zone.top + 0.5 && cy <= zone.bottom - 0.5) {
        if (allBarriers.some((b) => overlapX(b, rt) > 0 && overlapY(b, rt) > 0)) continue;
        zoneTexts.push({ ...rt, isPanel: false, rotated: true });
      }
    }

    const expandedClusters: { base: VisualCluster; ext: Box; members: GraphicPrimitive[] }[] = clusters.map((cl, idx) => {
      let ext: Box = { left: cl.left, top: cl.top, right: cl.right, bottom: cl.bottom };
      for (let pass = 0; pass < 2; pass++) {
        for (const t of zoneTexts) {
          const padX = t.rotated ? 16 : Math.max(16, t.size * 2.0);
          const padY = t.isPanel ? 30 : t.rotated ? 18 : Math.max(16, t.size * 2.0);
          if (overlapX(ext, t) >= -padX && overlapY(ext, t) >= -padY) {
            ext = union(ext, t);
          }
        }
      }
      return { base: cl, ext, members: rawClusters[idx].members };
    });

    const gapToCap = (b: Box) => {
      if (placement === 'above') return c.top - b.bottom;
      if (placement === 'below') return b.top - c.bottom;
      if (placement === 'left') return c.left - b.right;
      return b.left - c.right;
    };

    const maxAnchorGap =
      placement === 'left' || placement === 'right' ? Math.max(125, width(zone) * 0.45, page.width * 0.24) : Math.max(68, c.size * 7.5);

    const eligible = expandedClusters.filter((ec) => {
      const g = gapToCap(ec.ext);
      if (g < -6 || g > maxAnchorGap) return false;
      if (placement === 'left' || placement === 'right') {
        return ec.ext.bottom >= c.top - 26 && ec.ext.top <= c.bottom + 18;
      }
      return true;
    });
    if (!eligible.length) return null;

    const minGap = Math.min(...eligible.map((ec) => Math.max(0, gapToCap(ec.ext))));
    const selected = new Set<number>();
    for (let i = 0; i < expandedClusters.length; i++) {
      const ec = expandedClusters[i];
      const g = gapToCap(ec.ext);
      if (g >= -6 && g <= Math.max(minGap + 28, placement === 'left' || placement === 'right' ? maxAnchorGap : 48)) {
        if (placement === 'left' || placement === 'right') {
          if (ec.ext.bottom >= c.top - 26 && ec.ext.top <= c.bottom + 18) selected.add(i);
        } else {
          selected.add(i);
        }
      }
    }
    if (!selected.size) return null;

    const multiPanel = captionMentionsMultiPanel(c.text);
    const maxRowGap = multiPanel ? Math.max(95, page.height * 0.16) : Math.max(72, page.height * 0.11);

    let grew = true;
    while (grew) {
      grew = false;
      let curExt: Box | null = null;
      for (const idx of selected) {
        curExt = curExt ? union(curExt, expandedClusters[idx].ext) : { ...expandedClusters[idx].ext };
      }
      if (!curExt) break;
      for (let i = 0; i < expandedClusters.length; i++) {
        if (selected.has(i)) continue;
        const ec = expandedClusters[i];
        const tinyEdge =
          width(ec.base) < page.width * 0.14 &&
          height(ec.base) < page.height * 0.1 &&
          (ec.base.top < page.height * 0.12 || ec.base.bottom > page.height * 0.9) &&
          Math.max(-overlapY(curExt, ec.ext), 0) > 40;
        if (tinyEdge) continue;

        // Guard against absorbing a cluster that clearly belongs to another sibling caption in a different column.
        const belongsToOtherCap = captions.some(
          (o) =>
            o !== c &&
            overlapX(o, ec.ext) > Math.min(width(o), width(ec.ext)) * 0.35 &&
            overlapX(c, ec.ext) <= 0 &&
            ((o.top >= ec.ext.bottom - 4 && o.top - ec.ext.bottom <= 48) || (ec.ext.top >= o.bottom - 4 && ec.ext.top - o.bottom <= 48))
        );
        if (belongsToOtherCap) continue;

        const sameRow = overlapY(curExt, ec.ext) > -14;
        const vGap = Math.max(curExt.top - ec.ext.bottom, ec.ext.top - curExt.bottom, 0);
        const sideLowerGuard = placement !== 'left' && placement !== 'right' ? true : ec.base.top <= c.bottom + 4 || ec.ext.bottom <= c.bottom + 18;
        const stackedRow = vGap <= maxRowGap && sideLowerGuard;
        if ((sameRow && sideLowerGuard) || stackedRow) {
          selected.add(i);
          grew = true;
        }
      }
    }

    const claimedIds = new Set<string>();
    const imageIds: number[] = [];
    let graphicBox: Box | null = null;
    let totalMembers = 0;
    let singlePixels: [number, number] | undefined;

    for (const idx of selected) {
      const ec = expandedClusters[idx];
      graphicBox = graphicBox ? union(graphicBox, ec.base) : { left: ec.base.left, top: ec.base.top, right: ec.base.right, bottom: ec.base.bottom };
      for (const m of ec.members) {
        claimedIds.add(primId(m));
        totalMembers++;
        if (m.kind === 'image') imageIds.push(m.index);
      }
      if (ec.base.pixels) singlePixels = ec.base.pixels;
    }
    if (!graphicBox) return null;

    let region: Box = { ...graphicBox };
    let textExpanded = false;
    for (let pass = 0; pass < 3; pass++) {
      let addedText = false;
      for (const t of zoneTexts) {
        if (!t.rotated && !t.isPanel && width(t) > Math.max(width(graphicBox) * 1.45, width(zone) * 0.88) && t.text.length > 45) continue;
        // Allow slightly wider horizontal attachment for vertically aligned side legends inside
        // the same barrier-free figure band (e.g. key lists beside diagrams).
        const besideGraphic = !t.rotated && t.top >= graphicBox.top - 8 && t.bottom <= graphicBox.bottom + 8 && width(t) < width(zone) * 0.52;
        const padX = t.rotated ? 16 : t.isPanel ? 12 : besideGraphic ? Math.max(38, t.size * 4.2) : Math.max(18, t.size * 2.4);
        const padY = t.isPanel ? 34 : t.rotated ? 20 : Math.max(18, t.size * 2.4);
        if (overlapX(region, t) < -padX || overlapY(region, t) < -padY) continue;
        const expanded = union(region, t);
        if (width(expanded) > width(region) + 0.5 || height(expanded) > height(region) + 0.5) {
          region = expanded;
          textExpanded = true;
          addedText = true;
        }
      }
      if (!addedText) break;
    }

    region = clampBox(region, zone);
    if (width(region) < 20 || height(region) < 14 || width(region) * height(region) < 500) return null;

    const singleRasterPixels = !textExpanded && totalMembers === 1 && imageIds.length === 1 && singlePixels ? singlePixels : undefined;

    const rawGap = Math.max(0, gapToCap(graphicBox));
    const extGap = Math.max(0, gapToCap(region));

    return {
      placement,
      zone,
      region,
      safeBounds: { ...zone },
      claimedIds,
      imageIds,
      singleRasterPixels,
      gapToCaption: extGap,
      hasTextBridge: rawGap > extGap + 4,
    };
  }

  // Mark pure-text tables as barriers so nearby figures cannot bleed into table content.
  const tableBarriers: Box[] = [];
  const pureTextTables = new Set<Caption>();
  for (const c of captions) {
    if (!c.table) continue;
    const pageHalfLeft = analysis.spreadSplit && (c.left + c.right) / 2 >= analysis.spreadSplit ? analysis.spreadSplit : 0;
    const pageHalfRight = analysis.spreadSplit && (c.left + c.right) / 2 < analysis.spreadSplit ? analysis.spreadSplit : page.width;
    const [domL, domR] = captionDomain(c);
    // Stop table scan at the next formal caption or next raster image below the table,
    // NOT at tabular cell rows inside the table itself.
    let tableLimitY = page.height;
    for (const other of captions) {
      if (other !== c && other.top > c.bottom && overlapX(other, { left: pageHalfLeft, right: pageHalfRight }) > 12) {
        tableLimitY = Math.min(tableLimitY, other.top);
      }
    }
    const belowBand: Box = { left: domL, top: c.bottom, right: domR, bottom: tableLimitY };
    const hasRasterBelow = images.some((im) => {
      const cx = (im.left + im.right) / 2;
      return cx >= belowBand.left && cx <= belowBand.right && im.top >= c.bottom - 4 && im.top - c.bottom <= 55;
    });
    const hasAboveRaster = images.some((im) => overlapX(im, c) > 0 && im.bottom <= c.top + 4 && c.top - im.bottom <= 48);
    if (!hasRasterBelow && !hasAboveRaster) {
      pureTextTables.add(c);
      // Stop table rule scan before any raster or vector figure placed below the table.
      let ruleLimitY = tableLimitY;
      for (const im of images) {
        if (im.top > c.bottom + 15 && overlapX(im, { left: pageHalfLeft, right: pageHalfRight }) > 20) {
          ruleLimitY = Math.min(ruleLimitY, im.top - 2);
        }
      }
      const candidateRules = rulePaths
        .filter(
          (r) => height(r) <= 3.2 && r.left >= pageHalfLeft - 4 && r.right <= pageHalfRight + 4 && r.top >= c.bottom - 4 && r.bottom <= ruleLimitY
        )
        .sort((a, b) => a.top - b.top);
      if (candidateRules.length >= 2) {
        for (const p of inkPaths) {
          if (height(p) < 35 || width(p) < 35 || p.top <= candidateRules[1].bottom + 12 || p.top >= ruleLimitY) continue;
          if (overlapX(p, { left: pageHalfLeft, right: pageHalfRight }) <= 20) continue;
          const prevRule = [...candidateRules].reverse().find((r) => r.bottom < p.top - 10);
          if (!prevRule) continue;
          const hasTextInGap = lines.some(
            (l) => l.top >= prevRule.bottom - 2 && l.bottom <= p.top + 2 && overlapX(l, { left: pageHalfLeft, right: pageHalfRight }) > 12
          );
          if (!hasTextInGap) ruleLimitY = Math.min(ruleLimitY, p.top - 2);
        }
      }
      const tableRules = candidateRules.filter((r) => r.bottom <= ruleLimitY);
      if (tableRules.length >= 2) {
        const tLeft = Math.min(domL, ...tableRules.map((r) => r.left));
        const tRight = Math.max(domR, ...tableRules.map((r) => r.right));
        const tTop = Math.min(c.bottom, ...tableRules.map((r) => r.top));
        const tBot = Math.max(...tableRules.map((r) => r.bottom));
        tableBarriers.push({ left: tLeft, top: tTop, right: tRight, bottom: tBot });
      }
    }
  }

  const claimedPrims = new Set<string>();
  const claimedImageSet = new Set<number>();
  const claimedRegions: Box[] = [];
  const figures: FigureRegion[] = [];

  for (const c of captions) {
    if (pureTextTables.has(c)) continue;
    const [domL, domR] = captionDomain(c);
    const allBarriers: Box[] = [...staticBarriers, ...tableBarriers, ...captions];
    const { topAbove, bottomBelow } = verticalBarriersFor(c, domL, domR, [...tableBarriers, ...claimedRegions]);

    const aboveZone = clipZoneAroundSidebars({ left: domL, top: topAbove, right: domR, bottom: Math.max(topAbove, c.top - 1) }, c);
    const belowZone = clipZoneAroundSidebars({ left: domL, top: Math.min(bottomBelow, c.bottom + 1), right: domR, bottom: bottomBelow }, c);

    const aboveCand = buildCandidate(c, 'above', aboveZone, claimedPrims, allBarriers);
    const belowCand = buildCandidate(c, 'below', belowZone, claimedPrims, allBarriers);

    // Side-caption candidates (LEFT or RIGHT of caption within the same column/page-half).
    let leftCand: CandidateZone | null = null;
    let rightCand: CandidateZone | null = null;
    if (!c.table) {
      const aboveOverlapsCaption = aboveCand ? overlapX(aboveCand.region, c) > 6 : false;
      const aboveStraddlesCaption = aboveCand ? aboveCand.region.left < c.left - 4 && aboveCand.region.right > c.right + 4 : false;
      if (!aboveOverlapsCaption && !aboveStraddlesCaption) {
        if (c.left - domL >= 42) {
          const sv = sideVerticalBounds(c, domL, c.left - 1, claimedRegions, claimedPrims);
          const leftZone = clipZoneAroundSidebars({ left: domL, top: sv.top, right: c.left - 1, bottom: sv.bottom }, c);
          leftCand = buildCandidate(c, 'left', leftZone, claimedPrims, allBarriers);
        }
        if (domR - c.right >= 42) {
          const sv = sideVerticalBounds(c, c.right + 1, domR, claimedRegions, claimedPrims);
          const rightZone = clipZoneAroundSidebars({ left: c.right + 1, top: sv.top, right: domR, bottom: sv.bottom }, c);
          rightCand = buildCandidate(c, 'right', rightZone, claimedPrims, allBarriers);
        }
      }
    }

    const chosen: CandidateZone | null = c.table
      ? (belowCand ?? aboveCand)
      : leftCand || rightCand
        ? leftCand && rightCand
          ? leftCand.gapToCaption <= rightCand.gapToCaption
            ? leftCand
            : rightCand
          : (leftCand ?? rightCand)!
        : (aboveCand ?? belowCand);

    if (!chosen) continue;

    for (const id of chosen.claimedIds) claimedPrims.add(id);
    for (const idx of chosen.imageIds) claimedImageSet.add(idx);
    claimedRegions.push(chosen.region);

    const fig: FigureRegion = {
      left: chosen.region.left,
      top: chosen.region.top,
      right: chosen.region.right,
      bottom: chosen.region.bottom,
      caption: c.text,
    };
    if (chosen.singleRasterPixels) fig.pixels = chosen.singleRasterPixels;
    safeBoundsMap.set(fig, chosen.safeBounds);
    figures.push(fig);
  }

  // Preserve unclaimed standalone raster images (for the manual picker and cross-page panels).
  for (let i = 0; i < images.length; i++) {
    if (claimedImageSet.has(i)) continue;
    const box = images[i];
    if (figures.some((f) => overlapX(f, box) >= width(box) * 0.98 && f.top <= box.top + 1 && f.bottom >= box.bottom - 1)) continue;
    const fig: FigureRegion = { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
    if (box.pixels) fig.pixels = box.pixels;
    figures.push(fig);
  }

  // Annotate subfigure panels and decorative-image flags.
  for (const figure of figures) {
    const sb = safeBoundsMap.get(figure);
    const panelLines = lines.filter((l, idx) => {
      if (captionLineSet.has(idx) || analysis.proseLines.has(idx) || analysis.headingLines.has(idx) || analysis.headerFooter.has(idx)) return false;
      const trimmed = l.text.trim();
      if (!/^\([a-l]\)(?:\s|$)/i.test(trimmed) || trimmed.length > 65) return false;
      if (sb && (l.bottom > sb.bottom + 1 || l.right > sb.right + 1 || l.left < sb.left - 1)) return false;
      return l.top >= figure.top - 2 && l.bottom <= figure.bottom + 32 && overlapX(figure, l) > 0;
    });
    const panels = [...new Set(panelLines.map((l) => l.text.trim()[1].toLowerCase()))];
    if (panels.length) {
      figure.panels = panels;
      for (const l of panelLines) {
        if (l.top >= figure.bottom - 1 && l.bottom <= figure.bottom + 32) {
          const expanded = union(figure, l);
          if (width(expanded) > width(figure) + 0.5 || height(expanded) > height(figure) + 0.5) delete figure.pixels;
          Object.assign(figure, expanded);
        }
      }
    }
    if (!figure.caption && looksDecorative(figure, page, lines, figures)) figure.filtered = true;
  }

  return figures.sort(byPosition);
}

export function agentFigureSize(region: FigureRegion) {
  const [w, h] = region.pixels ?? [width(region), height(region)];
  const scale = 1248 / Math.max(w, h);
  const ratio = region.pixels ? Math.min(1, scale) : scale;
  return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) };
}

export function numberedFigures(pages: Map<number, FigureRegion[]>) {
  const entries = [];
  for (const [pageNumber, regions] of pages) {
    for (const region of regions) {
      if (!region.caption) continue;
      const label = figureLabel(region.caption, true);
      if (!label) continue;
      const parts = [{ pageNumber, region }];
      const previous = pages.get(pageNumber - 1)?.at(-1);
      // A caption under panel (b) on the next page can cover an uncaptioned
      // (a) at the foot of the previous page. Do not join mere text references.
      if (previous && !previous.caption && previous.panels?.at(-1) === 'a' && region.panels?.[0] === 'b' && region === regions[0])
        parts.unshift({ pageNumber: pageNumber - 1, region: previous });
      entries.push({
        figureNumber: label.number,
        caption: region.caption,
        pageNumber: parts[0].pageNumber,
        pageNumbers: parts.map((p) => p.pageNumber),
        parts,
      });
    }
  }
  return entries;
}
