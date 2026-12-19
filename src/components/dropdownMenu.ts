/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * dropdownMenu.ts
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

import { IconView } from './iconView';

import { getChatUI } from './chatRuntime';
import type { DropdownData } from '../ui/chat/contract';
export type { DropdownMenuItem, DropdownMenuGroup } from '../ui/chat/contract';

const views = new WeakMap<Element, () => void>();

export function disposeDropdownMenu(menu: Element): void {
  views.get(menu)?.();
  views.delete(menu);
}
export type OpenDropdownMenuOptions = Omit<DropdownData, 'close' | 'detached' | 'icon'> & { container: HTMLElement };
type DropdownRoot = Document | ShadowRoot;

export function closeDropdownMenu(root: DropdownRoot, menuId: string) {
  const menu = root.getElementById(menuId);
  const view = menu?.ownerDocument.defaultView;
  if (menu && view) menu.dispatchEvent(new view.Event('zaibar-menu-close'));
  if (menu) disposeDropdownMenu(menu);
  menu?.remove();
}

/** Render options and positioning; bindMenu owns every interaction and resource. */
export function openDropdownMenu({ container, ...options }: OpenDropdownMenuOptions): HTMLElement {
  const { anchor, menuId, groups } = options;
  const root = anchor.getRootNode() as DropdownRoot;
  closeDropdownMenu(root, menuId);
  const view = getChatUI(anchor.ownerDocument).dropdown(container, {
    ...options,
    groups: groups.filter((group) => group.items.length),
    icon(target, iconMarkup, model) {
      ztoolkit.UI.appendElement(IconView({ iconMarkup, ...(model ? { extraClasses: ['model-dropdown-icon'], sizeRem: 1.2 } : {}) }), target);
    },
    detached: disposeDropdownMenu,
    close: () => closeDropdownMenu(root, menuId),
  });
  views.set(view.element, view.destroy);
  return view.element;
}
