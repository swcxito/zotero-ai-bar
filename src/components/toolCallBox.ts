/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * toolCallBox.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { getChatUI, ownChatView } from './chatRuntime';
import { windowServices } from './windowServices';
import type { ToolDetails, ToolData } from '../ui/chat/contract';
import { Icons } from './common';
import { IconView } from './iconView';

export interface ToolCallBoxProps {
  doc: Document;
  toolName: string;
  icon?: string;
  summary: string;
  details: ToolDetails;
  isExpanded?: boolean;
}

const ICON_MAP: Record<string, string> = {
  grep: Icons.Search,
  read: Icons.Book,
  get_selected_items: Icons.Book,
  glob: Icons.FolderOpen,
  tree: Icons.Tree,
  search_papers: Icons.Search,
  web_search: Icons.Search,
  google_search: Icons.Search,
  add_paper: Icons.Add,
  ask_user: Icons.CircleQuestion,
  translate: Icons.Translate,
  capture_page: Icons.Screenshot,
  thinking: Icons.Brain,
};

const cards = new WeakMap<HTMLElement, (summary: string, details?: ToolDetails, expanded?: boolean) => void>();

export function ToolCallBox({ doc, toolName, icon, summary, details, isExpanded = false }: ToolCallBoxProps): HTMLElement {
  const box = doc.createElement('div');
  box.className = 'tool-call-box my-2 w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-50 dark:border-zinc-700 dark:bg-zinc-800';
  let data: ToolData = {
    ...windowServices,
    name: toolName,
    summary,
    details: details ?? '',
    expanded: isExpanded,
    drawIcon(target) {
      ztoolkit.UI.appendElement(IconView({ iconMarkup: icon || ICON_MAP[toolName] || Icons.Wrench, sizeRem: 1 }), target);
    },
  };
  const view = getChatUI(doc).tool(box, data);
  cards.set(box, (label, content = data.details, expanded = data.expanded) => {
    data = { ...data, summary: label, details: content, expanded };
    view.update(data);
  });
  ownChatView(box, () => {
    cards.delete(box);
    view.destroy();
  });
  return box;
}

export function updateToolCallBox(box: HTMLElement, summary: string, details?: ToolDetails, expanded?: boolean) {
  cards.get(box)?.(summary, details, expanded);
}
