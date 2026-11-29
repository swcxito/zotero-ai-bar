/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatBox.ts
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

import { Icons } from './common';
import { getString } from '../utils/locale';
import { renderedElementToPlainText } from '../utils/chatSelectionCopy';
import { ActionButton } from './buttons/actionButton';

export interface ChatBoxProps {
  doc: Document;
  isUser?: boolean;
  onRegenerate?: () => void;
}

/**
 * Return a chat message's answer text for copying, excluding reasoning
 * ("thinking") cards, tool-call boxes, and the "Source:" label. These live
 * inside `.chat-message` but are not part of the final answer - copying
 * `textContent` directly would leak the model's reasoning and the source
 * label into the clipboard.
 */
function getAnswerText(messageEl: Element | null | undefined): string {
  if (!messageEl) return '';
  const clone = messageEl.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('.chat-tool-activity, .tool-call-box, .chat-source-label').forEach((el) => el.remove());
  return renderedElementToPlainText(clone);
}

export function ChatBox({ doc, isUser = false, onRegenerate }: ChatBoxProps): Element {
  const box = ztoolkit.UI.createElement(doc, 'div', {
    tag: 'div',
    classList: [
      'w-full',
      'min-w-0',
      'flex',
      'animate-in',
      'fade-in',
      'slide-in-from-bottom-3',
      'duration-300',
      'flex-col',
      ...(isUser ? ['items-end', 'min-w-[160px]', 'w-full', 'justify-end', 'self-end'] : ['items-start', 'w-full']),
    ],
    children: [
      {
        tag: 'div',
        classList: [
          'chat-message',
          'min-w-0',
          'transition-all',
          'duration-300',
          'w-full',
          'text-justify',
          'break-words',
          ...(isUser
            ? [
                'px-5',
                'py-3.5',
                'rounded-2xl',
                'bg-rose-500',
                'text-white',
                'dark:bg-rose-600',
                'rounded-tr-none',
                'shadow-md',
                'shadow-rose-200/50',
                'dark:shadow-none',
                'text-sm',
                'leading-relaxed',
              ]
            : ['pr-4', 'w-full', 'text-slate-800', 'dark:text-rose-50/90', 'text-[15px]', 'leading-relaxed', 'py-1']),
        ],
      },
      //todo: add streaming indicator
      // Actions container
      {
        tag: 'div',
        classList: [
          'chat-actions',
          'mt-4',
          'flex',
          'items-center',
          'gap-1.5',
          ...(isUser ? ['justify-end'] : ['justify-start', 'opacity-60', 'hover:opacity-100', 'transition-opacity', 'duration-300', 'hidden']),
        ],
        styles: {
          textAlign: 'justify',
          // textJustify: "inter-ideograph",
        },
        children: [
          ActionButton({
            label: 'Copy',
            icon: Icons.Copy,
            title: getString('chat-copy-text'),
            onClick: (_e, btn) => {
              const container = btn.closest('.items-start') || btn.closest('.items-end');
              const messageEl = container?.querySelector('.chat-message');
              const text = getAnswerText(messageEl);
              if (text) {
                new ztoolkit.Clipboard().addText(text, 'text/plain').copy();
                const span = btn.querySelector('.btn-label');
                if (span) {
                  const originalText = span.textContent;
                  span.textContent = 'Copied';
                  setTimeout(() => {
                    span.textContent = originalText;
                  }, 4000);
                }
              }
            },
          }),
          ActionButton({
            label: 'COPY MD',
            icon: Icons.Markdown,
            title: getString('chat-copy-markdown'),
            onClick: (_e, btn) => {
              const container = btn.closest('.items-start') || btn.closest('.items-end');
              const messageEl = container?.querySelector('.chat-message');
              const markdown = (container as HTMLElement)?.dataset?.markdown || (messageEl as HTMLElement)?.dataset?.markdown;

              const textToCopy = markdown || getAnswerText(messageEl);

              if (textToCopy) {
                new ztoolkit.Clipboard().addText(textToCopy, 'text/plain').copy();
                const span = btn.querySelector('.btn-label');
                if (span) {
                  const originalText = span.textContent;
                  span.textContent = 'Copied';
                  setTimeout(() => {
                    span.textContent = originalText;
                  }, 4000);
                }
              }
            },
          }),
          ...(!isUser && onRegenerate
            ? [
                // createActionButton({
                //   label: "NOTE",
                //   icon: Icons.Note,
                //   title: getString("chat-save-as-note"),
                //   // TODO: Add note logic
                //   onClick: (_e, _btn) => {
                //     // Placeholder for NOTE functionality
                //     if (!Zotero.getMainWindow().ZoteroContextPane.activeEditor || !annotation)
                //       return;
                //     annotation.comment = (_btn.closest(".items-start") as HTMLElement).dataset.markdown || "";
                //     addon.data.currentReader?._addToNote([annotation]);
                //   }
                // }),
                ActionButton({
                  label: 'Retry',
                  icon: Icons.Redo,
                  title: getString('chat-regenerate-response'),
                  classList: ['retry-action'],
                  onClick: (_e, _btn) => {
                    if (onRegenerate) onRegenerate();
                  },
                }),
              ]
            : []),
        ],
      },
    ],
  }) as HTMLElement;
  if (!isUser) box.dataset.chatRole = 'assistant';
  return box;
}
