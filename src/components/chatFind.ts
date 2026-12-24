import { getString } from '../utils/locale';
import { registerChatSkinRoot } from '../utils/chatSkin';
import { Icons } from './common';
import { IconView } from './iconView';

const MATCHES = 'zaibar-find';
const CURRENT_MATCH = 'zaibar-find-current';
const RESCAN_DELAY_MS = 200;
// Keeps a match from running from one paragraph into the next.
const BLOCK_BREAK = '\uFFFC';

interface OpenFind {
  container: HTMLElement;
  focus(): void;
  close(restoreFocus?: boolean): void;
}

const openFinds = new WeakMap<Document, OpenFind>();

/** Find visible conversation text. Spaces in the query match any whitespace, including line breaks. */
export function findChatText(container: HTMLElement, query: string): Range[] {
  const words = query.trim().split(/\s+/).filter(Boolean);
  const view = container.ownerDocument.defaultView;
  if (!words.length || !view) return [];

  const segments: Array<{ node: Text; start: number }> = [];
  let text = '';
  const collect = (parent: Element) => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 3) {
        segments.push({ node: node as Text, start: text.length });
        text += (node as Text).data;
        continue;
      }
      if (node.nodeType !== 1) continue;
      const element = node as HTMLElement;
      if (element.localName === 'br') {
        text += '\n';
        continue;
      }
      if (element.matches('[data-zaibar-copy-ignore], [inert], .katex-mathml')) continue;
      const style = view.getComputedStyle(element)!;
      if (style.display === 'none' || style.visibility === 'hidden' || style.userSelect === 'none') continue;
      const inline = style.display.startsWith('inline') || style.display === 'contents';
      if (!inline) text += BLOCK_BREAK;
      collect(element);
      if (!inline) text += BLOCK_BREAK;
    }
  };
  collect(container);

  const pattern = new RegExp(words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'), 'gi');
  const ranges: Range[] = [];
  let index = 0;
  // Matches start and end on a query character, so both ends are always inside a text node.
  const segmentAt = (offset: number) => {
    while (index + 1 < segments.length && segments[index + 1].start <= offset) index++;
    return segments[index];
  };
  for (const match of text.matchAll(pattern)) {
    const range = container.ownerDocument.createRange();
    const first = segmentAt(match.index);
    range.setStart(first.node, match.index - first.start);
    const end = match.index + match[0].length;
    const last = segmentAt(end - 1);
    range.setEnd(last.node, end - last.start);
    ranges.push(range);
  }
  return ranges;
}

function revealRange(range: Range, container: HTMLElement): void {
  const quote = range.startContainer.parentElement?.closest('.chat-reference-text');
  if (quote && range.getBoundingClientRect().bottom > quote.getBoundingClientRect().bottom) {
    (quote.parentElement?.querySelector('.chat-reference-toggle[aria-expanded="false"]') as HTMLElement | null)?.click();
  }
  // Scroll only inside the chat. scrollIntoView() would also move Zotero's own panes.
  for (let element = range.startContainer.parentElement; element; element = element.parentElement) {
    const rect = range.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    if (element === container || element.scrollHeight > element.clientHeight + 1) {
      if (rect.top < box.top || rect.bottom > box.bottom) element.scrollTop += (rect.top + rect.bottom - box.top - box.bottom) / 2;
    }
    if (rect.left < box.left || rect.right > box.right) element.scrollLeft += (rect.left + rect.right - box.left - box.right) / 2;
    if (element === container) return;
  }
}

export function openChatFind(container: HTMLElement): void {
  const doc = container.ownerDocument;
  const view = doc.defaultView as any;
  const shell = container.parentElement;
  const previous = openFinds.get(doc);
  if (previous?.container === container) {
    previous.focus();
    return;
  }
  if (!view || !shell) return;
  previous?.close(false);

  const root = container.getRootNode() as Document | ShadowRoot;
  const previousFocus = doc.activeElement?.shadowRoot?.activeElement ?? doc.activeElement;
  // Zotero 7 has no CSS highlights. There the current match is shown as a text selection.
  const highlights = view.CSS?.highlights;

  const bar = doc.createElement('div');
  bar.className = 'chat-find-bar';
  bar.setAttribute('role', 'search');
  registerChatSkinRoot(bar);
  const icon = doc.createElement('span');
  icon.className = 'chat-find-icon';
  ztoolkit.UI.appendElement(IconView({ iconMarkup: Icons.Search, sizeRem: 0.875 }), icon);
  const input = ztoolkit.UI.createElement(doc, 'input', {
    namespace: 'html',
    id: 'zaibar-find-input',
    attributes: { type: 'text', placeholder: getString('chat-find-placeholder'), 'aria-label': getString('chat-find-placeholder') },
  });
  const count = doc.createElement('span');
  count.className = 'chat-find-count';
  count.setAttribute('role', 'status');
  const createButton = (name: 'previous' | 'next' | 'close', iconMarkup: string, action: () => void) => {
    const label = getString(`chat-find-${name}`);
    const button = ztoolkit.UI.createElement(doc, 'button', {
      namespace: 'html',
      classList: ['chat-find-button', `chat-find-${name}`],
      attributes: { type: 'button', title: label, 'aria-label': label },
    });
    ztoolkit.UI.appendElement(IconView({ iconMarkup }), button);
    button.addEventListener('click', action);
    return button;
  };

  const previousButton = createButton('previous', Icons.Chevron, () => move(-1));
  const nextButton = createButton('next', Icons.Chevron, () => move(1));
  const closeButton = createButton('close', Icons.CloseCircle, () => close());
  previousButton.disabled = nextButton.disabled = true;

  let ranges: Range[] = [];
  let current = -1;
  let rescanTimer: number | undefined;

  const paint = () => {
    count.textContent = !input.value.trim() ? '' : ranges.length ? `${current + 1}/${ranges.length}` : getString('chat-find-empty');
    previousButton.disabled = nextButton.disabled = !ranges.length;
    if (!highlights) return;
    highlights.set(MATCHES, new view.Highlight(...ranges));
    const currentMatch = new view.Highlight(...ranges.slice(current, current + 1));
    currentMatch.priority = 1;
    highlights.set(CURRENT_MATCH, currentMatch);
  };
  const select = (index: number) => {
    current = index;
    paint();
    const range = ranges[index];
    if (!range) return;
    revealRange(range, container);
    if (!highlights) {
      const selection = doc.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    }
  };
  const move = (step: number) => {
    if (ranges.length) select((current + step + ranges.length) % ranges.length);
  };
  const search = () => {
    ranges = findChatText(container, input.value);
    // Start from what is on screen, or from the latest match when everything is above it.
    const top = container.getBoundingClientRect().top;
    const visible = ranges.findIndex((range) => range.getBoundingClientRect().bottom > top);
    select(visible < 0 ? ranges.length - 1 : visible);
  };
  // Replies keep arriving while the bar is open. Refresh the matches without moving the view.
  const rescan = () => {
    rescanTimer = undefined;
    ranges = findChatText(container, input.value);
    current = ranges.length ? Math.min(Math.max(current, 0), ranges.length - 1) : -1;
    paint();
  };
  const observer = new view.MutationObserver(() => {
    if (input.value.trim()) rescanTimer ??= view.setTimeout(rescan, RESCAN_DELAY_MS);
  });

  const close = (restoreFocus = true) => {
    observer.disconnect();
    view.clearTimeout(rescanTimer);
    highlights?.delete(MATCHES);
    highlights?.delete(CURRENT_MATCH);
    bar.remove();
    openFinds.delete(doc);
    if (restoreFocus) ((previousFocus?.isConnected ? previousFocus : container) as HTMLElement).focus({ preventScroll: true });
  };

  input.addEventListener('input', search);
  bar.addEventListener('keydown', (event) => {
    // Enter and Escape belong to the input method while it is composing.
    if (event.isComposing) return;
    if (event.key === 'Escape') close();
    else if (event.key === 'Enter' && event.target === input) move(event.shiftKey ? -1 : 1);
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  bar.append(icon, input, count, previousButton, nextButton, closeButton);
  shell.before(bar);
  observer.observe(container, { childList: true, characterData: true, subtree: true });

  const focus = () => {
    input.focus();
    input.select();
  };
  openFinds.set(doc, { container, focus, close });
  // Search for the selected text right away, as browsers and Zotero's PDF reader do.
  const selection = ((root as any).getSelection?.() ?? doc.getSelection()) as Selection | null;
  const selected = selection && container.contains(selection.anchorNode) ? selection.toString().trim() : '';
  if (selected && !selected.includes('\n')) {
    input.value = selected;
    search();
  }
  focus();
}

export function closeChatFind(doc: Document): void {
  openFinds.get(doc)?.close(false);
}

/** Open the find bar with Ctrl/Cmd+F while focus is inside `scope`. Elsewhere Zotero keeps the shortcut. */
export function installChatFindShortcut(scope: Element, getContainer: () => HTMLElement | null): () => void {
  const doc = scope.ownerDocument;
  const eventRoot = doc.defaultView ?? doc;
  const open = (event: Event) => {
    const container = getContainer();
    if (!container?.getClientRects().length) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openChatFind(container);
  };
  const onKeyDown = (event: Event) => {
    const { key, ctrlKey, metaKey, altKey, shiftKey } = event as KeyboardEvent;
    if (event.defaultPrevented || altKey || shiftKey || !(ctrlKey || metaKey) || key.toLowerCase() !== 'f') return;
    if (event.composedPath().includes(scope)) open(event);
  };
  // On macOS the Edit menu can run Zotero's find command without a key event reaching the page.
  const onCommand = (event: Event) => {
    if (scope.contains(doc.activeElement)) open(event);
  };
  const command = doc.getElementById('cmd_find');
  eventRoot.addEventListener('keydown', onKeyDown, true);
  command?.addEventListener('command', onCommand, true);
  return () => {
    eventRoot.removeEventListener('keydown', onKeyDown, true);
    command?.removeEventListener('command', onCommand, true);
    closeChatFind(doc);
  };
}
