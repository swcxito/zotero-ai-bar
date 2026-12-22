import { isUsableNode } from '../utils/domLife';
/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * readerBarPopup.ts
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

import { metadataItem } from '../utils/attachments';
import { disposeMenusWithin } from '../components/menuController';
import { config } from '../../package.json';
import { registerChatSkinRoot } from '../utils/chatSkin';
import { getSelectionContext } from '../utils/selectionContext';
import { getString } from '../utils/locale';
import { getPref } from '../utils/prefs';
import { aiBarCommands } from '../utils/prompts';
import { ActionButton } from '../components/buttons/actionButton';
import { ModelInfo, registerModelInfoAnchor, unregisterModelInfoAnchors } from '../components/modelInfo';
import { ExpandButton, ExpandMenuItem } from '../components/buttons/expandButton';
import { Icons } from '../components/common';
import { IconView } from '../components/iconView';
import { refreshSelectionHints } from './selectionHint';
import { getSelectionLocation } from './referenceLocation';
import { getArticleSessionId } from './chatWorkspace';

function getTargetLanguage(): string {
  const prefLang = getPref('translate.targetLanguage');
  return prefLang || Zotero.locale;
}

export function formatPopupActionLabel(label: string, locale: string = Zotero.locale): string {
  return String(locale).toLowerCase().startsWith('zh') ? `【${label}】` : `[${label}]`;
}

// Zotero can rebuild a selection popup several times for the same reader
// (for example while scrolling). Keep at most one lifecycle watcher per
// reader so an older popup cannot later clear the state of a newer one.
const selectionPopupWatchers = new Map<object, () => void>();
const autoTranslations = new Map<object, { key: string; cancel?: () => void }>();

function getReaderSelectionPosition(reader: any): unknown {
  try {
    const internal = reader._internalReader;
    if (typeof internal?.getSelectionPosition !== 'function') return undefined;
    return internal.getSelectionPosition();
  } catch {
    return undefined;
  }
}

function clearAutoTranslation(reader: object) {
  autoTranslations.get(reader)?.cancel?.();
  autoTranslations.delete(reader);
}

function clearReaderSelection(reader: object) {
  clearAutoTranslation(reader);
  if (addon.data.selection.currentReader !== reader) return;
  addon.data.selection.text = undefined;
  addon.data.selection.contextPromise = undefined;
  addon.data.selection.currentAnnotation = undefined;
  refreshSelectionHints();
}

// TODO 支持其它格式

export function getReaderSourceLabel(reader?: _ZoteroTypes.ReaderInstance<'pdf' | 'epub' | 'snapshot'>) {
  const isValidTitle = (value?: unknown) => {
    if (typeof value !== 'string') return false;
    const text = value.trim();
    if (!text) return false;
    return !/^(pdf|epub|snapshot)$/i.test(text);
  };

  const getItemTitle = (item?: any) => {
    if (!item) return undefined;
    const title = item?.getField?.('title') || item?.getDisplayTitle?.() || item?.title;
    return isValidTitle(title) ? String(title).trim() : undefined;
  };

  const getFileName = (item?: any) => {
    if (!item) return undefined;
    const name = item?.attachmentFilename || item?.getFilename?.() || item?.getField?.('filename');
    if (typeof name === 'string' && name.trim()) return name.trim();

    const filePath = item?.getFilePath?.();
    if (typeof filePath === 'string' && filePath.trim()) {
      const normalized = filePath.replace(/\\/g, '/');
      return normalized.split('/').pop() || undefined;
    }

    return undefined;
  };

  const itemID = reader?.itemID;
  if (itemID) {
    const item = Zotero.Items.get(itemID) as any;

    const parentItem = item ? metadataItem(item) : undefined;

    const title = getItemTitle(parentItem) || getItemTitle(item);
    if (title) return title;

    const fileName = getFileName(item);
    if (fileName) return fileName;
  }
  return getString('sidepane-title');
}

/**
 * must call once in main window otherwise CSS file won't be loaded in reader popup.
 * register CSS in main window so that it can be read by reader popup.
 * CSS cannot be loaded if we inject it directly in reader popup.
 **/
export function registerAIBarStyleSheet(win: _ZoteroTypes.MainWindow) {
  const doc = win.document;
  const styles = ztoolkit.UI.createElement(doc, 'link', {
    properties: {
      type: 'text/css',
      rel: 'stylesheet',
      href: `chrome://${addon.data.config.addonRef}/content/zoteroAIBar.css`,
    },
  });
  doc.documentElement?.appendChild(styles);
  const skinStyles = ztoolkit.UI.createElement(doc, 'link', {
    properties: {
      type: 'text/css',
      rel: 'stylesheet',
      href: `chrome://${addon.data.config.addonRef}/content/styles/skins.css`,
    },
  });
  doc.documentElement?.appendChild(skinStyles);
}

/**
 * 将 KaTeX 字体 @font-face 规则注册到主窗口文档级。
 * 必须在主窗口加载时注入，Shadow DOM 内的 <link> 的 @font-face
 * 不会注册到浏览器字体表。
 */
export function registerKaTeXFontSheet(win: _ZoteroTypes.MainWindow) {
  const doc = win.document;
  if (doc.querySelector(`link[href*="katex.min.css"]`)) return;
  const link = ztoolkit.UI.createElement(doc, 'link', {
    properties: {
      type: 'text/css',
      rel: 'stylesheet',
      href: `chrome://${addon.data.config.addonRef}/content/styles/katex.min.css`,
    },
  });
  doc.documentElement?.appendChild(link);
}

// entry point for reader popup
export function registerReaderInitializer() {
  const handler = ({ reader, doc, params, append }: any) => {
    // React can render the old popup while clearing the reader selection.
    // Its annotation text is a snapshot, not proof of a live selection.
    if (getReaderSelectionPosition(reader) === null || !params.annotation?.text?.trim()) {
      selectionPopupWatchers.get(reader)?.();
      clearReaderSelection(reader);
      return;
    }
    // addon.hooks.onReaderPopupShow(event);
    addon.data.selection.text = params.annotation.text?.trim();
    ztoolkit.log(addon.data.selection.text, 'selected');
    if (getPref('extend-selection-context')) {
      addon.data.selection.contextPromise = getSelectionContext(reader, params);
    } else {
      addon.data.selection.contextPromise = Promise.resolve(undefined);
    }
    // ztoolkit.log(doc);
    // ztoolkit.log(append);
    // ztoolkit.log("annotation", params.annotation);
    ztoolkit.log('Creating Ask AI Bar');
    addon.data.selection.currentAnnotation = params.annotation;
    addon.data.selection.currentReader = reader;
    if (reader._internalReader._type === 'pdf') {
      const readerKey = reader as object;
      selectionPopupWatchers.get(readerKey)?.();
      const fragment = renderAIBar(doc, reader);
      // Grab the container BEFORE `append(fragment)` — appending a
      // DocumentFragment moves its children and leaves the fragment empty,
      // so querying the fragment afterwards would find nothing. The element
      // reference itself stays valid once moved into the live DOM.
      const container = fragment.querySelector('.ai-bar-container') as HTMLElement | null;
      append(fragment);
      // Expand the selection hint bar above the input area for this tab.
      refreshSelectionHints();
      // When the popup closes (user clicks away / cancels selection), clear
      // the cached selection so a follow-up sidebar question doesn't see a
      // stale `selection.text` and mistakenly emit a <selection> block for
      // text the user no longer has highlighted. This also collapses the
      // selection hint bar.
      //
      // Poll the reader's own popup state and the injected container. Do not
      // attach a MutationObserver to Zotero's React document tree here:
      // selection-popup renders can cross compartments while React is
      // committing, which intermittently makes Gecko reject observe() even
      // with an otherwise valid MutationObserverInit.
      if (container) {
        const popupContainer = container;
        const ownerDoc = doc;
        const view = ownerDoc.defaultView;
        const annotation = params.annotation;
        const isSelectionStillOpen = (): boolean | undefined => {
          const position = getReaderSelectionPosition(reader);
          return position === undefined ? undefined : position !== null;
        };
        let timer: number | undefined;
        let stopped = false;
        // Clear the selection before cleanup, so a cleanup error cannot leave a stale reference in the chat.
        const onDocumentUnload = () => {
          try {
            clearReaderSelection(reader);
          } finally {
            stop();
          }
        };
        function stop() {
          if (stopped) return;
          stopped = true;
          if (selectionPopupWatchers.get(readerKey) === stop) {
            selectionPopupWatchers.delete(readerKey);
          }
          if (isUsableNode(ownerDoc)) {
            if (timer !== undefined && view) view.clearInterval(timer);
            view?.removeEventListener('pagehide', onDocumentUnload);
          }
          disposeMenusWithin(popupContainer);
          unregisterModelInfoAnchors(popupContainer);
        }
        const onPopupGone = () => {
          try {
            clearAutoTranslation(reader);
            // Selecting new text re-renders the popup: a newer selection has
            // already overwritten the cached state — leave it alone.
            if (addon.data.selection.currentAnnotation === annotation) clearReaderSelection(reader);
          } finally {
            stop();
          }
        };
        if (view) {
          selectionPopupWatchers.set(readerKey, stop);
          view.addEventListener('pagehide', onDocumentUnload, { once: true });
          timer = view.setInterval(() => {
            // A newer popup/selection owns the shared state now.
            if (addon.data.selection.currentAnnotation !== annotation) {
              stop();
              return;
            }

            if (!isUsableNode(container)) {
              stop();
              return;
            }
            const isOpen = isSelectionStillOpen();
            if (!container.isConnected) {
              // Popup dismissal can leave the highlight active. Keep watching
              // it until cancellation or a replacement popup takes ownership.
              if (isOpen !== true) onPopupGone();
              return;
            }
            if (isOpen === false) onPopupGone();
          }, 400);
        }
      }
      smartAutoTranslate(reader, params, container);
    }
  };
  addon.data._readerPopupHandler = handler;
  Zotero.Reader.registerEventListener('renderTextSelectionPopup', handler, config.addonID);
}

export function unregisterReaderInitializer() {
  for (const stop of [...selectionPopupWatchers.values()]) stop();
  selectionPopupWatchers.clear();
  for (const reader of autoTranslations.keys()) clearAutoTranslation(reader);
  if (addon.data._readerPopupHandler) {
    Zotero.Reader.unregisterEventListener('renderTextSelectionPopup', addon.data._readerPopupHandler);
  }
}

function smartAutoTranslate(
  reader: _ZoteroTypes.ReaderInstance<'pdf' | 'epub' | 'snapshot'>,
  params: { annotation: _ZoteroTypes.Annotations.AnnotationJson },
  container: HTMLElement | null
) {
  const selectedText = params.annotation.text?.trim();
  const view = container?.ownerDocument.defaultView;
  if (getPref('translate.enableAuto') && selectedText && container && view) {
    // Annotation objects are recreated on popup renders. Compare the text
    // and document position so scrolling/dismissal cannot translate twice.
    const key = JSON.stringify([selectedText, params.annotation.position]);
    const previous = autoTranslations.get(reader);
    if (previous?.key === key && !previous.cancel) return;
    clearAutoTranslation(reader);
    const autoTranslateContext = getPref('translate.extendContext');
    const isExtendContextEnabled = getPref('extend-selection-context');
    const followContextSetting =
      autoTranslateContext === 'follow' ||
      (autoTranslateContext === 'always' && isExtendContextEnabled) ||
      (autoTranslateContext === 'never' && !isExtendContextEnabled);
    const selectionContextPromise = followContextSetting
      ? addon.data.selection.contextPromise
      : autoTranslateContext === 'always'
        ? getSelectionContext(reader, params)
        : Promise.resolve(undefined);
    const pending: { key: string; cancel?: () => void } = { key };
    autoTranslations.set(reader, pending);
    // Wait until React has committed the popup before checking its lifetime.
    const timer = view.setTimeout(() => {
      pending.cancel = undefined;
      if (autoTranslations.get(reader) !== pending) return;
      if (getReaderSelectionPosition(reader) === null) {
        clearReaderSelection(reader);
        return;
      }
      if (!container.isConnected || !getPref('translate.enableAuto')) {
        clearAutoTranslation(reader);
        return;
      }
      void sendStructuredTranslation(reader, selectionContextPromise, selectedText);
    }, 0);
    pending.cancel = () => view.clearTimeout(timer);
  }
}

async function sendStructuredTranslation(
  reader: _ZoteroTypes.ReaderInstance<'pdf' | 'epub' | 'snapshot'>,
  contextPromise?: Promise<string[] | undefined>,
  selectedTextSnapshot?: string
) {
  const selectedText = selectedTextSnapshot ?? addon.data.selection.text;
  if (!selectedText) return;

  await addon.chatManager.sendTranslationRequest({
    targetLanguage: getTargetLanguage(),
    selectedText,
    sourceLabel: getReaderSourceLabel(reader),
    isFromPopup: true,
    contextPromise,
    itemId: reader.itemID!,
    sourceTabId: reader.tabID,
  });
}

function renderAIBar(doc: Document, reader: _ZoteroTypes.ReaderInstance<'pdf' | 'epub' | 'snapshot'>): DocumentFragment {
  // ── Insert styles ────────────────
  if (!doc.querySelector(`link[href="chrome://${addon.data.config.addonRef}/content/zoteroAIBar.css"]`)) {
    const styles = ztoolkit.UI.createElement(doc, 'link', {
      properties: {
        type: 'text/css',
        rel: 'stylesheet',
        href: `chrome://${addon.data.config.addonRef}/content/zoteroAIBar.css`,
      },
    });
    doc.head?.appendChild(styles);
  }
  if (!doc.querySelector(`link[href="chrome://${addon.data.config.addonRef}/content/styles/skins.css"]`)) {
    const skinStyles = ztoolkit.UI.createElement(doc, 'link', {
      properties: {
        type: 'text/css',
        rel: 'stylesheet',
        href: `chrome://${addon.data.config.addonRef}/content/styles/skins.css`,
      },
    });
    doc.head?.appendChild(skinStyles);
  }

  async function handleAction(input: string) {
    if (!input) return;
    ztoolkit.log('Action:', input);
    const command = aiBarCommands[input];
    const selectedText = addon.data.selection.text;
    const contextPromise = selectedText ? addon.data.selection.contextPromise : undefined;
    const location = selectedText ? getSelectionLocation() : undefined;

    if (!selectedText && command) return;

    hideContainerOnTimeout();
    disableAll();

    if (input === 'translate') {
      await sendStructuredTranslation(reader, contextPromise, selectedText);
      return;
    }

    await addon.chatManager.sendChatRequest({
      // If input matches a command, use the command's prompt; otherwise treat input as a custom prompt
      userPrompt: command?.getPrompt(getTargetLanguage()) ?? input,
      displayUserText: command ? formatPopupActionLabel(getString(command.label)) : input,
      selectionSnapshot: { text: selectedText, contextPromise, location },
      sourceLabel: getReaderSourceLabel(reader),
      isFromPopup: true,
      // Enable auto-copy for smartCopy command only
      doesCopyResponse: input === 'smartCopy',
      itemId: reader.itemID!,
      sourceTabId: reader.tabID,
      sessionId: getArticleSessionId(reader.tabID),
      sessionKind: 'article',
    });
  }

  // Create AI buttons from commands in specific order: explain, translate, smartCopy
  const CommandButtons = () => {
    const commandOrder = ['explain', 'translate', 'smartCopy'];
    return commandOrder.map((id) => {
      const command = aiBarCommands[id];
      return ActionButton({
        label: getString(command.label),
        icon: command.icon,
        classList: ['ai-btn'],
        onClick: async () => handleAction(command.id),
      });
    });
  };

  // Build menu items: built-in + user prompts
  const expandMenuItems: ExpandMenuItem[] = [
    {
      id: 'summarize',
      icon: aiBarCommands.summarize.icon,
      label: getString(aiBarCommands.summarize.label),
      onClick: () => handleAction('summarize'),
    },
  ];

  // Add user prompts from addon.data.userPrompts
  const userPrompts = addon.data.userPrompts || [];
  for (const up of userPrompts) {
    // Drafts (prompts without text) stay in the editor only.
    if (!up.prompt?.trim()) continue;
    expandMenuItems.push({
      id: `user-${up.id}`,
      icon: Icons.Sparkle,
      label: up.name,
      onClick: async () => {
        const selectedText = addon.data.selection.text;
        if (!selectedText) return;
        hideContainerOnTimeout();
        disableAll();
        await addon.chatManager.sendChatRequest({
          userPrompt: up.prompt,
          displayUserText: formatPopupActionLabel(up.name),
          selectionSnapshot: { text: selectedText, contextPromise: addon.data.selection.contextPromise, location: getSelectionLocation() },
          sourceLabel: getReaderSourceLabel(reader),
          isFromPopup: true,
          itemId: reader.itemID!,
          sourceTabId: reader.tabID,
          sessionId: getArticleSessionId(reader.tabID),
          sessionKind: 'article',
        });
      },
    });
  }

  const fragment = ztoolkit.UI.createElement(doc, 'fragment', {
    children: [
      {
        tag: 'div',
        classList: ['ai-bar-container'],
        children: [
          ModelInfo(),
          ...CommandButtons(),
          ExpandButton({
            label: getString('reader-bar-expand'),
            menuItems: expandMenuItems,
          }),
          // Ask (Input Group)
          {
            tag: 'div',
            classList: ['input-group'],
            children: [
              {
                tag: 'textarea',
                properties: {
                  placeholder: getString('reader-bar-ask-placeholder'),
                  rows: 1,
                },
                listeners: [
                  {
                    type: 'focus',
                    listener: () => {
                      // Add overlay element to prevent reader's global keydown handler
                      // making sure backspace will ont close popup.
                      // only for Zotero 8
                      if (!doc.querySelector('.context-menu-overlay')) {
                        const overlay = doc.createElement('div');
                        overlay.className = 'context-menu-overlay';
                        overlay.style.cssText = 'position: fixed; inset: 0; pointer-events: none; z-index: -1; opacity: 0;';
                        doc.body.appendChild(overlay);
                      }
                    },
                  },
                  {
                    type: 'blur',
                    listener: (e: Event) => {
                      const input = e.currentTarget as HTMLTextAreaElement;
                      if (!input.value) {
                        input.rows = 1;
                        input.style.height = 'auto';
                      }
                      // Remove overlay element when textarea loses focus
                      const overlay = doc.querySelector('.context-menu-overlay');
                      if (overlay) {
                        overlay.remove();
                      }
                    },
                  },
                  {
                    type: 'input',
                    listener: (e: Event) => {
                      const input = e.currentTarget as HTMLTextAreaElement;
                      const group = input.parentElement as HTMLElement;
                      const bar = group.parentElement as HTMLElement;

                      if (input.value.length > 0) {
                        bar.classList.add('has-input');
                      } else {
                        bar.classList.remove('has-input');
                      }

                      // Auto grow height
                      input.style.height = 'auto';
                      const newHeight = Math.min(input.scrollHeight, 100);
                      input.style.height = newHeight + 'px';
                    },
                  },
                  {
                    type: 'keydown',
                    listener: (e: Event) => {
                      const ke = e as KeyboardEvent;
                      if (ke.key === 'Enter' && !ke.shiftKey) {
                        ke.preventDefault();
                        const input = ke.currentTarget as HTMLTextAreaElement;
                        handleAction(input.value.trim());
                      }
                    },
                  },
                ],
              },
              {
                tag: 'button',
                classList: ['ai-send-btn'],
                properties: {
                  type: 'button',
                },
                children: [IconView({ iconMarkup: Icons.Send, sizeRem: 0.875 })],
                listeners: [
                  {
                    type: 'click',
                    listener: (e: Event) => {
                      // e.stopPropagation();
                      const btn = e.currentTarget as HTMLButtonElement;
                      const input = btn.previousElementSibling as HTMLTextAreaElement;
                      handleAction(input.value.trim());
                    },
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  });
  const container = fragment.querySelector('.ai-bar-container') as HTMLElement;
  registerChatSkinRoot(container);
  const modelInfoEl = fragment.querySelector('#ai-bar-model-info') as HTMLElement | null;
  if (modelInfoEl) registerModelInfoAnchor(modelInfoEl);
  // Mark the textarea as contenteditable so Zotero reader's isTextBox() check
  // (reader/src/common/lib/utilities.js) recognises it as a text field and skips
  // single-key shortcuts (R/L start Read Aloud, H hand tool, S pointer tool).
  // isTextBox only matches <input type="text"> or [contenteditable="true"]; it
  // does not match <textarea> natively. The attribute has no effect on the
  // textarea's native editing behavior (form controls take precedence).
  const popupTextarea = fragment.querySelector('textarea') as HTMLTextAreaElement | null;
  popupTextarea?.setAttribute('contenteditable', 'true');
  function hideContainerOnTimeout(delay: number = 500) {
    setTimeout(() => {
      container.style.display = 'none';
    }, delay);
  }

  function adjustPopupPosition() {
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const docWidth = doc.documentElement.clientWidth;
    const margin = 10;

    // The left boundary must account for the reader's left sidebar
    // (thumbnails / annotations / outline). When open it sits at the left edge
    // of the reader iframe, so the popup must not extend past its right edge -
    // otherwise a selection near the left page column lets the (max-content)
    // AI bar slide left and overlap the sidebar. #sidebarContainer is only in
    // the DOM while the sidebar is open, so a null result means the sidebar is
    // closed and the left boundary is just `margin`.
    const sidebar = doc.getElementById('sidebarContainer');
    const sidebarRight = sidebar ? sidebar.getBoundingClientRect().right : 0;
    const leftBound = Math.max(margin, sidebarRight + margin);

    let shiftX = 0;
    if (rect.left < leftBound) {
      shiftX = leftBound - rect.left;
    } else if (rect.right > docWidth - margin) {
      shiftX = docWidth - margin - rect.right;
    }

    if (shiftX !== 0) {
      container.style.transform = `translateX(calc(-50% + ${shiftX}px))`;
    }
  }

  // Adjust popup position if it exceeds the reader boundaries.
  setTimeout(adjustPopupPosition, 0);

  // for click end
  const disableAll = () => {
    container.querySelectorAll('button, textarea').forEach((el: Element) => {
      (el as HTMLButtonElement | HTMLTextAreaElement).disabled = true;
    });
  };
  return fragment;
}
