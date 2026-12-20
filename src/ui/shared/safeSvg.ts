import { Icons, ModelIcons } from '../../utils/icons';

export const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

export function getModelIconPath(family?: string): string {
  if (!family) return ModelIcons.custom;
  const normalizedFamily = family.toLowerCase();
  if (ModelIcons[normalizedFamily]) return ModelIcons[normalizedFamily];
  if (normalizedFamily === 'o' || normalizedFamily.startsWith('o-')) return ModelIcons.gpt;
  let lastDash = normalizedFamily.lastIndexOf('-');
  while (lastDash > 0) {
    const prefix = normalizedFamily.slice(0, lastDash);
    if (ModelIcons[prefix]) return ModelIcons[prefix];
    lastDash = normalizedFamily.lastIndexOf('-', lastDash - 1);
  }
  return ModelIcons.custom;
}

export const DEFAULT_ICON_SIZES: Record<string, number> = {
  CloseCircle: 0.875,
  Close: 1.125,
  Brain: 0.875,
  Quote: 0.75,
  Send: 1.25,
  Stop: 1.25,
};

const svgTags = new Set([
  'svg',
  'g',
  'defs',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'title',
  'desc',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'mask',
  'filter',
  'feFlood',
  'feBlend',
  'feGaussianBlur',
]);

const svgAttributes = new Set([
  'viewBox',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'fx',
  'fy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'fill',
  'fill-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'transform',
  'id',
  'class',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'gradientTransform',
  'spreadMethod',
  'preserveAspectRatio',
  'clip-path',
  'clip-rule',
  'clipPathUnits',
  'mask',
  'maskUnits',
  'maskContentUnits',
  'filter',
  'filterUnits',
  'color-interpolation-filters',
  'flood-opacity',
  'in',
  'in2',
  'result',
  'stdDeviation',
  'color',
  'role',
  'aria-hidden',
  'aria-label',
  'focusable',
]);

const svgStyleProperties = new Set([
  'fill',
  'fill-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'color',
  'clip-path',
  'mask',
  'flex',
  'flex-grow',
  'flex-shrink',
  'flex-basis',
  'line-height',
]);

export interface SafeSvgNode {
  tag: string;
  attributes: Record<string, string>;
  textContent?: string | null;
  children?: SafeSvgNode[];
}

// Keep paint references within the icon; never turn SVG markup into an active
// document or allow it to fetch external resources when creating DOM nodes.
function isLocalPaint(value: string): boolean {
  return (
    !Array.from(value).some((char) => char === '\\' || char.charCodeAt(0) < 32) &&
    !/url\s*\(/i.test(value.replace(/url\(\s*(['"]?)#[\w.-]+\1\s*\)/gi, ''))
  );
}

function toSafeNode(element: Element): SafeSvgNode | undefined {
  if (element.namespaceURI !== SVG_NAMESPACE || !svgTags.has(element.localName)) return undefined;
  const attributes: Record<string, string> = {};
  for (const attr of Array.from(element.attributes)) {
    if (!attr.namespaceURI && svgAttributes.has(attr.name) && isLocalPaint(attr.value)) attributes[attr.name] = attr.value;
  }
  const style = (element as SVGElement).style;
  const declarations: string[] = [];
  for (const name of Array.from(style)) {
    const value = style.getPropertyValue(name);
    if (svgStyleProperties.has(name) && isLocalPaint(value)) declarations.push(`${name}: ${value}`);
  }
  if (declarations.length) attributes.style = declarations.join('; ');
  if (element.localName === 'title' || element.localName === 'desc') {
    return { tag: element.localName, attributes, textContent: element.textContent };
  }
  return {
    tag: element.localName,
    attributes,
    children: Array.from(element.children)
      .map(toSafeNode)
      .filter((child): child is SafeSvgNode => !!child),
  };
}

export function parseSafeSvg(markup: string): SafeSvgNode {
  const source = /\sxmlns\s*=/.test(markup) ? markup : markup.replace('<svg', `<svg xmlns="${SVG_NAMESPACE}"`);
  const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
  const root = parsed.documentElement;
  const node = root.localName === 'svg' ? toSafeNode(root) : undefined;
  if (!node) throw new Error('Invalid SVG icon markup');
  return node;
}

function materializeNode(doc: Document, spec: SafeSvgNode): SVGElement {
  const el = doc.createElementNS(SVG_NAMESPACE, spec.tag) as SVGElement;
  for (const [name, value] of Object.entries(spec.attributes)) {
    el.setAttribute(name, value);
  }
  if (spec.textContent != null) {
    el.textContent = spec.textContent;
  } else if (spec.children) {
    for (const child of spec.children) el.appendChild(materializeNode(doc, child));
  }
  return el;
}

const parsedCache = new Map<string, SafeSvgNode>();

export function buildSafeSvgElement(doc: Document, markup: string): SVGElement {
  let spec = parsedCache.get(markup);
  if (!spec) {
    spec = parseSafeSvg(markup);
    if (parsedCache.size < 128) parsedCache.set(markup, spec);
  }
  return materializeNode(doc, spec);
}

export function resolveIconValue(input: { name?: string; markup?: string; model?: string }): { value?: string; defaultSize: number } {
  if (input.model !== undefined) {
    const trimmed = input.model.trim();
    if (trimmed.startsWith('<svg') || /^(?:chrome|resource|https?|data):/i.test(trimmed)) {
      return { value: trimmed, defaultSize: 1 };
    }
    return { value: getModelIconPath(trimmed).trim(), defaultSize: 1 };
  }
  if (input.markup !== undefined) {
    const trimmed = input.markup.trim();
    if (!trimmed) return { defaultSize: 1 };
    if (trimmed.startsWith('<svg') || /^(?:chrome|resource|https?|data):/i.test(trimmed)) {
      return { value: trimmed, defaultSize: 1 };
    }
    return resolveIconValue({ name: trimmed });
  }
  if (!input.name) return { defaultSize: 1 };
  const key = input.name;
  const markup = Object.hasOwn(Icons, key) ? Icons[key as keyof typeof Icons] : getModelIconPath(key);
  if (!markup || markup === ModelIcons.custom) return { defaultSize: DEFAULT_ICON_SIZES[key] ?? 1 };
  return { value: markup.trim(), defaultSize: DEFAULT_ICON_SIZES[key] ?? 1 };
}
