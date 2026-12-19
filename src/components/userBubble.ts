/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * userBubble.ts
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

import { ChatBox } from './chatBox';
import { getString } from '../utils/locale';
import { applyChatAuxiliaryFontSize } from '../utils/chatFontSize';

export function createUserMessageBubble(
  doc: Document,
  text: string,
  imageUrls: string[],
  openImageViewer: (images: string[], index: number) => void,
  referenceText?: string
): HTMLElement {
  const wrapper = ChatBox({
    doc,
    isUser: true,
    message: {
      text,
      images: imageUrls,
      reference: referenceText?.trim() ? referenceText : undefined,
      openImage: (index) => openImageViewer(imageUrls, index),
    },
  });
  wrapper.dataset.chatPreviewText =
    text.trim() || (imageUrls.length > 0 ? getString('chat-turn-navigator-image-message') : referenceText?.trim() || '');
  if (referenceText) applyChatAuxiliaryFontSize(wrapper);
  return wrapper;
}
