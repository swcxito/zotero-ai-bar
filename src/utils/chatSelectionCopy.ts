/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatSelectionCopy.ts
 *
 * This file is part of Zotero AI Bar.
 */

import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { getString } from './locale';
import { ensureSkinStyles, registerChatSkinRoot } from './chatSkin';
import { getChatUI } from '../runtime/chatRuntime';
import type { ChatUI } from '../ui/chat/contract';
export { popoverPosition as calculateSelectionPopoverPosition } from '../ui/shared/popoverPosition';

const STATE_PROPERTY = '__zaibarChatSelectionCopyState';

type ChatSelectionCopyState = {
  containers: Set<HTMLElement>;
  activeContainer?: HTMLElement;
  popover?: ReturnType<ChatUI['selection']>;
  shortcutHandled: boolean;
  keyHandler: (event: KeyboardEvent) => void;
  copyHandler: (event: ClipboardEvent) => void;
  commandHandler: (event: Event) => void;
  pointerHandler: (event: MouseEvent) => void;
  selectionHandler: () => void;
  viewportHandler: () => void;
  blurHandler: () => void;
};

type DocumentWithCopyState = Document & {
  [STATE_PROPERTY]?: ChatSelectionCopyState;
};

function elementForNode(node: Node | null): Element | null {
  if (!node) return null;
  return node.nodeType === 1 ? (node as Element) : node.parentElement;
}

function messageContainerForNode(node: Node | null): Element | null {
  return elementForNode(node)?.closest?.('.message-container') ?? null;
}

function mathRootForNode(node: Node | null): Element | null {
  const element = elementForNode(node);
  if (!element) return null;
  const katex = element.closest?.('.katex');
  if (katex?.parentElement?.classList.contains('katex-display')) return katex.parentElement;
  return katex ?? element.closest?.('.katex-display') ?? null;
}

function tableRootForNode(node: Node | null): Element | null {
  return elementForNode(node)?.closest?.('table') ?? null;
}

function isEditableTarget(target: EventTarget | null): boolean {
  const element = target && 'nodeType' in target ? elementForNode(target as Node) : null;
  if (!element) return false;
  const tagName = element.tagName?.toLowerCase();
  return tagName === 'input' || tagName === 'textarea' || (element as HTMLElement).isContentEditable;
}

function selectionsForContainer(doc: Document, container: HTMLElement): Selection[] {
  const selections: Selection[] = [];
  const root = container.getRootNode() as Document | ShadowRoot;
  const rootSelection = typeof (root as any).getSelection === 'function' ? ((root as any).getSelection() as Selection | null) : null;
  const documentSelection = doc.getSelection();
  if (rootSelection) selections.push(rootSelection);
  if (documentSelection && documentSelection !== rootSelection) selections.push(documentSelection);
  return selections;
}

function renderedLatex(element: Element) {
  return (
    element.querySelector('annotation[encoding="application/x-tex"]')?.textContent?.trim() ||
    element.querySelector('annotation')?.textContent?.trim() ||
    element.querySelector('.katex-mathml')?.textContent?.trim()
  );
}

function replaceRenderedMath(root: ParentNode, doc: Document): void {
  const replaceMath = (element: Element, display: boolean) => {
    const latex = renderedLatex(element);
    if (!latex) return;
    const placeholder = doc.createElement('span');
    placeholder.setAttribute('data-zaibar-math', display ? 'display' : 'inline');
    placeholder.textContent = latex;
    element.replaceWith(placeholder);
  };
  root.querySelectorAll('.katex-display').forEach((element) => replaceMath(element, true));
  root.querySelectorAll('.katex').forEach((element) => replaceMath(element, false));
}

export function selectionToHtml(selection: Selection, doc: Document): string {
  const wrapper = doc.createElement('div');
  for (let index = 0; index < selection.rangeCount; index++) {
    const range = selection.getRangeAt(index).cloneRange();
    const startTable = tableRootForNode(range.startContainer);
    const endTable = tableRootForNode(range.endContainer);

    // Selecting text inside a table produces a fragment such as <tbody><tr>
    // instead of the table element itself. Expand the affected boundaries so
    // the Markdown converter can preserve the table structure.
    if (startTable) range.setStartBefore(startTable);
    if (endTable) range.setEndAfter(endTable);

    const startMath = mathRootForNode(range.startContainer);
    const endMath = mathRootForNode(range.endContainer);

    // A Range that begins or ends inside KaTeX clones only the selected visual
    // glyph nodes and drops the MathML annotation that contains the original
    // LaTeX. Expand just those boundaries to the formula root so copying any
    // part of a rendered formula consistently restores the whole expression.
    if (startMath) range.setStartBefore(startMath);
    if (endMath) range.setEndAfter(endMath);
    wrapper.appendChild(range.cloneContents());
  }
  wrapper
    .querySelectorAll('.chat-tool-activity:not([data-open]), .tool-call-box, .chat-source-label, .chat-actions, script, style')
    .forEach((element) => element.remove());
  replaceRenderedMath(wrapper, doc);
  return wrapper.innerHTML.replace(/\s+xmlns="http:\/\/www\.w3\.org\/1999\/xhtml"/g, '');
}

type SelectedChatContent = {
  text: string;
  html: string;
  rect: DOMRect;
  container: HTMLElement;
};

function selectionRect(selection: Selection): DOMRect | undefined {
  if (!selection.rangeCount) return undefined;
  const range = selection.getRangeAt(selection.rangeCount - 1);
  const rects = range.getClientRects();
  return rects?.length ? rects[rects.length - 1] : range.getBoundingClientRect();
}

function contentFromSelection(selection: Selection, doc: Document, container: HTMLElement): SelectedChatContent | undefined {
  if (selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const html = selectionToHtml(selection, doc);
  const text = html.includes('data-zaibar-math') ? htmlToPlainText(html) : selection.toString();
  const rect = selectionRect(selection);
  if (!text || !rect) return undefined;
  return { text, html, rect, container };
}

function selectedChatContent(doc: Document, state: ChatSelectionCopyState): SelectedChatContent | undefined {
  for (const container of state.containers) {
    if (!container.isConnected) continue;
    for (const selection of selectionsForContainer(doc, container)) {
      const anchorContainer = messageContainerForNode(selection.anchorNode);
      const focusContainer = messageContainerForNode(selection.focusNode);
      if (anchorContainer === container && focusContainer === container) {
        const content = contentFromSelection(selection, doc, container);
        if (content) return content;
      }
    }
  }

  // Firefox can re-scope Shadow DOM selection endpoints to the host when the
  // selection is queried from a chrome/XUL document. The active container is
  // set on mousedown, so its root selection is safe to use as a fallback.
  const activeContainer = state.activeContainer;
  if (activeContainer?.isConnected) {
    for (const selection of selectionsForContainer(doc, activeContainer)) {
      const content = contentFromSelection(selection, doc, activeContainer);
      if (content) return content;
    }
  }
  return undefined;
}

// A chat selection survives when the user moves on to select text elsewhere,
// such as in the PDF reader. Copy it only while keyboard focus is in the chat.
function focusIsInChat(doc: Document, state: ChatSelectionCopyState): boolean {
  let focused = doc.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  if (!focused) return false;
  for (const container of state.containers) {
    if (container.isConnected && container.contains(focused)) return true;
  }
  return false;
}

function selectedChatText(doc: Document, state: ChatSelectionCopyState): string | undefined {
  return selectedChatContent(doc, state)?.text;
}

function copyableChatText(doc: Document, state: ChatSelectionCopyState): string | undefined {
  return focusIsInChat(doc, state) ? selectedChatText(doc, state) : undefined;
}

function writePlainText(text: string): void {
  new ztoolkit.Clipboard().addText(text, 'text/plain').copy();
}

function consumeCopyEvent(event: Event, text: string): void {
  writePlainText(text);
  event.preventDefault();
  event.stopPropagation();
}

function hideSelectionPopover(state: ChatSelectionCopyState, animated = false): void {
  if (animated) state.popover?.dismiss();
  else {
    state.popover?.destroy();
    state.popover = undefined;
  }
}

function markdownConverter() {
  const converter = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*',
    strongDelimiter: '**',
  });
  converter.use(gfm);
  converter.addRule('chatStrike', { filter: ['del', 's', 'strike'], replacement: (content) => `~~${content}~~` });
  converter.addRule('chatMath', {
    filter: (node) => node.hasAttribute('data-zaibar-math'),
    replacement: (_content, node) => {
      const element = node as HTMLElement;
      const text = element.textContent?.trim() ?? '';
      return element.getAttribute('data-zaibar-math') === 'display' ? `\n\n$$\n${text}\n$$\n\n` : `$${text}$`;
    },
  });
  converter.addRule('ignoredChatControls', { filter: (node) => node.hasAttribute('data-zaibar-copy-ignore'), replacement: () => '' });
  return converter;
}

function plainTextForNode(node: Node): string {
  if (node.nodeType === 3) return node.nodeValue ?? '';
  if (node.nodeType !== 1) return '';
  const element = node as HTMLElement;
  if (element.hasAttribute('data-zaibar-copy-ignore')) return '';
  const tag = element.tagName.toLowerCase();
  const mathKind = element.getAttribute('data-zaibar-math');
  const display = mathKind === 'display' || element.classList.contains('katex-display');
  if (mathKind || display || element.classList.contains('katex')) {
    const latex = mathKind ? element.textContent?.trim() : renderedLatex(element);
    if (latex) return display ? `$$\n${latex}\n$$` : `$${latex}$`;
  }
  if (tag === 'br') return '\n';
  const content = Array.from(element.childNodes).map(plainTextForNode).join('');
  if (['p', 'div', 'section', 'article', 'blockquote', 'pre', 'tr'].includes(tag)) return `${content.trim()}\n`;
  if (tag === 'li') return `- ${content.trim()}\n`;
  return content;
}

export function htmlToPlainText(html: string): string {
  if (!html) return '';
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  return renderedElementToPlainText(parsed.body);
}

/** Read the existing DOM once, skipping KaTeX's visual glyphs and non-copyable controls. */
export function renderedElementToPlainText(element: Element): string {
  return Array.from(element.childNodes)
    .map(plainTextForNode)
    .join('')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function htmlToMarkdown(html: string): string {
  if (!html) return '';
  const parsed = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  replaceRenderedMath(parsed.body, parsed);
  let fence = '';
  return markdownConverter()
    .turndown(parsed.body)
    .split('\n')
    .map((line) => {
      const marker = line.match(/^\s*(`{3,}|~{3,})/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = '';
        return line;
      }
      return fence ? line : line.replace(/^(\s*(?:[-*+]|\d+\.)) {2,}/, '$1 ');
    })
    .join('\n')
    .trim();
}

function copyMarkdown(content: SelectedChatContent): void {
  writePlainText(htmlToMarkdown(content.html) || content.text);
}

function showSelectionPopover(doc: Document, state: ChatSelectionCopyState): void {
  if ((doc as DocumentWithCopyState)[STATE_PROPERTY] !== state) return;
  const content = selectedChatContent(doc, state);
  hideSelectionPopover(state);
  if (!content) return;

  ensureSkinStyles(doc);
  const view = getChatUI(doc).selection(doc.body ?? doc.documentElement, {
    anchor: content.rect,
    t: getString,
    skin: registerChatSkinRoot,
    copy(markdown) {
      if (markdown) copyMarkdown(content);
      else writePlainText(content.text);
    },
    close() {
      if (state.popover === view) hideSelectionPopover(state);
    },
  });
  state.popover = view;
}

/**
 * Pure shortcut helper retained for focused unit coverage. Runtime handling
 * additionally listens for Zotero's XUL cmd_copy command.
 */
export function handleChatSelectionCopyShortcut(event: KeyboardEvent, selection: Selection | null, writeText: (text: string) => void): boolean {
  if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c') return false;
  const eventTarget = event.composedPath?.()[0] ?? event.target;
  if (isEditableTarget(eventTarget) || !selection || selection.isCollapsed || selection.rangeCount === 0) return false;

  const anchorContainer = messageContainerForNode(selection.anchorNode);
  const focusContainer = messageContainerForNode(selection.focusNode);
  if (!anchorContainer || anchorContainer !== focusContainer) return false;

  const text = selection.toString();
  if (!text) return false;
  writeText(text);
  event.preventDefault();
  event.stopPropagation();
  return true;
}

export function installChatSelectionCopyHandler(doc: Document): void {
  const ownedDocument = doc as DocumentWithCopyState;
  if (ownedDocument[STATE_PROPERTY]) return;

  const state = {} as ChatSelectionCopyState;
  state.containers = new Set();
  state.shortcutHandled = false;
  state.keyHandler = (event) => {
    if (event.defaultPrevented || event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c') return;
    if (event.type === 'keydown' && !event.repeat) state.shortcutHandled = false;
    if (event.type === 'keyup' && state.shortcutHandled) {
      state.shortcutHandled = false;
      return;
    }
    if (state.shortcutHandled) return;
    const eventTarget = event.composedPath?.()[0] ?? event.target;
    if (isEditableTarget(eventTarget)) return;
    const text = copyableChatText(doc, state);
    if (text) {
      consumeCopyEvent(event, text);
      state.shortcutHandled = event.type !== 'keyup';
    }
  };
  state.copyHandler = (event) => {
    const eventTarget = event.composedPath?.()[0] ?? event.target;
    if (isEditableTarget(eventTarget)) return;
    const text = copyableChatText(doc, state);
    if (!text) return;
    if (event.clipboardData) {
      event.clipboardData.setData('text/plain', text);
      event.preventDefault();
      event.stopPropagation();
    } else {
      consumeCopyEvent(event, text);
    }
  };
  state.commandHandler = (event) => {
    const text = copyableChatText(doc, state);
    if (!text) return;
    consumeCopyEvent(event, text);
    event.stopImmediatePropagation();
  };
  state.pointerHandler = (event) => {
    const target = (event.composedPath?.()[0] ?? event.target) as Node | null;
    if (target && state.popover?.contains(target)) return;
    hideSelectionPopover(state, true);
  };
  state.selectionHandler = () => {
    if (!selectedChatText(doc, state)) hideSelectionPopover(state, true);
  };
  state.viewportHandler = () => hideSelectionPopover(state, true);
  state.blurHandler = () => hideSelectionPopover(state, true);

  ownedDocument[STATE_PROPERTY] = state;
  const eventRoot = doc.defaultView ?? doc;
  eventRoot.addEventListener('keydown', state.keyHandler as EventListener, true);
  eventRoot.addEventListener('keypress', state.keyHandler as EventListener, true);
  eventRoot.addEventListener('keyup', state.keyHandler as EventListener, true);
  doc.addEventListener('copy', state.copyHandler, true);
  doc.addEventListener('mousedown', state.pointerHandler, true);
  doc.addEventListener('selectionchange', state.selectionHandler);
  eventRoot.addEventListener('resize', state.viewportHandler as EventListener);
  eventRoot.addEventListener('blur', state.blurHandler as EventListener, true);
  doc.getElementById('cmd_copy')?.addEventListener('command', state.commandHandler, true);
}

export function registerChatSelectionCopyContainer(container: HTMLElement) {
  const doc = container.ownerDocument;
  installChatSelectionCopyHandler(doc);
  const state = (doc as DocumentWithCopyState)[STATE_PROPERTY]!;
  state.containers.add(container);
  const events = new doc.defaultView!.AbortController();
  const { signal } = events;
  // Keyboard copy relies on a focusable container even for non-Svelte hosts.
  container.tabIndex = -1;
  container.addEventListener(
    'mousedown',
    (event) => {
      if (event.button !== 0) return;
      state.activeContainer = container;
      container.focus({ preventScroll: true });
    },
    { signal }
  );
  container.addEventListener(
    'mouseup',
    () => {
      doc.defaultView?.setTimeout(() => {
        if (state.containers.has(container)) showSelectionPopover(doc, state);
      }, 0);
    },
    { signal }
  );
  container.addEventListener(
    'keyup',
    (event) => {
      if (event.shiftKey) showSelectionPopover(doc, state);
    },
    { signal }
  );
  container.addEventListener('scroll', () => hideSelectionPopover(state, true), { passive: true, signal });
  return () => {
    events.abort();
    state.containers.delete(container);
    if (state.activeContainer === container) {
      state.activeContainer = undefined;
      hideSelectionPopover(state);
    }
  };
}

export function uninstallChatSelectionCopyHandler(doc: Document): void {
  const ownedDocument = doc as DocumentWithCopyState;
  const state = ownedDocument[STATE_PROPERTY];
  if (!state) return;
  const eventRoot = doc.defaultView ?? doc;
  eventRoot.removeEventListener('keydown', state.keyHandler as EventListener, true);
  eventRoot.removeEventListener('keypress', state.keyHandler as EventListener, true);
  eventRoot.removeEventListener('keyup', state.keyHandler as EventListener, true);
  doc.removeEventListener('copy', state.copyHandler, true);
  doc.removeEventListener('mousedown', state.pointerHandler, true);
  doc.removeEventListener('selectionchange', state.selectionHandler);
  eventRoot.removeEventListener('resize', state.viewportHandler as EventListener);
  eventRoot.removeEventListener('blur', state.blurHandler as EventListener, true);
  doc.getElementById('cmd_copy')?.removeEventListener('command', state.commandHandler, true);
  hideSelectionPopover(state);
  delete ownedDocument[STATE_PROPERTY];
}
