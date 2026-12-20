#!/usr/bin/env node
/**
 * Checks WCAG 2.2 contrast ratios for the color tokens of each chat skin.
 *
 * Usage: node scripts/check-skin-contrast.mjs [skin ...] [--verbose]
 * Without skin names every stylesheet in src/styles/skins/palettes is checked.
 * Text pairs need 4.5:1 (AA, 1.4.3); the `contrast` skin needs 7:1 (AAA, 1.4.6).
 * Focus rings and control borders need 3:1 (AA, 1.4.11).
 */
/* global console */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const SKIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '../src/styles/skins/palettes');
const AAA_SKINS = new Set(['contrast']);
// Shared defaults from src/styles/skins/base.css, used unless a skin overrides them.
const SHARED = { light: { 'za-control-line': '#666' }, dark: { 'za-control-line': '#aaa' } };

/** [foreground, background, kind]; `a|b` means token a, falling back to b. */
const PAIRS = [
  ...['za-page', 'za-surface', 'za-raised', 'za-soft'].map((bg) => ['za-text', bg, 'text']),
  ...['za-page', 'za-surface', 'za-raised', 'za-soft'].map((bg) => ['za-muted', bg, 'text']),
  ...['za-page', 'za-surface', 'za-raised'].map((bg) => ['za-faint', bg, 'text']),
  ...['za-accent-soft', 'za-page', 'za-surface', 'za-soft'].map((bg) => ['za-accent-soft-ink', bg, 'text']),
  ['za-accent-ink', 'za-accent', 'text'],
  ['za-accent-ink', 'za-accent-hover', 'text'],
  ['za-user-ink', 'za-user', 'text'],
  ['za-code-ink', 'za-code', 'text'],
  ['za-success', 'za-surface', 'text'],
  ['za-success', 'za-page', 'text'],
  ['za-danger', 'za-surface', 'text'],
  ['za-danger', 'za-page', 'text'],
  ['za-danger-ink', 'za-danger', 'text'],
  ['za-warning', 'za-surface', 'ui'],
  ['za-cite-ink|za-accent-soft-ink', 'za-cite-bg|za-accent-soft', 'text'],
  ['za-connect-ink', 'za-connect-bg', 'text'],
  ['za-connect-ink', 'za-connect-hover', 'text'],
  ['za-connect-ok-ink', 'za-connect-ok-bg', 'text'],
  ['za-accent', 'za-page', 'ui'],
  ['za-accent', 'za-surface', 'ui'],
  ['za-control-line', 'za-surface', 'ui'],
  ['za-control-line', 'za-raised', 'ui'],
];

function parseHex(hex) {
  let h = hex.slice(1);
  if (h.length <= 4) h = [...h].map((c) => c + c).join('');
  const n = (i) => parseInt(h.slice(i, i + 2), 16);
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) / 255 : 1 };
}

const over = (top, base) => ({
  r: top.r * top.a + base.r * (1 - top.a),
  g: top.g * top.a + base.g * (1 - top.a),
  b: top.b * top.a + base.b * (1 - top.a),
  a: 1,
});

function luminance({ r, g, b }) {
  const ch = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b);
}

function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Collects custom properties from `[data-zaibar-skin=x]` rules, split by color scheme. */
function parseSkin(css, skin) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const tokens = { light: {}, dark: {} };
  const ownSelector = (sel) => {
    const s = sel.replace(/\s+/g, '').replace(/['"]/g, '');
    return s === `[data-zaibar-skin=${skin}]` || s === `[data-zaibar-skin=${skin}][data-zaibar-skin]`;
  };
  const walk = (text, scheme) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) return;
      const prelude = text.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (depth && j < text.length) ((depth += text[j] === '{' ? 1 : text[j] === '}' ? -1 : 0), j++);
      const body = text.slice(open + 1, j - 1);
      if (prelude.startsWith('@layer')) {
        walk(body, scheme);
      } else if (prelude.startsWith('@media')) {
        const q = prelude.replace(/\s+/g, '');
        if (q.includes('prefers-color-scheme:dark')) walk(body, 'dark');
        else if (q.includes('prefers-color-scheme:light')) walk(body, 'lightOnly');
      } else if (ownSelector(prelude)) {
        for (const m of body.matchAll(/--([\w-]+)\s*:\s*([^;]+)/g)) {
          const target = scheme === 'lightOnly' ? tokens.light : tokens[scheme];
          target[m[1]] = m[2].trim();
          if (scheme === 'lightOnly') (tokens.lightOnlyKeys ??= new Set()).add(m[1]);
        }
      }
      i = j;
    }
  };
  walk(css, 'light');
  const darkBase = { ...tokens.light };
  for (const key of tokens.lightOnlyKeys ?? []) delete darkBase[key];
  return { light: { ...SHARED.light, ...tokens.light }, dark: { ...SHARED.dark, ...darkBase, ...tokens.dark } };
}

function resolve(tokens, spec) {
  for (const name of spec.split('|')) {
    let value = tokens[name];
    for (let n = 0; value && n < 5; n++) {
      const ref = value.match(/^var\(--([\w-]+)\)$/);
      if (!ref) break;
      value = tokens[ref[1]];
    }
    if (value) return { name, colors: value.match(/#[0-9a-f]{3,8}\b/gi) ?? [] };
  }
  return undefined;
}

const args = process.argv.slice(2);
const verbose = args.includes('--verbose');
const requested = args.filter((a) => !a.startsWith('--'));
const skins = requested.length
  ? requested
  : readdirSync(SKIN_DIR)
      .filter((f) => f.endsWith('.css'))
      .map((f) => f.slice(0, -4));

let failures = 0;
for (const skin of skins) {
  const schemes = parseSkin(readFileSync(join(SKIN_DIR, `${skin}.css`), 'utf8'), skin);
  const lines = [];
  let worst = Infinity;
  for (const [scheme, tokens] of Object.entries(schemes)) {
    const page = parseHex(resolve(tokens, 'za-page').colors[0]);
    for (const [fgSpec, bgSpec, kind] of PAIRS) {
      const fg = resolve(tokens, fgSpec);
      const bg = resolve(tokens, bgSpec);
      if (!fg?.colors.length || !bg?.colors.length) {
        lines.push(`  ✗ ${scheme} ${fgSpec} on ${bgSpec}: missing token`);
        failures++;
        continue;
      }
      const min = kind === 'ui' ? 3 : AAA_SKINS.has(skin) ? 7 : 4.5;
      for (const bgHex of bg.colors) {
        const back = over(parseHex(bgHex), page);
        const value = ratio(over(parseHex(fg.colors[0]), back), back);
        worst = Math.min(worst, value / min);
        const ok = value >= min;
        if (!ok) failures++;
        if (!ok || verbose)
          lines.push(
            `  ${ok ? '✓' : '✗'} ${scheme.padEnd(5)} ${`--${fg.name}`.padEnd(20)} on ${`--${bg.name} ${bgHex}`.padEnd(28)} ${value.toFixed(2).padStart(5)}:1 (min ${min})`
          );
      }
    }
  }
  console.log(`${lines.some((l) => l.includes('✗')) ? '✗' : '✓'} ${skin} (tightest pair at ${worst.toFixed(2)}× its minimum)`);
  for (const line of lines) console.log(line);
}
process.exitCode = failures ? 1 : 0;
