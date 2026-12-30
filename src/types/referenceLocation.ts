// SPDX-License-Identifier: AGPL-3.0-only
/** Where a quoted passage sits in its PDF, in the position format Zotero uses for annotations. */
export interface ReferenceLocation {
  /** Item key and group id stay valid on other devices, unlike local item ids. */
  attachmentKey: string;
  groupId?: number;
  pageLabel?: string;
  position: { pageIndex: number; rects: number[][]; nextPageRects?: number[][] };
}
