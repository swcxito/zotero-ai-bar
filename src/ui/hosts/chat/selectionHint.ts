/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * selectionHint.ts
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

import { broadcastSelectionHint } from './inputArea';
import { getSelectionLocation, type ReferenceLocation } from '../../../modules/referenceLocation';

/**
 * Push the current reader text-selection state into every registered composer.
 * Each composer decides whether the selection belongs to its active tab.
 */
export function refreshSelectionHints() {
  const text = addon.data.selection.text;
  const selectedTabId = (addon.data.selection.currentReader as any)?.tabID as string | undefined;
  broadcastSelectionHint(text, selectedTabId);
}

/** Read live selection state at send time, before a popup polling tick can run. */
export function getCurrentSelectionSnapshot(sourceTabId?: string): {
  text?: string;
  contextPromise?: Promise<string[] | undefined>;
  location?: ReferenceLocation;
} {
  const selection = addon.data.selection;
  const reader = selection.currentReader as any;
  if (!sourceTabId || reader?.tabID !== sourceTabId) return {};
  let cleared: boolean;
  try {
    cleared = typeof reader._internalReader?.getSelectionPosition === 'function' && reader._internalReader.getSelectionPosition() === null;
  } catch {
    // A closed reader cannot provide a selection for the next message.
    cleared = true;
  }
  if (cleared) {
    selection.text = undefined;
    selection.contextPromise = undefined;
    selection.currentAnnotation = undefined;
    refreshSelectionHints();
    return {};
  }
  return selection.text?.trim() ? { text: selection.text, contextPromise: selection.contextPromise, location: getSelectionLocation() } : {};
}
