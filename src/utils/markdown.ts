/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * markdown.ts
 *
 * This file is part of Zotero AI Bar.
 * Zotero AI Bar - A handy AI assistant integration for Zotero
 *
 * Copyright (c) 2026. swcxito <120201848+swcxito@users.noreply.github.com>
 *
 * Zotero AI Bar is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 * Zotero AI Bar is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License along with Foobar. If not, see <https://www.gnu.org/licenses/>.
 *
 * Repository: https://github.com/swcxito/zotero-ai-bar
 */

import { escapeRegExp } from './textPrimitives';
import { metadataItem } from './attachments';
import { getString } from './locale';
import { Marked, type Token } from 'marked';
import { markedHighlight } from 'marked-highlight';
import markedKatex from 'marked-katex-extension';
import hljs from 'highlight.js';
import { markedXhtml } from 'marked-xhtml';
import { getPref } from './prefs';
import { createMarkdownRenderCache } from './markdownRenderCache';
import { getItemFullTextByPage, type PageTextResult } from './zoteroItemAccess';

/** Per-stream cache; a new response can see newly indexed or changed PDFs. */
export type MarkdownRenderContext = Map<number, Promise<PageTextResult['lineToPage'] | undefined>>;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const ALLOWED_RAW_HTML_TAGS = ['sub'] as const;

/**
 * Cite marker body alternatives (the part after `[cite:` and before `]`):
 *  - `<itemId>[:<page>|L<line>[-<end>]][|<title>]`  item cite (cross-doc;
 *    line form resolves line->page at render time; also tolerates literal
 *    BNF optional brackets such as `[cite:8[|Title]]` or `[cite:8[:5][|Title]]`,
 *    optional `p` prefix and page ranges)
 *  - `p<page>[-<end>]`              page cite (current doc only; an optional
 *    `|<title>` or `[|<title>]` suffix is accepted for compatibility)
 *  - `L<line>[-<end>]`              line cite (current doc only; resolves
 *    line->page at render time, renders like a page cite; an optional
 *    `|<title>` or `[|<title>]` suffix is accepted for compatibility; a
 *    repeated `L` before the range end is also accepted)
 *
 * The dash in ranges accepts `-`, `\u2013` (en-dash), `\u2014` (em-dash), or `~`.
 * Kept as a raw string so it can be embedded in larger regexes (e.g. the
 * wrapper-stripping patterns and the main marker regex).
 */
const RANGE_DASH = String.raw`(?:-|\u2013|\u2014|~)`;
const PAGE_RANGE = String.raw`p?\d+(?:\s*${RANGE_DASH}\s*p?\d+)?`;
const LINE_RANGE = String.raw`L\d+(?:\s*${RANGE_DASH}\s*L?\d+)?`;
const ITEM_SLOT = String.raw`(?::(?:${PAGE_RANGE}|${LINE_RANGE})|\[:(?:${PAGE_RANGE}|${LINE_RANGE})\])`;
const CITE_TITLE = String.raw`(?:\s*\[\|[^\]]*\]?|\s*\|[^\]]*)`;
const CITE_BODY = String.raw`(?:\d+${ITEM_SLOT}?${CITE_TITLE}?|p\d+(?:\s*${RANGE_DASH}\s*p?\d+)?${CITE_TITLE}?|${LINE_RANGE}${CITE_TITLE}?)`;
const CITE_MARKER_RE = new RegExp(`\\[cite:(\\s*${CITE_BODY})\\]`, 'g');
/** Placeholder prefix used by `extractCiteMarkers` / `restoreCiteMarkers`. */
const CITE_PLACEHOLDER_PREFIX = 'ZAIBARCITE';

function protectAllowedHtmlPairs(text: string, allowedTags: readonly string[]): { text: string; tokenMap: Map<string, string> } {
  const tokenMap = new Map<string, string>();
  let withTokens = text;

  allowedTags.forEach((tag, index) => {
    const safeTag = escapeRegExp(tag);
    let pairIndex = 0;
    const pairPattern = new RegExp(`<${safeTag}>[\\s\\S]*?<\\/${safeTag}>`, 'gi');

    withTokens = withTokens.replace(pairPattern, (matched) => {
      const pairToken = `__ZAIBAR_ALLOW_TAG_${index}_PAIR_${pairIndex++}__`;
      tokenMap.set(pairToken, matched);
      return pairToken;
    });
  });

  return { text: withTokens, tokenMap };
}

function createMarkdownParser(cache?: ReturnType<typeof createMarkdownRenderCache>): Marked {
  const parser = new Marked();
  const math = markedKatex({
    throwOnError: false, // 公式错误时不中断渲染
    // Keep KaTeX's hidden MathML annotation. The selection-copy serializer
    // reads its application/x-tex payload to restore the original formula
    // instead of copying the many visual glyph spans as plain text.
    output: 'htmlAndMathml',
    nonStandard: true, // 支持非标准的公式
  });
  if (cache) {
    for (const extension of math.extensions ?? []) {
      if (!('renderer' in extension) || !extension.renderer) continue;
      const original = extension.renderer;
      const name = extension.name;
      extension.renderer = function (token) {
        return cache.getOrRender('math', JSON.stringify([name, token.displayMode, token.text]), () => original.call(this, token) as string);
      };
    }
  }
  parser.use(
    // 代码高亮扩展（必须在 KaTeX 之前）
    markedHighlight({
      emptyLangClass: 'hljs',
      langPrefix: 'hljs language-', // 与 highlight.js 样式类匹配
      highlight(code, lang) {
        const language = hljs.getLanguage(lang) ? lang : 'plaintext';
        return cache
          ? cache.getOrRender('code', JSON.stringify([language, code]), () => hljs.highlight(code, { language }).value)
          : hljs.highlight(code, { language }).value;
      },
    }),
    // 公式渲染扩展（自动处理 $...$ 和 $$...$$）
    math,
    markedXhtml()
  );
  // 可选：自定义基础渲染选项
  parser.setOptions({
    breaks: true, // 支持 GFM 换行
    gfm: true, // 启用 GitHub 风格 Markdown
    async: true,
  });

  parser.use({
    hooks: {
      emStrongMask(source) {
        // CommonMark rejects a closing ** after punctuation when a letter follows.
        // Allow CJK labels such as **单片集成：**重点 without changing their text.
        // Only adjust the delimiter mask; Marked has already masked code and links.
        return source.replace(/(\p{P}\*{2,3})([\p{L}\p{N}])/gu, (match, closing: string, next: string) =>
          /[\u2018-\u201f\u3000-\u303f\uff00-\uffef]/u.test(closing[0]) ? closing + '.'.repeat(next.length) : match
        );
      },
    },
    renderer: {
      link(token) {
        // Marked URL-encodes destinations, but leaves query separators unescaped for XHTML.
        token.href = token.href.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[\da-fA-F]+;)/g, '&amp;');
        return false;
      },
      html(token: any) {
        const raw = typeof token === 'string' ? token : (token?.text ?? '');
        return escapeHtml(raw);
      },
      code(token: any) {
        const code = typeof token === 'string' ? token : (token?.text ?? '');
        const infoString = typeof token === 'string' ? '' : (token?.lang ?? '');
        const language = infoString.match(/^\S*/)?.[0] || 'text';
        const className = language === 'text' ? 'hljs' : `hljs language-${escapeHtml(language)}`;
        const renderedCode = token?.escaped ? code : escapeHtml(code);

        return [
          '<div class="chat-code-block">',
          `<div class="chat-code-header" data-language="${escapeHtml(language)}" data-zaibar-copy-ignore="true"></div>`,
          `<pre><code class="${className}">${renderedCode.replace(/\n$/, '')}\n</code></pre>`,
          '</div>',
        ].join('');
      },
    },
  });

  return parser;
}

const defaultParser = createMarkdownParser();
const streamParsers = new WeakMap<MarkdownRenderContext, Marked>();

function parserForContext(context?: MarkdownRenderContext): Marked {
  if (!context) return defaultParser;
  let parser = streamParsers.get(context);
  if (!parser) {
    parser = createMarkdownParser(createMarkdownRenderCache());
    streamParsers.set(context, parser);
  }
  return parser;
}

function optimizeFormulas(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const output: string[] = [];

  let inBlockMath = false;
  let blockQuotePrefix = '';

  for (const line of lines) {
    const delimiterMatch = line.match(/^(\s*(?:>\s*)*)\$\$\s*$/);

    if (delimiterMatch) {
      const prefix = delimiterMatch[1] ?? '';

      if (!inBlockMath) {
        inBlockMath = true;
        blockQuotePrefix = prefix;
        if (output.length > 0 && output[output.length - 1].trim() !== '') {
          output.push('');
        }
        output.push(`${blockQuotePrefix}$$`);
      } else {
        output.push(`${blockQuotePrefix}$$`);
        inBlockMath = false;
        blockQuotePrefix = '';
        output.push('');
      }

      continue;
    }

    if (inBlockMath) {
      const escapedPrefix = escapeRegExp(blockQuotePrefix);
      const normalizedLine = blockQuotePrefix ? line.replace(new RegExp(`^\\s*${escapedPrefix}`), blockQuotePrefix) : line.replace(/^\s*/, '');
      output.push(normalizedLine);
      continue;
    }

    output.push(line);
  }

  while (output.length > 0 && output[output.length - 1] === '') {
    output.pop();
  }

  return output.join('\n');
}

/**
 * 将 Markdown 转为 HTML 字符串
 * @param markdown 源文本
 * @returns 渲染后的 HTML 字符串
 */
export async function renderMarkdown(markdown: string, currentItemId?: number, context?: MarkdownRenderContext): Promise<string> {
  try {
    let text = markdown;

    // 根据配置决定是否优化公式
    if (getPref('chat.formulaOptimization')) {
      text = optimizeFormulas(text);
    }

    // Extract cite markers into alphanumeric placeholders BEFORE marked.parse.
    // This prevents the `|` in [cite:id|title] from being interpreted as a GFM
    // table cell separator (which splits the marker and breaks rendering).
    const { text: textWithPlaceholders, citeTokens } = extractCiteMarkers(text);

    const { text: protectedText, tokenMap } = protectAllowedHtmlPairs(textWithPlaceholders, ALLOWED_RAW_HTML_TAGS);

    const parser = parserForContext(context);
    const highlightToken = parser.defaults.walkTokens;
    const restoreCode = (value: string, escaped: boolean) => {
      value = value.replace(new RegExp(`${CITE_PLACEHOLDER_PREFIX}(\\d{6})`, 'g'), (marker, index: string) => {
        const body = citeTokens[Number(index)];
        return body === undefined ? marker : escaped ? escapeHtml(`[cite:${body}]`) : `[cite:${body}]`;
      });
      for (const [marker, original] of tokenMap) value = value.replaceAll(marker, escaped ? escapeHtml(original) : original);
      return value;
    };
    const citationOnly = (token: Token): string | undefined => {
      if (token.type === 'text' && new RegExp(`^\\s*${CITE_PLACEHOLDER_PREFIX}\\d{6}\\s*$`).test(token.text)) return token.text.trim();
      if (['strong', 'em', 'del', 'link'].includes(token.type) && 'tokens' in token && token.tokens?.length === 1)
        return citationOnly(token.tokens[0]);
      return undefined;
    };
    let html = await parser.parse(protectedText, {
      walkTokens(token) {
        // Let Marked identify code and emphasis; never interpret their raw Markdown with regexes.
        if (token.type === 'code' || token.type === 'codespan') {
          token.text = restoreCode(token.text, token.type === 'codespan');
        } else if (['strong', 'em', 'del', 'link'].includes(token.type)) {
          const marker = citationOnly(token);
          if (marker) Object.assign(token, { type: 'text', text: marker, tokens: undefined });
        }
        return highlightToken?.call(parser, token);
      },
    });

    tokenMap.forEach((value, token) => {
      html = html.replaceAll(token, value);
    });

    // MathML requires an explicit namespace in Zotero's XHTML environment.
    // Do not inject xmlns into SVG strings here: Zotero removes that attribute
    // from innerHTML. Interactive controls and icons are mounted by Svelte after
    // the sanitized Markdown HTML has been inserted into the document.
    html = html.replace(/<math(?![^>]*xmlns)/g, '<math xmlns="http://www.w3.org/1998/Math/MathML"');

    // Restore cite markers from placeholders and render as HTML.
    // Two passes:
    //  1. A placeholder that is the sole content of a <p> (i.e. the marker was
    //     on its own line in the source markdown) becomes a block-level
    //     "citation header". Only item cites (not page/line cites) get this.
    //  2. Remaining placeholders become inline pill spans.
    // Both element types carry the same `zaibar-cite` class + data attributes
    // so the click + tooltip handlers in chatUI.ts treat them uniformly.
    html = await restoreCiteMarkers(html, citeTokens, currentItemId, context);

    return html;
  } catch (error) {
    console.error('Markdown 解析失败:', error);
    return `<p class="error">内容解析错误</p>`;
  }
}

const CITE_TITLE_MAX = 40;

function resolveCitationItem(itemId: number): Zotero.Item | null {
  try {
    return Zotero.Items.get(itemId) ?? null;
  } catch {
    return null;
  }
}

function truncateTitle(title: string): string {
  const trimmed = title.replace(/\s+/g, ' ').trim();
  if (trimmed.length <= CITE_TITLE_MAX) return trimmed;
  return trimmed.slice(0, CITE_TITLE_MAX - 1).trimEnd() + '…';
}

function buildCitationLabel(itemId: number, page?: number, truncate = true, pageRange?: string): string {
  const item = resolveCitationItem(itemId);
  if (!item) return `#${itemId}`;
  const meta = metadataItem(item);
  const title = (meta.getField?.('title') as string | undefined)?.trim();
  let label = title ? (truncate ? truncateTitle(title) : title) : `#${itemId}`;
  if (pageRange) label += ` · p.${pageRange}`;
  else if (page && page > 0) label += ` · p.${page}`;
  return label;
}

/**
 * Normalize a captured cite body for parsing: strip any optional title suffix
 * (`|title` or literal BNF `[|title]`) and unwrap a literal BNF slot wrapper
 * (`8[:5]` -> `8:5`, `8[:L42]` -> `8:L42`).
 */
function normalizeCiteBody(rawBody: string): string {
  let body = rawBody.trim();
  const titleMatch = body.match(/\s*\[?\|/);
  if (titleMatch?.index !== undefined) body = body.slice(0, titleMatch.index).trimEnd();
  return body.replace(/^(\d+)\[:([^\]]+)\]$/, '$1:$2');
}

/**
 * Replace every `[cite:...]` marker in `text` with an alphanumeric placeholder
 * (`ZAIBARCITE000000`, zero-padded 6-digit index). The placeholders survive
 * `marked.parse` untouched and - crucially - contain no `|`, so they no longer
 * split GFM table cells the way the raw `[cite:id|title]` marker did.
 *
 * The original marker bodies are returned in `citeTokens` (indexed by the
 * placeholder number) so `restoreCiteMarkers` can render them to HTML after
 * the markdown parse.
 */
function extractCiteMarkers(text: string): { text: string; citeTokens: string[] } {
  const citeTokens: string[] = [];
  const replaced = text.replace(CITE_MARKER_RE, (_m, body: string) => {
    const idx = citeTokens.length;
    citeTokens.push(body);
    return `${CITE_PLACEHOLDER_PREFIX}${String(idx).padStart(6, '0')}`;
  });
  return { text: replaced, citeTokens };
}

/**
 * Render a single cite marker body (the part between `[cite:` and `]`) to its
 * final HTML string. Returns `null` if the body matches no known form.
 *
 * `asHeader=true` produces the block-level `<div class="zaibar-cite-header">`
 * used when the marker sat alone on its own line; only item cites use this -
 * page cites always render as inline pills regardless of `asHeader`.
 *
 * `linePageMap` maps `"${itemId}:${line}"` -> resolved 1-based page number for
 * cross-document line cites (`[cite:<itemId>:L<line>]`). When a page is
 * resolved, the cite renders identically to a normal item+page cite (label
 * shows "Title · p.X", `data-page` is set for click/tooltip). When resolution
 * fails, `data-line` is set as a fallback so the click handler can try again
 * on click, and the tooltip shows "L.<line>".
 */
function renderCiteBody(
  body: string,
  currentItemId: number | undefined,
  asHeader: boolean,
  linePageMap?: Map<string, number | undefined>
): string | null {
  // Strip optional title suffixes (`|title` or literal BNF `[|title]`) and
  // unwrap literal BNF slot brackets (`8[:5]` -> `8:5`) so malformed model
  // markers still render as clickable citations instead of raw text.
  const bodyWithoutTitle = normalizeCiteBody(body);

  // Item cite: <itemId>[:<page>|L<line>[-<end>]][|<title>]
  const itemMatch = bodyWithoutTitle.match(/^(\d+)(?::(.+))?$/);
  if (itemMatch) {
    const itemId = parseInt(itemMatch[1], 10);
    const slot = itemMatch[2]; // "5", "p5", "5-7", "L42", "L42-58", or undefined

    let page: number | undefined;
    let pageRange: string | undefined;
    let line: number | undefined;
    let lineRange: string | undefined;

    if (slot && slot.startsWith('L')) {
      // Cross-document line cite: resolve line -> page at render time.
      const lineMatch = slot.match(/^L(\d+)\s*(?:(?:-|\u2013|\u2014|~)\s*L?(\d+))?$/);
      if (lineMatch) {
        line = parseInt(lineMatch[1], 10);
        const endStr = lineMatch[2];
        if (endStr) {
          const end = parseInt(endStr, 10);
          if (Number.isFinite(end) && end >= line) lineRange = `${line}-${end}`;
        }
        page = linePageMap?.get(`${itemId}:${line}`);
      }
    } else if (slot) {
      const pageMatch = slot.match(/^p?(\d+)\s*(?:(?:-|\u2013|\u2014|~)\s*p?(\d+))?$/);
      if (pageMatch) {
        const start = parseInt(pageMatch[1], 10);
        if (Number.isFinite(start)) {
          page = start;
          const endStr = pageMatch[2];
          if (endStr) {
            const end = parseInt(endStr, 10);
            if (Number.isFinite(end) && end >= start) pageRange = `${start}-${end}`;
          }
        }
      }
    }

    // When page is resolved, emit data-page (click/tooltip use it directly).
    // When only line is known (resolution failed), emit data-line as fallback.
    const pageAttr = page !== undefined ? ` data-page="${page}"` : '';
    const pageRangeAttr = pageRange ? ` data-page-range="${pageRange}"` : '';
    const lineAttr = line !== undefined && page === undefined ? ` data-line="${line}"` : '';
    const lineRangeAttr = lineRange && page === undefined ? ` data-line-range="${lineRange}"` : '';

    if (asHeader) {
      const label = buildCitationLabel(itemId, page, false, pageRange);
      return `<div class="zaibar-cite zaibar-cite-header" data-item-id="${itemId}"${pageAttr}${pageRangeAttr}${lineAttr}${lineRangeAttr}>${escapeHtml(label)}</div>`;
    }
    const current = currentItemId ? resolveCitationItem(currentItemId) : undefined;
    const cited = resolveCitationItem(itemId);
    // An explicit parent ID still refers to the current paper. Keep the final
    // attachment ID on the pill so navigation does not select another file.
    const isCurrent =
      itemId === currentItemId || (!!current && !!cited && (metadataItem(current).id === itemId || metadataItem(cited).id === currentItemId));
    const label = isCurrent
      ? page !== undefined
        ? `p.${pageRange || page}`
        : line !== undefined
          ? `L.${lineRange || line}`
          : getString('citation-current-document')
      : buildCitationLabel(itemId, page, true, pageRange);
    return `<span class="zaibar-cite" data-item-id="${itemId}"${pageAttr}${pageRangeAttr}${lineAttr}${lineRangeAttr}>${escapeHtml(label)}</span>`;
  }

  // Page cite: p<page>[-<end>]  (current document only)
  const pageMatch = bodyWithoutTitle.match(/^p(\d+)\s*(?:(?:-|\u2013|\u2014|~)\s*p?(\d+))?$/);
  if (pageMatch) {
    const start = parseInt(pageMatch[1], 10);
    const endStr = pageMatch[2];
    const end = endStr ? parseInt(endStr, 10) : NaN;
    const isRange = Number.isFinite(end) && end >= start;
    const rangeText = isRange ? `${start}-${end}` : '';
    const idAttr = Number.isFinite(currentItemId) ? ` data-item-id="${currentItemId}"` : '';
    const rangeAttr = isRange ? ` data-page-range="${rangeText}"` : '';
    const label = isRange ? `p.${start}-${end}` : `p.${start}`;
    return `<span class="zaibar-cite"${idAttr} data-page="${start}"${rangeAttr}>${label}</span>`;
  }

  // Line cite (current document only): L<line>[-<end>].
  // Resolve line -> page at render time and render like a page cite ("p.X").
  // Only the first line's page is resolved (consistent with cross-doc line
  // cites); the end line is dropped from the resolved label. Falls back to
  // "L.X" with data-line (click handler resolves on click) when the
  // lineToPage map is unavailable.
  const lineMatch = bodyWithoutTitle.match(/^L(\d+)\s*(?:(?:-|\u2013|\u2014|~)\s*L?(\d+))?$/);
  if (lineMatch) {
    const start = parseInt(lineMatch[1], 10);
    const endStr = lineMatch[2];
    const end = endStr ? parseInt(endStr, 10) : NaN;
    const isRange = Number.isFinite(end) && end >= start;
    const lineRangeText = isRange ? `${start}-${end}` : '';
    const idAttr = Number.isFinite(currentItemId) ? ` data-item-id="${currentItemId}"` : '';
    const page = Number.isFinite(currentItemId) ? linePageMap?.get(`${currentItemId}:${start}`) : undefined;
    if (page !== undefined) {
      // Resolved: render as a page pill (consistent with [cite:p<page>]).
      const label = `p.${page}`;
      return `<span class="zaibar-cite"${idAttr} data-page="${page}">${label}</span>`;
    }
    // Unresolved: show line label, click handler resolves on click.
    const lineRangeAttr = isRange ? ` data-line-range="${lineRangeText}"` : '';
    const label = isRange ? `L.${start}-${end}` : `L.${start}`;
    return `<span class="zaibar-cite"${idAttr} data-line="${start}"${lineRangeAttr}>${label}</span>`;
  }

  return null;
}

/**
 * Pre-resolve all line cites in `citeTokens` to their 1-based PDF page numbers.
 *
 * Two forms are supported:
 *  - Cross-document: `<itemId>:L<line>` -> resolved via that item's lineToPage.
 *  - Current document: `L<line>` -> resolved via `currentItemId`'s lineToPage.
 *
 * Items are batched so each distinct itemId's `lineToPage` map is fetched only
 * once (via `getItemFullTextByPage`, which reads Zotero's indexed full-text
 * cache file - fast, no PDF re-parse).
 *
 * Returns a `Map<string, number | undefined>` keyed by `"${itemId}:${line}"`.
 */
async function resolveLineCites(
  citeTokens: string[],
  currentItemId?: number,
  context?: MarkdownRenderContext
): Promise<Map<string, number | undefined>> {
  const result = new Map<string, number | undefined>();
  // Collect unique (itemId, line) pairs from line cite bodies.
  const itemLines = new Map<number, Set<number>>();
  for (const body of citeTokens) {
    const normalized = normalizeCiteBody(body);
    let itemId: number | undefined;
    let line: number | undefined;
    // Cross-document: <itemId>:L<line>
    const cross = normalized.match(/^(\d+):L(\d+)/);
    if (cross) {
      itemId = parseInt(cross[1], 10);
      line = parseInt(cross[2], 10);
    } else {
      // Current document: L<line> (needs currentItemId)
      const cur = normalized.match(/^L(\d+)/);
      if (cur && Number.isFinite(currentItemId)) {
        itemId = currentItemId;
        line = parseInt(cur[1], 10);
      }
    }
    if (itemId !== undefined && line !== undefined) {
      if (!itemLines.has(itemId)) itemLines.set(itemId, new Set());
      itemLines.get(itemId)!.add(line);
    }
  }
  // Fetch each item's lineToPage map once, resolve all its lines.
  for (const [itemId, lines] of itemLines) {
    let pageMapPromise = context?.get(itemId);
    if (!pageMapPromise) {
      pageMapPromise = getItemFullTextByPage(itemId).then(
        (result) => result?.lineToPage,
        () => undefined
      );
      context?.set(itemId, pageMapPromise);
    }
    const pageMap = await pageMapPromise;
    for (const line of lines) {
      // lineToPage maps 0-based line index -> 1-based page number.
      result.set(`${itemId}:${line}`, pageMap?.get(line - 1));
    }
  }
  return result;
}

/**
 * Replace `ZAIBARCITE000000` placeholders in the parsed HTML with their final
 * cite HTML. Two passes:
 *  1. A placeholder that is the sole content of a `<p>` (i.e. the marker was
 *     on its own line) becomes a block-level "citation header" `<div>`. Only
 *     item cites become headers; page cites are left for the inline pass
 *     (their `<p>` wrapper is restored so they stay in normal paragraph flow).
 *  2. All remaining placeholders become inline pill `<span>`s.
 *
 * Async because line cites (`[cite:L<line>]` current-doc and
 * `[cite:<itemId>:L<line>]` cross-doc) require a `lineToPage` lookup to
 * resolve the line to a page before rendering.
 */
async function restoreCiteMarkers(html: string, citeTokens: string[], currentItemId?: number, context?: MarkdownRenderContext): Promise<string> {
  const placeholderRe = new RegExp(`${CITE_PLACEHOLDER_PREFIX}(\\d{6})`, 'g');
  const visibleCites = [...html.matchAll(placeholderRe)].map((match) => citeTokens[Number(match[1])]).filter((body) => typeof body === 'string');
  const linePageMap = await resolveLineCites(visibleCites, currentItemId, context);
  const headerRe = new RegExp(`<p>\\s*(${CITE_PLACEHOLDER_PREFIX}\\d{6})\\s*</p>`, 'g');

  // Pass 1: block-level header (item cites only).
  html = html.replace(headerRe, (m, token: string) => {
    const idx = parseInt(token.slice(CITE_PLACEHOLDER_PREFIX.length), 10);
    const body = citeTokens[idx];
    const rendered = renderCiteBody(body, currentItemId, true, linePageMap);
    // Not an item cite - keep the placeholder (wrapped back in <p>) for the
    // inline pass so page cites stay in paragraph flow.
    return rendered ?? `<p>${token}</p>`;
  });

  // Pass 2: inline pill spans for everything else.
  html = html.replace(placeholderRe, (m, numStr: string) => {
    const idx = parseInt(numStr, 10);
    const body = citeTokens[idx];
    const rendered = renderCiteBody(body, currentItemId, false, linePageMap);
    return rendered ?? m;
  });

  return html;
}
