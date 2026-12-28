/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * referenceLocation.ts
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

import { openAttachment } from './citationAction';

/** Where a quoted passage sits in its PDF, in the position format Zotero uses for annotations. */
export interface ReferenceLocation {
  /** Item key and group id stay valid on other devices, unlike local item ids. */
  attachmentKey: string;
  groupId?: number;
  pageLabel?: string;
  position: { pageIndex: number; rects: number[][]; nextPageRects?: number[][] };
}

function sanitizeRects(value: any): number[][] | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const rects = Array.from(value, (rect: any) => (Array.isArray(rect) ? Array.from(rect as number[]) : []));
  return rects.every((rect) => rect.length === 4 && rect.every((n) => Number.isFinite(n))) ? rects : undefined;
}

/** Copies the known fields, so neither damaged history nor objects owned by a reader window are kept. */
export function sanitizeReferenceLocation(value: any): ReferenceLocation | undefined {
  const rects = sanitizeRects(value?.position?.rects);
  const pageIndex = value?.position?.pageIndex;
  if (!rects || !Number.isInteger(pageIndex) || pageIndex < 0) return undefined;
  if (typeof value.attachmentKey !== 'string' || !value.attachmentKey) return undefined;
  const nextPageRects = sanitizeRects(value.position.nextPageRects);
  return {
    attachmentKey: value.attachmentKey,
    ...(Number.isInteger(value.groupId) ? { groupId: value.groupId } : {}),
    ...(typeof value.pageLabel === 'string' && value.pageLabel ? { pageLabel: value.pageLabel } : {}),
    position: { pageIndex, rects, ...(nextPageRects ? { nextPageRects } : {}) },
  };
}

/** Location of the live reader selection. Only PDFs have page positions. */
export function getSelectionLocation(): ReferenceLocation | undefined {
  const { currentAnnotation, currentReader } = addon.data.selection;
  try {
    const attachment = currentReader?.itemID ? Zotero.Items.get(currentReader.itemID) : undefined;
    if (!currentAnnotation || !attachment || attachment.attachmentReaderType !== 'pdf') return undefined;
    const library = Zotero.Libraries.get(attachment.libraryID) as any;
    return sanitizeReferenceLocation({
      attachmentKey: attachment.key,
      groupId: library?.libraryType === 'group' ? library.groupID : undefined,
      pageLabel: currentAnnotation.pageLabel,
      position: currentAnnotation.position,
    });
  } catch {
    // The reader may have closed. The passage is still quoted, only without a location.
    return undefined;
  }
}

function getAttachmentId(location: ReferenceLocation): number | undefined {
  const libraryId = location.groupId === undefined ? Zotero.Libraries.userLibraryID : Zotero.Groups.getLibraryIDFromGroupID(location.groupId);
  return (libraryId && Zotero.Items.getIDFromLibraryAndKey(libraryId, location.attachmentKey)) || undefined;
}

/** Scrolls to the passage and marks it briefly. Opens the PDF when it is closed. */
export async function openReference(location: ReferenceLocation): Promise<void> {
  try {
    const attachmentId = getAttachmentId(location);
    if (!attachmentId) return;
    const attachment = Zotero.Items.get(attachmentId);
    if (!attachment) return;
    await openAttachment(attachment, { position: location.position });
  } catch (error) {
    ztoolkit.log('[reference] could not open the passage:', error);
  }
}

/**
 * Marks the passage in the visible reader without scrolling, and returns a function that removes the mark.
 *
 * Zotero's public navigation always scrolls, so this sets the same reader fields it uses to mark its target.
 * They are internal. If a Zotero release changes them, hovering shows nothing and openReference() still works.
 */
export function highlightReference(location: ReferenceLocation): () => void {
  const marked: Array<{ view: any; position: unknown }> = [];
  try {
    const attachmentId = getAttachmentId(location);
    const selectedTabId = Zotero.getMainWindow()?.Zotero_Tabs?.selectedID;
    const readers = ((Zotero.Reader as any)._readers as any[]).filter(
      (reader) => attachmentId && reader.itemID === attachmentId && (!reader.tabID || reader.tabID === selectedTabId)
    );
    for (const reader of readers) {
      const internal = reader._internalReader;
      for (const view of [internal?._primaryView, internal?._secondaryView]) {
        if (!view || !('_highlightedPosition' in view) || typeof view._render !== 'function') continue;
        view._highlightedPosition = Components.utils.cloneInto(location.position, reader._iframeWindow);
        marked.push({ view, position: view._highlightedPosition });
        view._render();
      }
    }
  } catch (error) {
    ztoolkit.log('[reference] could not mark the passage:', error);
  }
  return () => {
    for (const { view, position } of marked.splice(0)) {
      try {
        // A click may have replaced this mark with Zotero's own, which removes itself.
        if (view._highlightedPosition !== position) continue;
        view._highlightedPosition = null;
        view._render();
      } catch {
        // The reader closed and took the mark with it.
      }
    }
  };
}
