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
import { bindMenu, disposeMenusWithin } from '../components/menuController';
import { config } from '../../package.json';
import { registerChatSkinRoot } from '../utils/chatSkin';
import { getSelectionContext } from '../utils/selectionContext';
import { getString } from '../utils/locale';
import { getPref } from '../utils/prefs';
import { aiBarCommands } from '../utils/prompts';
import { getChatUI, ownChatView, releaseChatView } from '../components/chatRuntime';
import { modelSelector, unregisterModelInfoAnchors } from '../components/modelInfo';
import { openDropdownMenu, type DropdownMenuItem } from '../components/dropdownMenu';
import { Icons } from '../components/common';
import { IconView } from '../components/iconView';
import { refreshSelectionHints } from './selectionHint';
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
        const onDocumentUnload = () => {
          stop();
          clearReaderSelection(reader);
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
          if (isUsableNode(popupContainer)) releaseChatView(popupContainer);
        }
        const onPopupGone = () => {
          stop();
          clearAutoTranslation(reader);
          // Selecting new text re-renders the popup: a newer selection has
          // already overwritten the cached state — leave it alone.
          if (addon.data.selection.currentAnnotation !== annotation) return;
          clearReaderSelection(reader);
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

    if (!selectedText && command) return;

    toolbar.disable();

    if (input === 'translate') {
      await sendStructuredTranslation(reader, contextPromise, selectedText);
      return;
    }

    await addon.chatManager.sendChatRequest({
      // If input matches a command, use the command's prompt; otherwise treat input as a custom prompt
      userPrompt: command?.getPrompt(getTargetLanguage()) ?? input,
      displayUserText: command ? formatPopupActionLabel(getString(command.label)) : input,
      selectionSnapshot: { text: selectedText, contextPromise },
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

  const commands = ['explain', 'translate', 'smartCopy'].map((id) => {
    const command = aiBarCommands[id];
    return { id: command.id, label: getString(command.label), icon: command.icon };
  });
  // Build menu items: built-in + user prompts
  const expandMenuItems: DropdownMenuItem[] = [
    {
      id: 'summarize',
      iconMarkup: aiBarCommands.summarize.icon,
      label: getString(aiBarCommands.summarize.label),
      onClick: () => handleAction('summarize'),
    },
  ];

  // Add user prompts from addon.data.userPrompts
  const userPrompts = addon.data.userPrompts || [];
  for (const up of userPrompts) {
    expandMenuItems.push({
      id: `user-${up.id}`,
      iconMarkup: Icons.Sparkle,
      label: up.name,
      onClick: async () => {
        const selectedText = addon.data.selection.text;
        if (!selectedText) return;
        toolbar.disable();
        await addon.chatManager.sendChatRequest({
          userPrompt: up.prompt,
          displayUserText: formatPopupActionLabel(up.name),
          selectionSnapshot: { text: selectedText, contextPromise: addon.data.selection.contextPromise },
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

  const fragment = doc.createDocumentFragment();
  const container = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div') as HTMLElement;
  container.className = 'ai-bar-container';
  fragment.append(container);
  registerChatSkinRoot(container);
  const toolbar = getChatUI(doc).mountToolbar(container, {
    container,
    commands,
    model: modelSelector,
    t: getString,
    send: handleAction,
    sendIcon: Icons.Send,
    expandIcon: Icons.Chevron,
    draw(target, iconMarkup, sizeRem) {
      ztoolkit.UI.appendElement(IconView({ iconMarkup, sizeRem }), target);
    },
    attachMenu(anchor) {
      const menuId = 'expand-' + crypto.randomUUID();
      const menu = bindMenu(
        anchor,
        () => openDropdownMenu({ menuId, anchor, container: anchor.parentElement!, groups: [{ items: expandMenuItems }] }),
        'hover',
        () => !anchor.disabled && !container.classList.contains('has-input')
      );
      const open = () => menu.open();
      anchor.addEventListener('click', open);
      return {
        close: menu.close,
        destroy() {
          anchor.removeEventListener('click', open);
          menu.dispose();
        },
      };
    },
  });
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
  const timer = setTimeout(adjustPopupPosition, 0);
  ownChatView(container, () => {
    clearTimeout(timer);
    toolbar.destroy();
  });
  return fragment;
}
