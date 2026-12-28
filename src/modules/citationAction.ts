/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * citationAction.ts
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

import { itemAttachments, metadataItem } from '../utils/attachments';
import { getString } from '../utils/locale';
import { promptForAttachment } from '../runtime/attachmentPicker';

type DownloadOutcome = { ok: boolean; error?: unknown };

const pendingDownloads = new Map<number, Promise<DownloadOutcome>>();

function hasOpenReader(attachmentId: number): boolean {
  const readers = (Zotero.Reader as any)?._readers as Array<{ itemID?: number; _isTabClosed?: boolean; _isReaderInitialized?: boolean }> | undefined;
  return !!readers?.some((reader) => reader.itemID === attachmentId && !reader._isTabClosed && reader._isReaderInitialized !== false);
}

function showMissingAttachmentDialog(attachment: Zotero.Item, notOnServer: boolean): void {
  try {
    const zoteroPane = (Zotero as any).getActiveZoteroPane?.() ?? Zotero.getMainWindow()?.ZoteroPane;
    if (typeof zoteroPane?.showAttachmentNotFoundDialog !== 'function') return;
    const isStored = Boolean(attachment.isStoredFileAttachment?.());
    const path = attachment.getFilePath?.() || '';
    const editable = Boolean(zoteroPane.collectionsView?.editable);
    zoteroPane.showAttachmentNotFoundDialog(attachment, path, {
      noLocate: !path || !editable,
      notOnServer: !path || notOnServer,
      linkedFile: !isStored,
    });
  } catch (error) {
    Zotero.debug(`[zaibar-cite] showAttachmentNotFoundDialog failed: ${String(error)}`);
  }
}

/**
 * Ensure a file attachment is present on disk before opening it in
 * `Zotero.Reader.open`. When Zotero file syncing (WebDAV or Zotero Storage in
 * on-demand mode) is enabled for the library, downloads the file on demand so
 * the reader does not open a blank window.
 */
export async function ensureAttachmentFile(attachment: Zotero.Item, options: { showUI?: boolean } = {}): Promise<boolean> {
  if (!attachment.isAttachment?.()) return false;
  if (attachment.attachmentLinkMode === Zotero.Attachments?.LINK_MODE_LINKED_URL) return false;
  if (typeof attachment.getFilePathAsync !== 'function') return true;

  const existingPath = await attachment.getFilePathAsync();
  const isStored = Boolean(attachment.isStoredFileAttachment?.());
  const syncStorage = (Zotero as any).Sync?.Storage?.Local;
  let fileSyncingEnabled = false;
  try {
    fileSyncingEnabled = Boolean(syncStorage?.getEnabledForLibrary?.(attachment.libraryID));
  } catch {
    // Library sync state is unavailable.
  }
  const needsRedownload =
    Boolean(existingPath) &&
    isStored &&
    fileSyncingEnabled &&
    [syncStorage?.SYNC_STATE_TO_DOWNLOAD, syncStorage?.SYNC_STATE_FORCE_DOWNLOAD].includes((attachment as any).attachmentSyncState);

  if (existingPath && !needsRedownload) return true;

  if (!isStored || !fileSyncingEnabled) {
    if (existingPath) return true;
    if (options.showUI) showMissingAttachmentDialog(attachment, false);
    return false;
  }

  let downloadPromise = pendingDownloads.get(attachment.id);
  if (!downloadPromise) {
    downloadPromise = (async (): Promise<DownloadOutcome> => {
      const runner = (Zotero as any).Sync?.Runner;
      if (typeof runner?.downloadFile === 'function') {
        try {
          await runner.downloadFile(attachment);
        } catch (error) {
          Zotero.debug(`[zaibar-cite] downloadFile failed for attachment ${attachment.id}: ${String(error)}`);
          return { ok: false, error };
        }
      }
      const downloadedPath = await attachment.getFilePathAsync();
      if (downloadedPath) {
        Zotero.Notifier?.trigger?.('redraw', 'item', []);
        return { ok: true };
      }
      return { ok: false };
    })().finally(() => {
      pendingDownloads.delete(attachment.id);
    });
    pendingDownloads.set(attachment.id, downloadPromise);
  }

  const outcome = await downloadPromise;
  if (outcome.ok) return true;
  if (options.showUI) {
    if (outcome.error !== undefined) {
      (Zotero as any).Sync?.Runner?.alert?.(outcome.error);
    } else {
      showMissingAttachmentDialog(attachment, true);
    }
  }
  return false;
}

/**
 * Open an attachment in Zotero's reader. When no loaded reader tab is already
 * open, ensures the local file is present (downloading on demand from WebDAV or
 * Zotero Storage when configured) before calling `Zotero.Reader.open`, so
 * uncached attachments do not open a blank reader window.
 */
export async function openAttachment(attachment: Zotero.Item, location?: Record<string, unknown>): Promise<void> {
  const attachmentId = attachment.id;
  if (!hasOpenReader(attachmentId)) {
    const ready = await ensureAttachmentFile(attachment, { showUI: true });
    if (!ready) {
      Zotero.debug(`[zaibar-cite] attachment ${attachmentId} file is unavailable locally; skipping reader open`);
      return;
    }
  }

  await Zotero.Reader.open(attachmentId, location as any, { allowDuplicate: false });
}

/**
 * Resolve a citation marker target and open it in Zotero's reader.
 *
 * - If `itemId` refers to a regular (parent) item, resolves its readable
 *   default readable attachment. A context-menu action explicitly chooses a file.
 * - If `itemId` refers to a file attachment with a reader type, opens it
 *   directly.
 * - If `page` is provided, navigates the reader to that page (1-based,
 *   converted to `pageIndex` for the reader API).
 *
 * Reuses an already-open reader tab for the same attachment when one exists;
 * otherwise delegates to Zotero's native attachment opener so uncached WebDAV
 * or Zotero Storage files are downloaded before opening the reader.
 */
export async function openCitation(itemId: number, page?: number, chooseAttachment = false): Promise<void> {
  try {
    const item = Zotero.Items.get(itemId);
    if (!item) {
      Zotero.debug(`[zaibar-cite] item ${itemId} not in cache; skipping`);
      return;
    }

    const parent = metadataItem(item);
    const candidates = itemAttachments(chooseAttachment ? parent.id : itemId).filter((entry) => !!entry.attachmentReaderType);
    let defaultAttachment = item.isAttachment() ? item : undefined;
    if (item.isRegularItem()) {
      const best = await item.getBestAttachment();
      if (best && best.attachmentReaderType) defaultAttachment = best;
    }
    defaultAttachment ??= candidates[0];
    const attachment =
      chooseAttachment && candidates.length > 1
        ? await promptForAttachment(candidates, getString('attachment-select-message'), undefined, defaultAttachment?.id)
        : defaultAttachment;
    if (!attachment) return;
    const attachmentId = attachment.id;
    // Pages belong to the cited file. A different file chosen explicitly
    // starts at its default location, and non-PDFs never receive PDF pages.
    const changedFile = chooseAttachment && attachmentId !== defaultAttachment?.id;
    const location = !changedFile && attachment.attachmentContentType === 'application/pdf' && page && page > 0 ? { pageIndex: page - 1 } : undefined;

    await openAttachment(attachment, location);
  } catch (error) {
    Zotero.debug(`[zaibar-cite] openCitation failed: ${String(error)}`);
  }
}
