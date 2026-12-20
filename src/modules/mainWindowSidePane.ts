/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * mainWindowSidePane.ts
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

import { mountChatWorkspace } from './chat/workspace';
import { releaseChatView } from '../runtime/chatRuntime';
/**
 * Independent main-window side pane.
 *
 * Zotero has no official API for registering a standalone sidebar, so this
 * module injects a `splitter + vbox` pair directly into the main window's
 * outer hbox, appended after `#zotero-context-pane` (the last hbox child,
 * see zoteroPane.xhtml), so the pane sits at the window's right edge in
 * every tab — library and reader alike. The pane lives outside
 * `#tabs-deck`, so it is shared by all tabs.
 *
 * Layout:
 *   hbox
 *     ├─ #tabs-deck
 *     ├─ #zotero-context-splitter
 *     ├─ #zotero-context-pane
 *     ├─ #zaibar-sidepane-splitter   ← drag-resize + grippy collapse (native XUL)
 *     └─ #zaibar-sidepane (vbox)     ← shared Svelte workspace
 *
 * Each session has a shadow root for its messages. The composer lives in
 * a separate shadow root shared across sessions.
 *
 * A toggle button (`#zaibar-tb-sidepane-toggle`, plugin favicon) is added to
 * `#zotero-tabs-toolbar`; its `selected` attribute mirrors the expanded
 * state. Header icons use Zotero's context-fill SVGs + `fill: currentColor`
 * so they adapt to dark mode via `--fill-secondary`.
 *
 * Width/collapse state is persisted in plugin prefs (`sidepane.width`,
 * `sidepane.collapsed`) rather than Zotero's `zotero-persist`, because
 * `ZoteroPane.unserializePersist` runs before plugins inject their UI.
 */

import { config } from '../../package.json';
import { getString } from '../utils/locale';
import { getPref, setPref } from '../utils/prefs';
import { registerChatSkinRoot } from '../utils/chatSkin';
import { isReaderZoteroTab, removeWorkspaceSource, updateSelectedZoteroTab } from './chatWorkspace';

const SPLITTER_ID = 'zaibar-sidepane-splitter';
const PANE_ID = 'zaibar-sidepane';
const TOOLBAR_BTN_ID = 'zaibar-tb-sidepane-toggle';
const TOOLBAR_STYLE_ID = 'zaibar-tb-sidepane-toggle-style';
const DEFAULT_WIDTH = 340;
const MIN_WIDTH = 280;
const MIN_MAIN_CONTENT_WIDTH = 320;

let readerReadyTimer: number | undefined;
let pendingReaderTabId: string | undefined;
let sidePaneUserWidth = DEFAULT_WIDTH;
let sidePaneRenderedWidth = DEFAULT_WIDTH;
let sidePaneCollapsed = false;
let sidePaneResizeCleanup: (() => void) | undefined;
let sidePaneBoundsCleanup: (() => void) | undefined;

function getElements() {
  return addon.data.sidePaneElements;
}

function isSidePaneCollapsed(): boolean {
  const els = getElements();
  if (!els) return sidePaneCollapsed;
  return els.pane.getAttribute('collapsed') === 'true' || els.splitter.getAttribute('state') === 'collapsed';
}

function lockSidePaneWidth(pane: XULElement, width: number): void {
  const pixelWidth = `${Math.max(MIN_WIDTH, Math.round(width))}px`;
  pane.setAttribute('width', String(Math.max(MIN_WIDTH, Math.round(width))));
  pane.style.setProperty('width', pixelWidth, 'important');
  pane.style.setProperty('min-width', pixelWidth, 'important');
  pane.style.setProperty('max-width', pixelWidth, 'important');
  pane.style.setProperty('flex', '0 0 auto', 'important');
}

function constrainSidePaneWidth(host: HTMLElement, pane: XULElement, requestedWidth: number): number {
  const view = host.ownerDocument.defaultView;
  const hostRect = host.getBoundingClientRect();
  const mainDeck = host.ownerDocument.getElementById('tabs-deck');
  let reservedWidth = MIN_MAIN_CONTENT_WIDTH;

  for (const child of Array.from(host.children)) {
    if (child === pane || child === mainDeck || child.getAttribute('collapsed') === 'true' || child.hasAttribute('hidden')) continue;
    reservedWidth += child.getBoundingClientRect().width;
  }

  const visibleRight = Math.min(hostRect.right, view?.innerWidth ?? hostRect.right);
  const visibleHostWidth = Math.max(0, visibleRight - Math.max(0, hostRect.left));
  const maximumWidth = Math.max(MIN_WIDTH, Math.floor(visibleHostWidth - reservedWidth));
  let width = Math.min(maximumWidth, Math.max(MIN_WIDTH, Math.round(requestedWidth)));
  lockSidePaneWidth(pane, width);

  // XUL can enforce additional minimum sizes that aren't reflected in CSS.
  // Correct against the actual rendered edge so the pane never extends past
  // the visible Zotero window even when those native constraints take effect.
  const overflow = Math.ceil(pane.getBoundingClientRect().right - visibleRight);
  if (overflow > 0) {
    width = Math.max(MIN_WIDTH, width - overflow);
    lockSidePaneWidth(pane, width);
  }
  return width;
}

/** Register the main toolbar entry for both host modes. */
export function registerChatToolbarButton(win: _ZoteroTypes.MainWindow): void {
  const doc = win.document;
  if (!doc.getElementById(TOOLBAR_STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = TOOLBAR_STYLE_ID;
    style.textContent = `
#${TOOLBAR_BTN_ID} {
  background-image: url("chrome://${config.addonRef}/content/icons/favicon.svg");
  background-repeat: no-repeat;
  background-position: center;
  background-size: contain;
}`;
    doc.documentElement?.appendChild(style);
  }

  const tabsToolbar = doc.getElementById('zotero-tabs-toolbar');
  if (!tabsToolbar) return;
  if (doc.getElementById(TOOLBAR_BTN_ID)) {
    refreshChatToolbarButton(win);
    return;
  }
  const toggleBtn = (doc as any).createXULElement('toolbarbutton') as XULElement;
  toggleBtn.id = TOOLBAR_BTN_ID;
  toggleBtn.classList.add('zotero-tb-button');
  toggleBtn.setAttribute('tabindex', '-1');
  const windowMode = addon.chatManager.getCurrentHostMode() === 'window';
  toggleBtn.setAttribute('tooltiptext', windowMode ? getString('chat-window-open-tooltip' as any) : getString('sidepane-toggle-tooltip'));
  toggleBtn.addEventListener('command', async () => {
    if (addon.chatManager.getCurrentHostMode() === 'window') {
      try {
        const { ensureChatWindowReady, focusChatWindow } = await import('../utils/window');
        await ensureChatWindowReady();
        focusChatWindow();
      } catch (e) {
        ztoolkit.log('[zaibar] failed to open standalone chat window:', e);
      }
      return;
    }
    const els = getElements();
    if (!els) return;
    if (isSidePaneCollapsed()) {
      openSidePane();
    } else {
      setSidePaneCollapsed(true);
    }
  });
  tabsToolbar.insertBefore(toggleBtn, tabsToolbar.firstChild);
  refreshChatToolbarButton(win);
}

export function refreshChatToolbarButton(win: _ZoteroTypes.MainWindow): void {
  const btn = win.document.getElementById(TOOLBAR_BTN_ID);
  if (!btn) return;
  const windowMode = addon.chatManager.getCurrentHostMode() === 'window';
  btn.setAttribute('tooltiptext', windowMode ? getString('chat-window-open-tooltip' as any) : getString('sidepane-toggle-tooltip'));
  if (windowMode) {
    btn.removeAttribute('selected');
  } else {
    syncToggleButtonState();
  }
}

export function unregisterChatToolbarButton(win?: Window): void {
  const doc = win?.document ?? Zotero.getMainWindow()?.document;
  doc?.getElementById(TOOLBAR_BTN_ID)?.remove();
  doc?.getElementById(TOOLBAR_STYLE_ID)?.remove();
}

/**
 * Inject the side pane into a main window. Idempotent — safe to call once
 * per window from `onMainWindowLoad`.
 */
export function registerMainWindowSidePane(win: _ZoteroTypes.MainWindow): void {
  const doc = win.document;
  if (doc.getElementById(PANE_ID)) return;

  // Mount at the right edge of the shared hbox (after #zotero-context-pane,
  // its last child), so the pane is rightmost in every tab — same position
  // it has on the library tab, where the context pane stays collapsed.
  const hbox = doc.getElementById('zotero-context-pane')?.parentElement ?? doc.getElementById('tabs-deck')?.parentElement;
  if (!hbox) {
    Zotero.debug('[zaibar] sidePane: outer hbox not found, skipping injection');
    return;
  }

  const createXUL = (tag: string) => (doc as any).createXULElement(tag) as XULElement;

  // Pane-scoped stylesheet (auto-removed with the pane on unregister):
  // - `fill/stroke: currentColor` feeds Zotero's context-fill icons so they
  //   follow --fill-secondary in dark mode (Zotero's global toolbarbutton
  //   rule supplies `-moz-context-properties` + `color`, but not `fill`).
  // - Icons are set via background-image (like Zotero's svgicon mixin) so
  //   they scale to the button box; the `image` attribute can't scale.
  const styleEl = doc.createElement('style');
  styleEl.textContent = `
#${PANE_ID} toolbarbutton,
#${PANE_ID} .zaibar-sidepane-btn,
#${TOOLBAR_BTN_ID} {
  -moz-context-properties: fill, stroke;
  fill: currentColor;
  stroke: currentColor;
}
#${PANE_ID} .zaibar-sidepane-logo {
  width: 16px;
  height: 16px;
  margin-inline-end: 6px;
  background: url("chrome://${config.addonRef}/content/icons/favicon.svg") no-repeat center / contain;
}
#${PANE_ID} .zaibar-sidepane-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  margin: 0;
  padding: 3px;
  border: 0;
  border-radius: 5px;
  box-sizing: border-box;
  background-color: transparent;
  color: var(--fill-secondary, currentColor);
  cursor: pointer;
  background-repeat: no-repeat;
  background-position: center;
  background-size: 16px;
}
#${PANE_ID} button.zaibar-sidepane-btn:hover {
  background-color: var(--material-button-hover, rgba(127, 127, 127, .14));
}
#${PANE_ID} button.zaibar-sidepane-btn:disabled {
  cursor: default;
  opacity: .45;
}
#${SPLITTER_ID} {
  width: 5px;
  min-width: 5px;
  max-width: 5px;
  flex: 0 0 5px;
  cursor: col-resize;
  background: transparent;
  transition: background-color 120ms ease;
}
#${SPLITTER_ID}:hover,
#${SPLITTER_ID}[data-dragging="true"] {
  background: var(--color-accent-blue, rgba(60, 130, 220, .55));
}
#${PANE_ID} .zaibar-sidepane-btn-clear {
  background-image: url("chrome://zotero/skin/16/universal/empty-trash.svg");
}
#${PANE_ID} .zaibar-sidepane-btn svg {
  width: 16px;
  height: 16px;
}
#${PANE_ID} .zaibar-workspace-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
#${PANE_ID} .zaibar-workspace-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  max-width: 150px;
  height: 28px;
  padding: 4px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--fill-secondary, currentColor);
  cursor: pointer;
}
#${PANE_ID} .zaibar-workspace-tab[data-active="true"] {
  color: var(--fill-primary, currentColor);
  background: var(--material-button, rgba(127, 127, 127, .16));
}
#${PANE_ID} .zaibar-workspace-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
#${PANE_ID} .zaibar-workspace-tab-close {
  border: 0;
  padding: 0 2px;
  background: transparent;
  color: inherit;
  cursor: pointer;
  font-size: 14px;
}
#${TOOLBAR_BTN_ID} {
  background-image: url("chrome://${config.addonRef}/content/icons/favicon.svg");
  background-repeat: no-repeat;
  background-position: center;
  background-size: contain;
}
`;

  // ── Plugin-owned resize handle ───────────────────────────────────────
  // Use a plugin-owned resize handle instead of a native XUL splitter. The
  // latter also resizes Zotero's adjacent context pane and its grippy can
  // collapse the wrong sidebar.
  const splitter = createXUL('box');
  splitter.id = SPLITTER_ID;
  splitter.setAttribute('orient', 'horizontal');
  registerChatSkinRoot(splitter);

  // ── Pane ──────────────────────────────────────────────────────────────
  const pane = createXUL('vbox');
  pane.id = PANE_ID;
  registerChatSkinRoot(pane);
  const savedWidth = getPref('sidepane.width');
  sidePaneUserWidth = savedWidth > 0 ? Math.max(MIN_WIDTH, savedWidth) : DEFAULT_WIDTH;
  sidePaneRenderedWidth = sidePaneUserWidth;
  lockSidePaneWidth(pane, sidePaneRenderedWidth);
  pane.style.paddingLeft = '6px';
  pane.style.paddingRight = '6px';
  pane.style.boxSizing = 'border-box';
  pane.style.overflow = 'hidden';

  pane.appendChild(styleEl);
  const workspace = mountChatWorkspace(pane as unknown as HTMLElement, 'sidebar', applySidePaneUserWidth);

  // #zotero-context-pane is the hbox's last child, so appending puts the
  // pane at the window's right edge.
  hbox.append(splitter, pane);

  addon.data.sidePaneElements = { splitter, pane, workspace };

  // Restore the state from the previous Zotero session before syncing the
  // toolbar button, so startup follows the state in which the pane was closed.
  sidePaneCollapsed = getPref('sidepane.collapsed') === true;
  if (sidePaneCollapsed) {
    pane.setAttribute('collapsed', 'true');
    splitter.setAttribute('state', 'collapsed');
    splitter.setAttribute('substate', 'after');
  }

  const hostView = doc.defaultView;
  let lastViewportWidth = hostView?.innerWidth;
  const keepSidePaneWithinWindow = () => {
    const viewportWidth = hostView?.innerWidth;
    // Zotero dispatches resize-like layout work while readers are loading.
    // Ignore it unless the actual window width changed, otherwise temporary
    // native-pane sizes would alter the user's AI-Bar width.
    if (viewportWidth === undefined || viewportWidth === lastViewportWidth) return;
    lastViewportWidth = viewportWidth;
    sidePaneRenderedWidth = constrainSidePaneWidth(hbox, pane, sidePaneUserWidth);
  };
  hostView?.addEventListener('resize', keepSidePaneWithinWindow);
  sidePaneBoundsCleanup?.();
  sidePaneBoundsCleanup = () => {
    hostView?.removeEventListener('resize', keepSidePaneWithinWindow);
    sidePaneBoundsCleanup = undefined;
  };
  // Startup must restore the exact width saved at shutdown. Zotero's context
  // pane is still settling here, so constraining against its temporary size
  // would make the AI-Bar start narrower than the user's saved width.
  applySidePaneUserWidth();
  hostView?.requestAnimationFrame(() => applySidePaneUserWidth());

  splitter.addEventListener(
    'mousedown',
    (event: MouseEvent) => {
      if (event.button !== 0) return;
      const view = doc.defaultView;
      if (!view) return;

      event.preventDefault();
      event.stopPropagation();
      sidePaneResizeCleanup?.();

      const startedCollapsed = isSidePaneCollapsed();
      const startX = event.clientX;
      const startWidth = startedCollapsed ? sidePaneRenderedWidth : pane.getBoundingClientRect().width;
      let openedFromDrag = !startedCollapsed;
      const previousCursor = doc.documentElement.style.cursor;
      const previousUserSelect = doc.documentElement.style.userSelect;
      splitter.setAttribute('data-dragging', 'true');
      doc.documentElement.style.cursor = 'col-resize';
      doc.documentElement.style.userSelect = 'none';

      const handleMouseMove = (moveEvent: MouseEvent) => {
        moveEvent.preventDefault();
        moveEvent.stopPropagation();
        if (!openedFromDrag) {
          if (startX - moveEvent.clientX < 4) return;
          openedFromDrag = true;
          sidePaneCollapsed = false;
          setPref('sidepane.collapsed', false);
          pane.removeAttribute('collapsed');
          splitter.setAttribute('state', '');
          splitter.removeAttribute('substate');
          syncToggleButtonState();
        }
        const requestedWidth = Math.round(startWidth + startX - moveEvent.clientX);
        sidePaneRenderedWidth = constrainSidePaneWidth(hbox, pane, requestedWidth);
        sidePaneUserWidth = sidePaneRenderedWidth;
      };

      const finishResize = () => {
        view.removeEventListener('mousemove', handleMouseMove, true);
        view.removeEventListener('mouseup', finishResize, true);
        view.removeEventListener('blur', finishResize);
        splitter.removeAttribute('data-dragging');
        doc.documentElement.style.cursor = previousCursor;
        doc.documentElement.style.userSelect = previousUserSelect;
        sidePaneResizeCleanup = undefined;
        saveSidePaneState();
        view.dispatchEvent(new (view as any).Event('resize'));
      };

      sidePaneResizeCleanup = finishResize;
      view.addEventListener('mousemove', handleMouseMove, true);
      view.addEventListener('mouseup', finishResize, true);
      view.addEventListener('blur', finishResize);
    },
    true
  );

  workspace.refresh();
  selectSidePaneTab(addon.chatManager.currentTabID);
  syncToggleButtonState();
}

/**
 * Remove the injected side pane (plugin shutdown / window unload).
 */
export function unregisterMainWindowSidePane(win?: Window, options: { removeToolbar?: boolean } = {}): void {
  const els = getElements();
  if (options.removeToolbar !== false) unregisterChatToolbarButton(win);
  if (!els) return;
  cancelReaderReadyCheck();
  sidePaneResizeCleanup?.();
  sidePaneBoundsCleanup?.();
  try {
    saveSidePaneState();
  } catch (e) {
    // Window may already be gone — nothing to persist.
  }
  els.workspace.dispose();
  els.splitter.remove();
  els.pane.remove();
  addon.data.sidePaneElements = undefined;
  sidePaneCollapsed = false;
  sidePaneUserWidth = DEFAULT_WIDTH;
  sidePaneRenderedWidth = DEFAULT_WIDTH;
}

/**
 * Switch the deck to the page belonging to `tabID`, creating it on first use.
 * Called from the tab observer on every tab select.
 */
export function selectSidePaneTab(tabID?: string, isReader?: boolean): void {
  if (!tabID) return;
  try {
    cancelReaderReadyCheck();
    const readerTab = isReader ?? isReaderZoteroTab(tabID);
    updateSelectedZoteroTab(tabID, readerTab);
    if (!getElements()) return;
    if (!readerTab && tabID !== 'zotero-pane') waitForSelectedReader(tabID);
  } catch (e) {
    ztoolkit.log('[zaibar] sidePane selectSidePaneTab error:', e);
  }
}

/**
 * Drop a tab's deck page (tab closed). The chat session itself is kept —
 * only the DOM is discarded.
 */
export function removeSidePaneTab(tabID?: string): void {
  if (!tabID) return;
  if (pendingReaderTabId === tabID) cancelReaderReadyCheck();
  if (getElements()) {
    for (const id of [`article:${tabID}`, `translation:${tabID}`]) {
      const page = addon.data.sidePaneBodyMap?.get(id);
      if (page) releaseChatView(page);
    }
  }
  removeWorkspaceSource(tabID);
}

function cancelReaderReadyCheck(): void {
  if (readerReadyTimer !== undefined) {
    const view = getElements()?.pane.ownerDocument?.defaultView ?? Zotero.getMainWindow();
    view?.clearTimeout(readerReadyTimer);
  }
  readerReadyTimer = undefined;
  pendingReaderTabId = undefined;
}

/** Refresh the workspace as soon as a newly opened reader is registered. */
function waitForSelectedReader(tabID: string): void {
  const els = getElements();
  const view = els?.pane.ownerDocument?.defaultView;
  if (!els || !view) return;
  pendingReaderTabId = tabID;
  let attempts = 0;
  const check = () => {
    readerReadyTimer = undefined;
    if (pendingReaderTabId !== tabID || addon.chatManager.currentTabID !== tabID) return;
    if (Zotero.Reader.getByTabID(tabID) || Zotero.Reader._readers?.some((reader) => reader.tabID === tabID)) {
      pendingReaderTabId = undefined;
      updateSelectedZoteroTab(tabID, true);
      return;
    }
    attempts += 1;
    if (attempts >= 300) {
      pendingReaderTabId = undefined;
      return;
    }
    readerReadyTimer = view.setTimeout(check, 200);
  };
  readerReadyTimer = view.setTimeout(check, 100);
}

export function setSidePaneCollapsed(collapsed: boolean): void {
  const els = getElements();
  if (!els) return;
  const { pane, splitter } = els;
  const view = pane.ownerDocument?.defaultView;
  const currentlyCollapsed = isSidePaneCollapsed();
  if (currentlyCollapsed === collapsed) return;

  sidePaneCollapsed = collapsed;
  setPref('sidepane.collapsed', collapsed);

  if (collapsed) {
    pane.setAttribute('collapsed', 'true');
    splitter.setAttribute('state', 'collapsed');
    splitter.setAttribute('substate', 'after');
  } else {
    pane.removeAttribute('collapsed');
    splitter.setAttribute('state', '');
    splitter.removeAttribute('substate');
  }
  lockSidePaneWidth(pane, sidePaneRenderedWidth);
  if (view) view.dispatchEvent(new (view as any).Event('resize'));
  saveSidePaneState();
  syncToggleButtonState();
}

/**
 * Reflect the pane's collapse state on the tabs-toolbar toggle button
 * (`selected` = expanded → pressed background via Zotero's toolbarbutton CSS).
 */
function syncToggleButtonState(): void {
  const els = getElements();
  if (!els) return;
  const btn = els.pane.ownerDocument?.getElementById(TOOLBAR_BTN_ID);
  if (!btn) return;
  if (isSidePaneCollapsed()) {
    btn.removeAttribute('selected');
  } else {
    btn.setAttribute('selected', 'true');
  }
}

/**
 * Reveal the pane and show the given tab's page. Called when a chat request
 * is dispatched in sidebar mode (mirrors `focusChatWindow` in window mode).
 */
export function openSidePane(): void {
  if (!getElements()) return;
  setSidePaneCollapsed(false);
  getElements()?.workspace.refresh();
}

function applySidePaneUserWidth(): void {
  const els = getElements();
  if (!els || els.pane.getAttribute('collapsed') === 'true') return;
  // Reapply the last rendered width exactly. Reader initialization changes
  // Zotero's neighboring panes several times; recalculating bounds here would
  // make the AI-Bar visibly pulse even though the window itself didn't resize.
  lockSidePaneWidth(els.pane, sidePaneRenderedWidth);
}

function saveSidePaneState(captureUserWidth = false): void {
  const els = getElements();
  if (!els) return;
  const collapsed = isSidePaneCollapsed();
  sidePaneCollapsed = collapsed;
  setPref('sidepane.collapsed', collapsed);
  if (!collapsed) {
    if (captureUserWidth) {
      const measuredWidth = Math.round(els.pane.getBoundingClientRect().width);
      if (measuredWidth >= MIN_WIDTH) {
        sidePaneUserWidth = measuredWidth;
        sidePaneRenderedWidth = measuredWidth;
      }
    }
    applySidePaneUserWidth();
    setPref('sidepane.width', sidePaneUserWidth);
  }
}
