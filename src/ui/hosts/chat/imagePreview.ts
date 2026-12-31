/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * imagePreview.ts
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

import { asChatImage, type ChatImage } from '../../../utils/chatImages';
import { getChatUI } from '../../../runtime/chatRuntime';
import { windowServices } from '../../../runtime/windowServices';
import { getReaderByTabId } from '../../../modules/tabObserver';
import { isUsableNode, unwaiveXrays } from '../../../utils/domLife';
import { getPref } from '../../../utils/prefs';
import { openCapturePreview } from '../../../modules/capture';
import { ensureSkinStyles, registerChatSkinRoot } from '../../../utils/chatSkin';

export const MAX_IMAGES = 9;

// Draft attachments, sent messages and tool cards share the same overlay.
let activeOverlay: (() => void) | undefined;

export function closeImageOverlay() {
  activeOverlay?.();
}

export function createImageViewer(
  images: (string | ChatImage)[],
  startIndex: number,
  parent: HTMLElement | ShadowRoot,
  ownerDoc: Document
): { overlay: HTMLElement; close: () => void } {
  closeImageOverlay();
  if (!('host' in parent)) ensureSkinStyles(ownerDoc);
  const close = () => {
    if (activeOverlay !== close) return;
    activeOverlay = undefined;
    if (!isUsableNode(ownerDoc)) return;
    ownerDoc.defaultView?.removeEventListener('unload', close);
    view.destroy();
  };
  const view = getChatUI(ownerDoc).viewer(parent, {
    images: images.map(asChatImage),
    startIndex,
    overlay: true,
    skin: registerChatSkinRoot,
    close,
    t: windowServices.t,
  });

  activeOverlay = close;
  ownerDoc.defaultView?.addEventListener('unload', close, { once: true });
  return { overlay: view.element()!, close };
}

export function showChatImages(anchor: HTMLElement, images: (string | ChatImage)[], index: number, sourceTabId?: string) {
  const root = anchor.getRootNode() as Document | ShadowRoot;
  const doc = anchor.ownerDocument;
  if ('host' in root) {
    if (getPref('imagePreview.location') === 'window') {
      closeImageOverlay();
      openCapturePreview(images, index);
      return;
    }
    const reader = sourceTabId ? getReaderByTabId(sourceTabId) : undefined;
    // Zotero draws the selection popup outside the nested PDF iframe. Mount
    // in the reader document so the overlay and popup share a stacking context.
    const body = unwaiveXrays(reader?._iframeWindow?.document)?.body;
    if (body) return createImageViewer(images, index, body, body.ownerDocument);
    return createImageViewer(images, index, root, doc);
  }
  return createImageViewer(images, index, doc.body || doc.documentElement, doc);
}

export function imageDraft(
  anchor: HTMLElement | (() => HTMLElement | undefined),
  sectionId: string,
  onChange: (images: ChatImage[]) => void,
  source: () => string | undefined
) {
  let viewer: ReturnType<typeof createImageViewer> | undefined;
  const read = () => addon.data.inputImages.get(sectionId) ?? [];
  const render = () => onChange([...read()]);
  const close = () => {
    viewer?.close();
    viewer = undefined;
  };
  return {
    render,
    getCount: () => read().length,
    isFull: () => read().length >= MAX_IMAGES,
    addImage(dataUrl: string, caption?: string) {
      const images = read();
      if (images.length >= MAX_IMAGES) return;
      images.push({ src: dataUrl, caption });
      addon.data.inputImages.set(sectionId, images);
      render();
    },
    remove(index: number) {
      const images = read();
      images.splice(index, 1);
      if (!images.length) addon.data.inputImages.delete(sectionId);
      render();
    },
    open(index: number) {
      const images = read();
      const target = typeof anchor === 'function' ? anchor() : anchor;
      if (!images[index] || !target) return;
      viewer = showChatImages(target, images, index, source() ?? addon.chatManager.currentTabID);
    },
    destroy: close,
  };
}
