// SPDX-License-Identifier: AGPL-3.0-only
/** All geometry uses the rotated PDF.js viewport at scale 1, with y increasing downwards. */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}
interface Line extends Box {
  text: string;
  size: number;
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
}
interface PageLayout {
  pageNumber?: number;
  totalPages?: number;
  width: number;
  height: number;
  transform: number[];
  text: TextItem[];
  operators: { fnArray: number[]; argsArray: any[][] };
}

// PDF.js OPS values shared by the Zotero 7–10 readers.
const enum Op {
  Save = 10,
  Restore = 11,
  Transform = 12,
  FormBegin = 74,
  FormEnd = 75,
  Mask = 83,
  Image = 85,
  Inline = 86,
  InlineGroup = 87,
  Repeat = 88,
  Path = 91,
}

function multiply([a, b, c, d, e, f]: number[], [g, h, i, j, k, l]: number[]) {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f];
}

function bounds([a, b, c, d, e, f]: number[], [x, y, u, v]: number[]): Box {
  const xs = [a * x, a * u],
    ys = [b * x, b * u],
    xt = [c * y, c * v],
    yt = [d * y, d * v];
  return {
    left: e + Math.min(...xs) + Math.min(...xt),
    right: e + Math.max(...xs) + Math.max(...xt),
    top: f + Math.min(...ys) + Math.min(...yt),
    bottom: f + Math.max(...ys) + Math.max(...yt),
  };
}

const width = (b: Box) => b.right - b.left;
const height = (b: Box) => b.bottom - b.top;
const overlap = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left);
const union = (a: Box, b: Box): Box => ({
  left: Math.min(a.left, b.left),
  top: Math.min(a.top, b.top),
  right: Math.max(a.right, b.right),
  bottom: Math.max(a.bottom, b.bottom),
});
const byPosition = (a: Box, b: Box) => a.top - b.top || a.left - b.left;
function joinText(a: string, b: string) {
  if (/[a-z]-$/i.test(a) && /^[a-z]/.test(b)) return a.slice(0, -1) + b;
  return a + (/[\u3400-\u9fff]$/.test(a) || /^[\u3400-\u9fff，。、：；]/.test(b) ? '' : ' ') + b;
}

// PDF.js can split even the prefix "Fig. 1" across several font runs.
// Group baselines first, then split at column gutters on each baseline.
function linesOf(page: PageLayout) {
  const runs: Line[] = [];
  for (const item of page.text) {
    const text = item.str?.trim();
    if (!text) continue;
    const [a, b, c, d, x, y] = multiply(page.transform, item.transform);
    if (a <= 0 || Math.abs(b) > a * 0.2) continue;
    const size = Math.hypot(c, d);
    const w = item.width * Math.hypot(page.transform[0], page.transform[1]);
    runs.push({ text, size, left: x, right: x + w, top: y - size, bottom: y });
  }
  runs.sort((a, b) => a.bottom - b.bottom);
  const lines: Line[] = [];
  for (let i = 0; i < runs.length; ) {
    const start = i++;
    while (i < runs.length && runs[i].bottom - runs[start].bottom < Math.max(1.5, runs[start].size * 0.28)) i++;
    let prev: Line | undefined;
    for (const run of runs.slice(start, i).sort((a, b) => a.left - b.left)) {
      const gap = prev ? run.left - prev.right : Infinity;
      if (prev && gap < Math.max(8, prev.size * 1.15)) {
        prev.text = gap < prev.size * 0.13 ? prev.text + run.text : joinText(prev.text, run.text);
        prev.right = Math.max(prev.right, run.right);
      } else {
        prev = run;
        lines.push(run);
      }
    }
  }
  return lines;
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
}

function captionsOf(lines: Line[]) {
  const captions: Caption[] = [];
  for (const [index, line] of lines.entries()) {
    const table = line.text.match(tableStart);
    const prefix = table ?? line.text.match(figureStart);
    if (
      !prefix ||
      /^\s*(?:\([a-z]\)\s*(?:and|shows?)\b|with\s+Equation\b|shows?\b|illustrates?\b|depicts?\b|presents?\b|summarizes?\b|lists?\b|compares?\b|is\b|所示|显示|展示|中|列出|给出)/i.test(
        line.text.slice(prefix[0].length)
      )
    )
      continue;
    const caption = { ...line, table: !!table };
    for (let i = index + 1; i < lines.length; i++) {
      const next = lines[i];
      const dy = (next.bottom - caption.bottom) / line.size;
      if (dy > 1.58) break;
      if (dy < 0.68 || overlap(caption, next) <= 0) continue;
      const centered = Math.abs(next.left + next.right - line.left - line.right) < line.size * 3;
      if (
        figureStart.test(next.text) ||
        tableStart.test(next.text) ||
        Math.abs(next.size - line.size) > line.size * 0.14 ||
        (!centered && Math.abs(next.left - line.left) > line.size * 2)
      )
        break;
      Object.assign(caption, union(caption, next));
      caption.text = joinText(caption.text, next.text);
    }
    captions.push(caption);
  }
  return captions;
}

function adjacentCaption(line: Line, box: Box, gap: number) {
  // A short, left-aligned caption can overlap only the edge of a centered plot.
  return gap >= -3 && gap <= Math.max(42, line.size * 5) && overlap(line, box) >= Math.min(width(line), width(box)) / 3;
}

// Resolve headings in reading order. In a stack, once the preceding image
// has a heading, the next caption belongs to the following image. Only
// horizontally overlapping candidates participate, so columns can differ.
function headingsOf(captions: Caption[], candidates: Box[]) {
  const headings = new Set<Caption>();
  const headed = new Set<Box>();
  for (const line of captions) {
    const following = candidates.filter((box) => adjacentCaption(line, box, box.top - line.bottom));
    if (!following.length) continue;
    // With no other evidence, figures use bottom captions and tables use top captions.
    if (!line.table && candidates.some((box) => !headed.has(box) && adjacentCaption(line, box, line.top - box.bottom))) continue;
    headings.add(line);
    for (const box of following) headed.add(box);
  }
  return headings;
}

function graphics(page: PageLayout, includePaths: boolean) {
  let matrix = page.transform;
  const stack: number[][] = [];
  const images: Box[] = [],
    paths: Box[] = [];
  function add(m: number[], rect = [0, 0, 1, 1], vector = false, pixels?: [number, number]) {
    const box = bounds(m, rect);
    box.left = Math.max(0, box.left);
    box.top = Math.max(0, box.top);
    box.right = Math.min(page.width, box.right);
    box.bottom = Math.min(page.height, box.bottom);
    const w = width(box),
      h = height(box);
    if (!(w >= 0 && h >= 0) || (w > page.width * 0.94 && h > page.height * 0.94)) return;
    if (vector) {
      if (w + h > 2 && paths.length < 20000) paths.push(box);
    } else if (w >= 24 && h >= 24 && w * h >= 1600) {
      if (pixels && pixels[0] > 0 && pixels[1] > 0) Object.assign(box, { pixels: Math.abs(m[1]) > Math.abs(m[0]) ? [pixels[1], pixels[0]] : pixels });
      images.push(box);
    }
  }
  const { fnArray, argsArray } = page.operators;
  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case Op.Save:
        stack.push(matrix);
        break;
      case Op.FormBegin:
        stack.push(matrix);
        if (args[0]) matrix = multiply(matrix, args[0]);
        break;
      case Op.Restore:
      case Op.FormEnd:
        matrix = stack.pop() ?? page.transform;
        break;
      case Op.Transform:
        matrix = multiply(matrix, args);
        break;
      case Op.Mask:
      case Op.Image:
      case Op.Inline:
        add(matrix, undefined, false, [args[1] ?? args[0]?.width, args[2] ?? args[0]?.height]);
        break;
      case Op.InlineGroup:
        for (const entry of args[1]) add(multiply(matrix, entry.transform));
        break;
      case Op.Repeat: {
        const [, sx, sy, points] = args;
        for (let j = 0; j < points.length; j += 2) add(multiply(matrix, [sx, 0, 0, sy, points[j], points[j + 1]]));
        break;
      }
      case Op.Path:
        if (includePaths && args[2]?.length === 4) add(matrix, args[2], true);
        break;
    }
  }
  return { images, paths };
}

// A plot may be entirely vector paths. Join nearby marks and axes, but
// only return a vector region if a numbered caption corroborates it.
function vectorRegions(paths: Box[]) {
  const regions: Box[] = [];
  for (let box of paths.sort(byPosition)) {
    for (let i = regions.length - 1; i >= 0; i--) {
      const other = regions[i];
      if (other.bottom + 10 < box.top || overlap(other, box) < -10) continue;
      box = union(box, other);
      regions.splice(i, 1);
    }
    if (regions.length < 512) regions.push(box);
  }
  return regions.filter((b) => width(b) > 40 && height(b) > 28);
}

/** A soft filter only: the picker can reveal every candidate without rescanning. */
function looksDecorative(box: Box, page: PageLayout, lines: Line[], figures: FigureRegion[]) {
  const w = width(box) / page.width;
  const h = height(box) / page.height;
  const aspect = width(box) / height(box);
  const first = page.pageNumber === 1;
  const last = page.pageNumber !== undefined && page.totalPages !== undefined && page.pageNumber >= page.totalPages - 1;
  const edge = box.top < page.height * 0.14 || box.bottom > page.height * 0.89;
  const small = w <= 0.22 && h <= 0.2;
  const nearby = lines
    .filter((line) => line.bottom >= box.top - 42 && line.top <= box.bottom + 42 && overlap(line, box) > -90)
    .map((line) => line.text)
    .join(' ');
  const branding = /university|institute of|college of|publisher|springer|elsevier|wiley|press\b|大学|学院|研究所|出版社|校徽|校标|logo\b/i;
  const journal =
    /\b(?:journal|issn|volume|vol\.|issue|contents lists|cover image|magazine|transactions on|proceedings of)\b|期刊|杂志|封面|第.{1,6}卷/i;
  const biography =
    /\b(?:born|received (?:the|his|her)|ph\.?d|professor|biograph(?:y|ies)|research interests|about the authors?|author profiles?|(?:completed|earned|obtained) (?:his|her|a|the))\b|作者简介|作者介绍|博士|教授|研究方向/i;
  // Publisher marks, institutional crests and journal mastheads.
  if (small && (edge || branding.test(nearby) || (w < 0.11 && h < 0.09))) return true;
  if (h < 0.11 && aspect > 2.5 && (edge || (first && branding.test(nearby)))) return true;
  // Journal covers often appear as a portrait thumbnail in a first-page banner.
  if (first && aspect > 0.48 && aspect < 0.9 && (journal.test(nearby) || (w > 0.58 && h > 0.6 && lines.length < 8))) return true;
  // On narrow journal pages the same physical headshot occupies a larger
  // fraction of the page. Look for a bio column beside it, not just its size.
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

export function findPdfFigures(page: PageLayout): FigureRegion[] {
  const lines = linesOf(page);
  const captions = captionsOf(lines);
  const { images, paths } = graphics(page, captions.length > 0);
  const figures: FigureRegion[] = [];
  const assigned = new Map<Line, FigureRegion>();
  const candidates = [
    ...images,
    ...vectorRegions(paths).filter(
      (v) => !images.some((i) => v.left <= i.left + 1 && v.right >= i.right - 1 && Math.abs(i.top - v.top) < 2 && Math.abs(i.bottom - v.bottom) < 17)
    ),
  ].sort(byPosition);
  const raster = new Set(images);
  const headings = headingsOf(captions, candidates);
  for (const box of candidates) {
    let best: Line | undefined;
    let score = Infinity;
    for (const line of captions) {
      const below = line.top >= box.bottom - 3;
      if (below && headings.has(line)) continue;
      // Once a caption labels the panels above it, the next row is a new figure.
      if (!below && assigned.has(line) && assigned.get(line)!.bottom <= line.top + 3) continue;
      const gap = below ? line.top - box.bottom : box.top - line.bottom;
      if (!adjacentCaption(line, box, gap)) continue;
      const distance = gap + (below || headings.has(line) ? 0 : 12) + Math.abs(line.left + line.right - box.left - box.right) * 0.035;
      if (distance < score) {
        best = line;
        score = distance;
      }
    }
    if (!best) {
      if (raster.has(box) && !figures.some((f) => overlap(f, box) >= width(box) * 0.98 && f.top <= box.top && f.bottom >= box.bottom))
        figures.push({ ...box });
      continue;
    }
    const previous = assigned.get(best);
    if (previous) {
      Object.assign(previous, union(previous, box));
      delete previous.pixels;
    } else {
      const figure = { ...box, caption: best.text };
      assigned.set(best, figure);
      figures.push(figure);
    }
  }
  // Include adjacent axis labels without baking the caption into the image.
  for (const [ownCaption, figure] of assigned) {
    const original = { ...figure };
    for (const line of lines) {
      if (width(line) > width(original) * 0.85 || overlap(original, line) < -10 || line.top > original.bottom + 12 || line.bottom < original.top - 8)
        continue;
      // A nearby table number can otherwise look like a short axis label.
      if (
        captions.some((caption) => line.bottom >= caption.top && line.top <= caption.bottom && (caption === ownCaption || overlap(caption, line) > 0))
      )
        continue;
      const expanded = union(figure, line);
      if (width(expanded) > width(figure) + 1 || height(expanded) > height(figure) + 1) delete figure.pixels;
      Object.assign(figure, expanded);
    }
  }
  for (const figure of figures) {
    const panels = lines
      .filter((l) => l.top >= figure.top - 2 && l.bottom <= figure.bottom + 32 && overlap(figure, l) > 0 && /^\([a-z]\)(?:\s|$)/i.test(l.text))
      .map((l) => l.text[1].toLowerCase());
    if (panels.length) {
      figure.panels = panels;
      for (const l of lines)
        if (l.top >= figure.bottom - 1 && l.bottom <= figure.bottom + 32 && overlap(figure, l) > 0 && /^\([a-z]\)/i.test(l.text)) {
          Object.assign(figure, union(figure, l));
          delete figure.pixels;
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
