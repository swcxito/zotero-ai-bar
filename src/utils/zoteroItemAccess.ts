/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * zoteroItemAccess.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { getItemFullText, getItemMetadata } from './itemContext';
import { attachmentSource, itemAttachments, resolveAttachment, AttachmentSelectionError, getItem, metadataItem, creatorNames } from './attachments';
import { compileSearchPattern, grepInTextPaginated, type GrepMatch } from './textSearch';

import { extractPDF, pdfIndexStatus, type PageReader, type ReadProgress } from './pdfText';
import { parseRanges } from './readRanges';
import { formatDocument } from './documentRead';
import type { ReadPayload, GetItemsPayload, GlobPayload } from './agentSchemas';
import { estimateTextTokens } from '../modules/contextCompaction';

export type PageTextResult = {
  pageTexts: string[];
  fullText: string;
  /** fullText.split('\n'), precomputed so callers never re-split. */
  lines: string[];
  /** 0-based line number -> 1-based page number, built in one pass at extraction. */
  lineToPage: Map<number, number>;
  /** Line count per page; pageLineCounts[i] = number of '\n'-lines in pageTexts[i]. */
  pageLineCounts: number[];
};

export type GlobItem = {
  itemId: number;
  key: string;
  title: string;
  itemType: string;
  firstAuthor?: string;
  year?: number;
};

export function getZoteroItem(itemId: number): any | undefined {
  return getItem(itemId);
}

/** Read the library selection at tool-call time, including when chat has focus. */
export function getSelectedLibraryItems() {
  // ZoteroPane.getSelectedItems() follows the active reader tab instead of the library list.
  const itemsView = Zotero.getMainWindow()?.ZoteroPane?.itemsView;
  if (!itemsView || typeof itemsView.getSelectedItems !== 'function') {
    throw new Error('The Zotero library pane is unavailable. Open the main Zotero window and select literature items.');
  }

  const selectedItems = itemsView.getSelectedItems();
  const uniqueItems = new Set<number>();
  for (const selected of selectedItems) {
    const item = selected.isAttachment?.() && selected.parentID ? getZoteroItem(selected.parentID) : selected;
    if (selected.deleted || !item || item.deleted || item.isNote?.() || item.isAnnotation?.()) continue;
    if (!item.isRegularItem?.() && !item.isAttachment?.()) continue;
    uniqueItems.add(item.id);
  }

  return { ids: [...uniqueItems], selectedCount: selectedItems.length };
}

/**
 * Build a PageTextResult (pageTexts, fullText, and all precomputed line
 * structures) from raw PDF text where pages are separated by `\f` (form feed).
 *
 * All derived structures are computed once here so grep/read never re-split.
 */
function buildPageTextResult(rawText: string): PageTextResult {
  const pageTexts = rawText.split('\f');
  const fullText = rawText.replace(/\f/g, '\n');
  const lines = fullText.split('\n');

  // Per-page line count and 0-based line -> 1-based page map, one pass.
  // pageTexts[p].split('\n').length equals the number of '\n'-separated lines
  // that page contributes to fullText (the `\f` becomes one of those newlines).
  const pageLineCounts: number[] = new Array(pageTexts.length);
  const lineToPage = new Map<number, number>();
  let lineIdx = 0;
  for (let p = 0; p < pageTexts.length && lineIdx < lines.length; p++) {
    const pageLineCount = pageTexts[p].split('\n').length;
    pageLineCounts[p] = pageLineCount;
    for (let j = 0; j < pageLineCount && lineIdx < lines.length; j++) {
      lineToPage.set(lineIdx, p + 1);
      lineIdx++;
    }
  }

  return { pageTexts, fullText, lines, lineToPage, pageLineCounts };
}

export async function getItemFullTextByPage(itemId: number, options: Parameters<typeof extractPDF>[1] = {}): Promise<PageTextResult | undefined> {
  try {
    const item = resolveAttachment(itemId, 'pdf');
    if (!item) return undefined;
    const result = await extractPDF(item, options);
    if (result.failedPages.length) throw new Error('Unreadable pages: ' + result.failedPages.join(', '));
    return buildPageTextResult(result.pages.join('\f'));
  } catch (error) {
    if (error instanceof AttachmentSelectionError || options.reindex) throw error;
    ztoolkit.log('getItemFullTextByPage failed', error);
    return undefined;
  }
}

const MAX_GREP_CHARS = 250000;

/** Paginate one stable stream of matches across the selected item's attachments. */
export async function searchItemAttachments(
  itemId: number,
  pattern: string,
  useRegex = true,
  maxResults = 50,
  offset = 0,
  signal?: AbortSignal,
  readPages?: PageReader,
  progress?: ReadProgress
) {
  if (useRegex) compileSearchPattern(pattern);
  const limit = Math.max(1, Math.min(500, Math.floor(maxResults)));
  const start = Math.max(0, Math.floor(offset));
  const excerpts: Array<GrepMatch & ReturnType<typeof attachmentSource>> = [];
  const unreadableAttachments: Array<ReturnType<typeof attachmentSource> & { error: string }> = [];
  let totalMatches = 0;
  let outputChars = 0;
  let saturated = false;
  for (const attachment of itemAttachments(itemId)) {
    signal?.throwIfAborted();
    const source = attachmentSource(attachment);
    try {
      const pages = await getItemFullTextByPage(attachment.id, { signal, reindex: true, readPages, progress });
      const text = pages?.fullText ?? (await getItemFullText(attachment.id));
      signal?.throwIfAborted();
      if (!text?.trim()) throw new Error('Full text unavailable or unsupported attachment format.');
      const result = grepInTextPaginated(
        text,
        pattern,
        useRegex,
        Math.max(1, limit - excerpts.length),
        Math.max(0, start - totalMatches),
        pages?.pageTexts,
        {
          lines: pages?.lines,
          lineToPage: pages?.lineToPage,
        }
      );
      if (!saturated && excerpts.length < limit) {
        for (const match of result.excerpts) {
          if (outputChars + match.excerpt.length > MAX_GREP_CHARS) {
            saturated = true;
            break;
          }
          excerpts.push({ ...match, ...source });
          outputChars += match.excerpt.length;
        }
      }
      totalMatches += result.totalMatches;
    } catch (error) {
      signal?.throwIfAborted();
      unreadableAttachments.push({ ...source, error: String((error as Error).message ?? error) });
    }
  }
  const remaining = Math.max(0, totalMatches - start - excerpts.length);
  return {
    matches: excerpts.length,
    totalMatches,
    excerpts,
    truncated: remaining > 0,
    nextOffset: remaining ? start + excerpts.length : undefined,
    remaining,
    unreadableAttachments,
  };
}

export async function readItemText(
  item: Zotero.Item,
  input: ReadPayload,
  budget: number,
  readPages: PageReader,
  signal?: AbortSignal,
  progress?: ReadProgress
) {
  const pdf = item.attachmentContentType === 'application/pdf';
  const ranges = input.pageRange ? parseRanges(input.pageRange) : undefined;
  const data = pdf ? await extractPDF(item, { ranges, reindex: true, readPages, signal, progress }) : undefined;
  const parts = data?.pages ?? [(await getItemFullText(item.id)) ?? ''];
  signal?.throwIfAborted();
  const text = ranges ? undefined : parts.join('\n');
  const emptyPages: number[] = [];
  const failedPages = data?.failedPages ?? [];
  if (pdf)
    parts.forEach((part, i) => {
      if (!part.trim() && !failedPages.includes(i + 1)) emptyPages.push(i + 1);
    });
  return {
    totalPages: data?.totalPages,
    totalLines: text?.split('\n').length,
    totalCharacters: text === undefined ? undefined : Array.from(text).length,
    extractionComplete: !failedPages.length && (ranges !== undefined || !!text?.trim()),
    ...(failedPages.length ? { failedPages } : {}),
    ...(emptyPages.length ? { emptyPages } : {}),
    ...formatDocument(parts, input, budget, pdf),
    ...(!ranges && !text?.trim() ? { error: 'No extractable text. Use capture_page for a scanned PDF.' } : {}),
  };
}

function itemToGlobItem(itemId: number): GlobItem {
  const item = getItem(itemId)!;
  const creator = item.getCreators?.()[0];
  const year = Number(String(item.getField('date') || '').match(/\b\d{4}\b/)?.[0]) || undefined;
  const result: GlobItem = {
    itemId,
    key: item.key,
    title: String(item.getField('title') || '(no title)'),
    itemType: item.itemTypeID ? Zotero.ItemTypes.getName(item.itemTypeID) : (item as any).itemType,
    firstAuthor: creator?.lastName || creatorNames(item)[0],
    year,
  };
  return result;
}

async function detailedItem(id: number) {
  const item = getItem(id);
  if (!item || item.deleted || item.isNote?.() || item.isAnnotation?.()) return { itemId: id, error: 'Literature item unavailable' };
  const parent = metadataItem(item);
  const fields: Record<string, unknown> = {};
  for (const field of ['volume', 'issue', 'pages', 'DOI', 'ISBN', 'ISSN', 'url', 'university', 'thesisType']) {
    const value = parent.getField(field);
    if (value) fields[['DOI', 'ISBN', 'ISSN'].includes(field) ? field.toLowerCase() : field] = value;
  }
  const attachments = await Promise.all(
    itemAttachments(id).map(async (a) => {
      const source = attachmentSource(a);
      const status = source.contentType === 'application/pdf' ? await pdfIndexStatus(a.id).catch(() => ({ indexStatus: 'unknown' })) : undefined;
      return {
        attachmentId: a.id,
        title: source.attachmentTitle,
        contentType: source.contentType,
        fileAvailable: await a.fileExists?.().catch(() => false),
        ...status,
      };
    })
  );
  return {
    ...itemToGlobItem(parent.id),
    key: item.key,
    ...getItemMetadata(id),
    ...fields,
    itemId: id,
    parentItemId: parent.id !== id ? parent.id : undefined,
    tags: parent.getTags?.().map((t) => t.tag),
    attachments,
  };
}

export async function getLibraryItems(input: GetItemsPayload, currentId: number | undefined, budget: number, signal?: AbortSignal) {
  const source = input.source ?? (input.itemIds ? 'ids' : 'current');
  if (source === 'current' && !currentId) return { error: 'No current reader document.' };
  const { offset, limit } = input;
  const selection = source === 'selected' ? getSelectedLibraryItems() : undefined;
  const ids = source === 'ids' ? [...new Set(input.itemIds!)] : [currentId!];
  const total = selection?.ids.length ?? ids.length;
  const targets = (selection?.ids ?? ids).slice(offset, offset + limit);
  const items = [];
  for (const id of targets) {
    signal?.throwIfAborted();
    const record = await detailedItem(id);
    const size = estimateTextTokens(JSON.stringify(record));
    if (size > budget && items.length) break;
    if (size > budget) return { error: 'Item metadata exceeds the available context.', itemId: id };
    budget -= size;
    items.push(record);
  }
  const next = offset + items.length;
  return {
    source,
    selectedCount: selection?.selectedCount,
    items,
    total,
    remaining: Math.max(0, total - next),
    truncated: next < total,
    nextOffset: next < total ? next : undefined,
  };
}

export async function searchLibraryItems(input: GlobPayload, signal?: AbortSignal) {
  const { query, itemType, tag, limit, offset, useRegex } = input;
  const regex = useRegex ? compileSearchPattern(query) : undefined;
  const search = new Zotero.Search();
  (search as any).libraryID = Zotero.Libraries.userLibraryID;
  search.addCondition('deleted', 'false');
  if (itemType) search.addCondition('itemType', 'is', itemType);
  if (tag) search.addCondition('tag', 'is', tag);
  if (!regex) search.addCondition('quicksearch-fields', 'contains', query);
  const ids = await search.search();
  const matched = new Set<number>();
  for (const [index, id] of ids.entries()) {
    if (index % 100 === 0) {
      signal?.throwIfAborted();
      if (index) await Zotero.Promise.delay(0);
    }
    const raw = getItem(id);
    if (!raw || raw.deleted || raw.isNote?.() || raw.isAnnotation?.()) continue;
    const item = metadataItem(raw);
    if (item.deleted || matched.has(item.id)) continue;
    if (
      regex &&
      !['title', 'date', 'abstractNote', 'DOI']
        .map((k) => String(item.getField(k) || ''))
        .concat(creatorNames(item))
        .some((value) => regex.matcher(value).find())
    )
      continue;
    matched.add(item.id);
  }
  const items = [...matched].slice(offset, offset + limit).map((id) => itemToGlobItem(id));
  const total = matched.size,
    next = offset + items.length;
  return { items, total, truncated: next < total, nextOffset: next < total ? next : undefined };
}

export type TreeOptions = {
  rootCollectionPath?: string[];
  rootCollectionKey?: string;
  depth?: number;
  includeItems?: boolean;
  itemLimit?: number;
};

/**
 * Build a Linux-tree-style string of the Zotero library collection structure.
 * Metadata is appended in square brackets after each node name.
 */
export async function buildLibraryTree(options: TreeOptions = {}): Promise<string | { error: string }> {
  try {
    const depth = Math.max(1, Math.min(5, options.depth ?? 2));
    const includeItems = options.includeItems ?? true;
    const itemLimit = Math.max(1, Math.min(200, options.itemLimit ?? 20));

    const libraryID = Zotero.Libraries?.userLibraryID;
    if (libraryID === undefined) {
      return { error: 'No user library available.' };
    }

    let rootCollection: any | undefined;
    let rootName: string;
    let rootType: 'library' | 'collection' = 'library';
    let rootId: number | undefined;

    if (options.rootCollectionPath?.length) {
      const resolved = resolveCollectionByPath(options.rootCollectionPath, libraryID);
      if (resolved.error || !resolved.collection) {
        return { error: resolved.error || `Collection not found: ${options.rootCollectionPath.join(' > ')}` };
      }
      rootCollection = resolved.collection;
      rootName = rootCollection.name;
      rootType = 'collection';
      rootId = rootCollection.id;
    } else if (options.rootCollectionKey) {
      rootCollection = resolveCollectionByKey(options.rootCollectionKey, libraryID);
      if (!rootCollection) {
        return { error: `Collection not found: ${options.rootCollectionKey}` };
      }
      rootName = rootCollection.name;
      rootType = 'collection';
      rootId = rootCollection.id;
    } else {
      const library = Zotero.Libraries.get(libraryID) as any;
      rootName = library?.name || 'My Library';
      rootId = undefined;
    }

    const lines: string[] = [];
    const rootItemCount = await countItemsRecursive(rootId, libraryID);
    lines.push(`${rootName} [${rootType}, ${rootItemCount} items]`);

    const childCollections = rootId !== undefined ? Zotero.Collections.getByParent(rootId) : Zotero.Collections.getByLibrary(libraryID);

    await renderTreeLines(childCollections as any[], libraryID, '', depth, 1, includeItems, itemLimit, lines);

    if (includeItems) {
      if (rootId === undefined) {
        await renderRootItemLines(libraryID, '', itemLimit, lines);
      } else {
        // A collection used as the root can also contain direct items. They
        // are not part of childCollections, so render them explicitly.
        await renderItemLines(rootId, '', itemLimit, lines);
      }
    }

    return lines.join('\n');
  } catch (e) {
    ztoolkit.log('buildLibraryTree failed:', e);
    return { error: `Tree failed: ${String(e)}` };
  }
}

function resolveCollectionByKey(key: string, libraryID: number): any | undefined {
  try {
    if (typeof Zotero.Collections.getByLibraryAndKey === 'function') {
      return Zotero.Collections.getByLibraryAndKey(libraryID, key);
    }
    const collections = Zotero.Collections.getByLibrary(libraryID) as any[];
    return collections.find((c) => c.key === key);
  } catch (e) {
    ztoolkit.log('resolveCollectionByKey failed:', e);
    return undefined;
  }
}

function resolveCollectionByPath(path: string[], libraryID: number): { collection?: any; error?: string } {
  try {
    const segments = path.map((segment) => segment.trim()).filter(Boolean);
    if (segments.length === 0) {
      return { error: 'Collection path cannot be empty.' };
    }

    let candidates = Zotero.Collections.getByLibrary(libraryID) as any[];
    let parentName = 'library root';

    for (let index = 0; index < segments.length; index++) {
      const segment = segments[index];
      const matches = candidates.filter((collection) => collection?.name === segment);
      if (matches.length === 0) {
        return { error: `Collection not found under ${parentName}: ${segment}` };
      }
      if (matches.length > 1) {
        return { error: `Collection path is ambiguous under ${parentName}: ${segment}` };
      }

      const collection = matches[0];
      parentName = segments.slice(0, index + 1).join(' > ');
      candidates = Zotero.Collections.getByParent(collection.id) as any[];

      if (index === segments.length - 1) {
        return { collection };
      }
    }

    return { error: `Collection not found: ${segments.join(' > ')}` };
  } catch (e) {
    ztoolkit.log('resolveCollectionByPath failed:', e);
    return { error: `Failed to resolve collection path: ${segmentsForError(path)}` };
  }
}

function segmentsForError(path: string[]): string {
  return path.join(' > ') || '(empty)';
}

export function isValidTreeItem(item: any): boolean {
  if (!item || !item.isRegularItem?.() || item.isAttachment?.() || item.isNote?.() || item.isAnnotation?.()) return false;
  const authors = creatorNames(item).join(' ');
  const fields = ['title', 'date', 'publicationTitle', 'proceedingsTitle', 'publisher', 'abstractNote'];
  return Boolean(authors || fields.some((field) => String(item.getField?.(field) ?? '').trim()));
}

function filterValidTreeItems(rawItems: any[]): any[] {
  const result: any[] = [];
  for (const rawItem of rawItems) {
    try {
      const item = typeof rawItem === 'number' ? Zotero.Items.get(rawItem) : rawItem;
      if (isValidTreeItem(item)) result.push(item);
    } catch (error) {
      ztoolkit.log('[tree] failed to resolve item:', error);
    }
  }
  return result;
}

async function countItemsRecursive(collectionId: number | undefined, libraryID: number): Promise<number> {
  try {
    let ownItems: any[];
    let raw: any;
    if (collectionId !== undefined) {
      const collection = Zotero.Collections.get(collectionId);
      raw = collection?.getChildItems?.(true);
      ownItems = (Array.isArray(raw) ? raw : await raw) as any[];
    } else {
      raw = Zotero.Items.getAll(libraryID, true);
      ownItems = (Array.isArray(raw) ? raw : await raw) as any[];
    }
    let count = Array.isArray(ownItems) ? filterValidTreeItems(ownItems).length : 0;
    if (!Array.isArray(ownItems)) {
      ztoolkit.log('[tree] getChildItems/getAll did not return an array for', collectionId ?? 'root', raw);
    }
    if (collectionId === undefined) return count;
    const children = Zotero.Collections.getByParent(collectionId) as any[];
    for (const child of children) {
      count += await countItemsRecursive(child.id, libraryID);
    }
    return count;
  } catch (e) {
    ztoolkit.log('countItemsRecursive failed:', e);
    return 0;
  }
}

async function renderTreeLines(
  collections: any[],
  libraryID: number,
  prefix: string,
  maxDepth: number,
  currentDepth: number,
  includeItems: boolean,
  itemLimit: number,
  lines: string[]
): Promise<void> {
  for (let i = 0; i < collections.length; i++) {
    const isLast = i === collections.length - 1;
    const branch = isLast ? '└── ' : '├── ';
    const collection = collections[i];
    const itemCount = await countItemsRecursive(collection.id, libraryID);
    lines.push(`${prefix}${branch}${collection.name} [collection, ${itemCount} items]`);

    const childPrefix = prefix + (isLast ? '    ' : '│   ');

    if (currentDepth < maxDepth) {
      const children = Zotero.Collections.getByParent(collection.id) as any[];
      if (children.length > 0) {
        await renderTreeLines(children, libraryID, childPrefix, maxDepth, currentDepth + 1, includeItems, itemLimit, lines);
      }
    }

    if (includeItems) {
      await renderItemLines(collection.id, childPrefix, itemLimit, lines);
    }
  }
}

async function renderItemLines(collectionId: number, prefix: string, itemLimit: number, lines: string[]): Promise<void> {
  try {
    const collection = Zotero.Collections.get(collectionId);
    const raw = collection?.getChildItems?.(true) as any;
    const awaited = Array.isArray(raw) ? raw : await raw;
    const items = filterValidTreeItems((Array.isArray(awaited) ? awaited : []) as any[]);
    if (!Array.isArray(awaited)) {
      ztoolkit.log('[tree] getChildItems did not return array for collection', collectionId, awaited);
    }
    const sliced = items.slice(0, itemLimit);
    for (let i = 0; i < sliced.length; i++) {
      try {
        const isLast = i === sliced.length - 1;
        const branch = isLast ? '└── ' : '├── ';
        const item = sliced[i];
        if (!item) {
          continue;
        }
        const itemTypeID = item.itemTypeID;
        const itemType = itemTypeID ? Zotero.ItemTypes.getName(itemTypeID) : item.itemType;
        const title = (item.getField('title') as string) || '(no title)';
        lines.push(`${prefix}${branch}${title} [${itemType || 'unknown'}, id: ${item.id}]`);
      } catch (itemErr) {
        ztoolkit.log('[tree] failed to render item line:', itemErr);
      }
    }
    if (items.length > itemLimit) {
      lines.push(`${prefix}└── ... and ${items.length - itemLimit} more items`);
    }
  } catch (e) {
    ztoolkit.log('renderItemLines failed:', e);
  }
}

async function renderRootItemLines(libraryID: number, prefix: string, itemLimit: number, lines: string[]): Promise<void> {
  try {
    const raw = Zotero.Items.getAll(libraryID, true) as any;
    const allItems = (Array.isArray(raw) ? raw : await raw) as any[];
    if (!Array.isArray(allItems)) {
      ztoolkit.log('[tree] getAll did not return array for root', raw);
      return;
    }
    const items: any[] = [];
    for (const rawItem of allItems) {
      try {
        const item = typeof rawItem === 'number' ? Zotero.Items.get(rawItem) : rawItem;
        if (isValidTreeItem(item) && (!item.getCollections || item.getCollections().length === 0)) {
          items.push(item);
        }
      } catch (itemErr) {
        ztoolkit.log('[tree] failed to resolve root item:', itemErr);
      }
    }
    const sliced = items.slice(0, itemLimit);
    for (let i = 0; i < sliced.length; i++) {
      try {
        const isLast = i === sliced.length - 1;
        const branch = isLast ? '└── ' : '├── ';
        const item = sliced[i];
        const itemTypeID = item.itemTypeID;
        const itemType = itemTypeID ? Zotero.ItemTypes.getName(itemTypeID) : item.itemType;
        const title = (item.getField('title') as string) || '(no title)';
        lines.push(`${prefix}${branch}${title} [${itemType || 'unknown'}, id: ${item.id}]`);
      } catch (itemErr) {
        ztoolkit.log('[tree] failed to render root item line:', itemErr);
      }
    }
    if (items.length > itemLimit) {
      lines.push(`${prefix}└── ... and ${items.length - itemLimit} more items`);
    }
  } catch (e) {
    ztoolkit.log('renderRootItemLines failed:', e);
  }
}
