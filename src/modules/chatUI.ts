/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatUI.ts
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

import type { ModelMessage } from 'ai';
import { sessionElement } from '../utils/chatSessionDOM';
import { metadataItem, creatorNames } from '../utils/attachments';
import { ChatBox } from '../components/chatBox';
import { ToolCallBox, updateToolCallBox } from '../components/toolCallBox';
import { createToolActivity } from '../components/toolActivity';
import { renderMarkdown, type MarkdownRenderContext } from '../utils/markdown';
import { createStreamRenderer } from '../utils/streamRenderer';
import { updateMarkdownContent } from '../utils/markdownContent';
import { setSendBtnEnabled, setSendButtonMode } from '../components/buttons/sendButton';
import type { Session, TokenUsage } from './chatManager';
import { isContextOverflowError } from './contextCompaction';
import { IconView } from '../components/iconView';
import { Icons } from '../components/common';
import { getString } from '../utils/locale';
import { createImageViewer } from '../components/imagePreview';
import { getReaderByTabId } from './tabObserver';
import { buildErrorMessage } from './llm';
import { getActiveModelContextLimit, saveV2Config } from '../utils/providers';
import { contextTokenInfo, formatTokenCount, normalizeUsage, persistedTokenCounts } from '../utils/tokenUsage';
import { openCitation } from './citationAction';
import { getItemFullTextByPage } from '../utils/zoteroItemAccess';
import { normalizePartOfSpeech, type TranslationResult } from '../utils/translation';
import { createUserMessageBubble } from '../components/userBubble';
import { captureAssistantPreviewSnapshot, setChatTranslationPreview } from '../components/chatTurnNavigator';
import type { AskUserPayload } from '../utils/agentSchemas';
import { readToolAnswer, stripToolAnswerMarker } from '../utils/toolAnswer';

Zotero.debug('[zaibar-chatUI] module loaded');

let transcriptRenderSequence = 0;

/** Rebuild a completed, text-only transcript loaded from local history. */
export async function renderPersistedTranscript(session: Session, container: HTMLElement, force = false): Promise<void> {
  const conversationId = session.conversationId || '';
  if (!force && container.dataset.conversationId === conversationId) return;
  container.dataset.conversationId = conversationId;
  container.innerHTML = '';
  // Workspace notifications and history activation can render the same conversation
  // concurrently, even within one millisecond. Each invocation needs a unique owner.
  const renderToken = String(++transcriptRenderSequence);
  container.dataset.renderToken = renderToken;
  const isCurrentRender = () =>
    container.dataset.renderToken === renderToken &&
    container.dataset.conversationId === conversationId &&
    (session.conversationId || '') === conversationId &&
    container.isConnected;
  // Saving a live response must not extend this in-progress history replay.
  const turns = session.persistedTurns.map((turn) => ({ ...turn }));
  const itemId = session.itemId;

  for (const turn of turns) {
    if (!isCurrentRender()) return;
    const fragment = container.ownerDocument.createDocumentFragment();
    if (turn.userText) {
      fragment.appendChild(
        createUserMessageBubble(container.ownerDocument, turn.userText, [], () => undefined, turn.referenceText, turn.referenceLocation)
      );
    }
    const pop = ChatBox({ doc: container.ownerDocument, isUser: false }) as HTMLElement;
    setChatTranslationPreview(pop, !turn.userText ? turn.referenceText : undefined);
    const chatMessage = pop.querySelector('.chat-message') as HTMLElement | null;
    if (chatMessage) {
      if (turn.sourceLabel) {
        const sourceEl = container.ownerDocument.createElement('div');
        sourceEl.classList.add('chat-source-label', 'text-xs', 'tracking-wider', 'font-semibold', 'text-slate-400', 'dark:text-neutral-500', 'mb-1');
        sourceEl.textContent = `Source: ${turn.sourceLabel}`;
        sourceEl.style.userSelect = 'none';
        chatMessage.appendChild(sourceEl);
      }
      const content = container.ownerDocument.createElement('div');
      content.classList.add('chat-message-content');
      const html = await renderMarkdown(turn.assistantMarkdown, itemId);
      // A newer render or conversation reset may have taken over during Markdown
      // parsing/citation resolution. Never append either half of a stale turn.
      if (!isCurrentRender()) return;
      content.innerHTML = html;
      attachMarkdownHandlers(content);
      chatMessage.appendChild(content);
    }
    pop.dataset.markdown = turn.assistantMarkdown;
    captureAssistantPreviewSnapshot(pop);
    const actions = pop.querySelector('.chat-actions') as HTMLElement | null;
    actions?.classList.remove('hidden');
    if (actions && turn.usage) appendUsageBadge(actions, turn.usage);
    fragment.appendChild(pop);
    container.appendChild(fragment);
  }
  if (isCurrentRender()) container.scrollTop = container.scrollHeight;
}

/** Wire interactions for rendered Markdown. Safe to call repeatedly. */
export function attachMarkdownHandlers(root: HTMLElement): void {
  attachCodeBlockHandlers(root);
  attachMarkdownLinkHandlers(root);

  const spans = [
    ...(root.matches('.zaibar-cite:not([data-bound])') ? [root] : []),
    ...root.querySelectorAll<HTMLElement>('.zaibar-cite:not([data-bound])'),
  ];
  for (const span of spans) {
    span.setAttribute('data-bound', '1');
    const navigate = (chooseAttachment = false) => {
      const itemId = parseInt(span.getAttribute('data-item-id') || '', 10);
      if (!Number.isFinite(itemId)) return;
      const lineStr = span.getAttribute('data-line');
      const pageStr = span.getAttribute('data-page');
      if (lineStr) {
        // Line cite: resolve 1-based line -> page via the item's lineToPage
        // map, then open. Falls back to no page if resolution fails.
        const line = parseInt(lineStr, 10);
        void resolveLineToPage(itemId, line).then((page) => openCitation(itemId, page, chooseAttachment));
      } else {
        const page = pageStr ? parseInt(pageStr, 10) : undefined;
        void openCitation(itemId, page, chooseAttachment);
      }
    };
    span.addEventListener('click', () => navigate());
    span.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      navigate(true);
    });
    attachCitationTooltip(span);
  }
}

function attachMarkdownLinkHandlers(root: HTMLElement): void {
  const selector = 'a[href]:not([data-bound])';
  const links = [...(root.matches(selector) ? [root as HTMLAnchorElement] : []), ...root.querySelectorAll<HTMLAnchorElement>(selector)];
  for (const link of links) {
    // Model output is untrusted. Only absolute web URLs may leave the chat.
    if (!/^https?:\/\//i.test(link.getAttribute('href')!.trim()) || !link.hostname) {
      link.removeAttribute('href');
      continue;
    }
    const url = link.href;
    link.setAttribute('data-bound', '1');
    link.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      Zotero.launchURL(url);
    });
  }
}

function attachCodeBlockHandlers(root: HTMLElement): void {
  const slots = root.querySelectorAll<HTMLElement>('.chat-code-copy-slot:not([data-bound])');
  for (const slot of slots) {
    const doc = slot.ownerDocument;
    const copyLabel = getString('chat-copy-text');
    const copiedLabel = getString('chat-selection-copy-copied');
    const button = ztoolkit.UI.createElement(doc, 'button', {
      namespace: 'html',
      classList: ['chat-code-copy'],
      properties: { type: 'button', title: copyLabel },
      attributes: { 'aria-label': copyLabel, 'data-zaibar-copy-ignore': 'true' },
    }) as HTMLButtonElement;
    const renderIcon = (iconMarkup: string) => {
      const icon = ztoolkit.UI.createElement(doc, 'span', IconView({ iconMarkup, sizeRem: 0.9, extraClasses: ['chat-code-copy-icon'] }));
      button.replaceChildren(icon);
    };
    renderIcon(Icons.Copy);
    slot.appendChild(button);
    slot.setAttribute('data-bound', '1');
    let feedbackVersion = 0;

    button.addEventListener('click', (event) => {
      event.stopPropagation();
      const code = button.closest('.chat-code-block')?.querySelector('pre code')?.textContent?.replace(/\n$/, '') ?? '';
      new ztoolkit.Clipboard().addText(code, 'text/plain').copy();

      renderIcon(Icons.Check);
      button.title = copiedLabel;
      button.setAttribute('aria-label', copiedLabel);
      button.classList.add('is-copied');
      const currentFeedbackVersion = ++feedbackVersion;
      button.ownerDocument.defaultView?.setTimeout(() => {
        if (!button.isConnected || currentFeedbackVersion !== feedbackVersion) return;
        renderIcon(Icons.Copy);
        button.title = copyLabel;
        button.setAttribute('aria-label', copyLabel);
        button.classList.remove('is-copied');
      }, 1600);
    });
  }
}

/**
 * Resolve a 1-based document line number to its 1-based PDF page number using
 * the item's precomputed `lineToPage` map. Returns `undefined` if the line is
 * out of range or the full text is unavailable.
 */
async function resolveLineToPage(itemId: number, line: number): Promise<number | undefined> {
  try {
    const pageResult = await getItemFullTextByPage(itemId);
    if (!pageResult) return undefined;
    // lineToPage maps 0-based line index -> 1-based page number.
    return pageResult.lineToPage.get(line - 1);
  } catch {
    return undefined;
  }
}

/**
 * Lazily render a fade-in metadata tooltip on hover. The tooltip is built
 * on first mouseenter (so we don't pay the cost for every citation when
 * streaming) and removed on mouseleave. Position is fixed-viewport
 * anchored above/below the pill with horizontal flip if it would overflow.
 *
 * Styles are applied inline because the sidebar chat lives inside a Shadow
 * DOM whose CSS does not leak to `doc.body`, where the tooltip is appended.
 * Read the active skin tokens from the citation before leaving the shadow root.
 */
function attachCitationTooltip(span: HTMLElement): void {
  const doc = span.ownerDocument!;
  const skinToken = (name: string, fallback: string): string => doc.defaultView?.getComputedStyle(span)?.getPropertyValue(name).trim() || fallback;
  let tooltip: HTMLElement | null = null;
  let showTimer: number | undefined;
  let hideTimer: number | undefined;

  const applyBaseStyles = (tip: HTMLElement, dark: boolean) => {
    tip.style.position = 'fixed';
    tip.style.zIndex = '2147483647';
    tip.style.maxWidth = '360px';
    tip.style.minWidth = '200px';
    tip.style.padding = '8px 10px';
    tip.style.borderRadius = skinToken('--small-radius', '8px');
    tip.style.boxShadow = skinToken('--shadow', dark ? '0 4px 16px rgba(0,0,0,0.5)' : '0 4px 16px rgba(0,0,0,0.18)');
    tip.style.border = `1px solid ${skinToken('--line', dark ? 'rgba(255,255,255,0.1)' : '#e5e7eb')}`;
    tip.style.backgroundColor = skinToken('--surface', dark ? 'rgba(45,45,48,0.98)' : '#ffffff');
    tip.style.color = skinToken('--text', dark ? '#f3f4f6' : '#1f2937');
    tip.style.fontFamily = skinToken('--font', 'inherit');
    tip.style.fontSize = '12px';
    tip.style.lineHeight = '1.45';
    tip.style.fontWeight = '400';
    tip.style.fontStyle = 'normal';
    tip.style.whiteSpace = 'normal';
    tip.style.wordBreak = 'break-word';
    tip.style.pointerEvents = 'none';
    tip.style.opacity = '0';
    tip.style.transition = 'opacity 160ms ease-out';
  };

  const buildTooltip = (): HTMLElement | null => {
    const itemId = parseInt(span.getAttribute('data-item-id') || '', 10);
    const page = span.getAttribute('data-page');
    const rangeText = span.getAttribute('data-page-range');
    const line = span.getAttribute('data-line');
    const lineRangeText = span.getAttribute('data-line-range');
    const info = buildCitationMetadata(itemId);
    const dark = doc.defaultView?.matchMedia('(prefers-color-scheme: dark)')?.matches ?? false;
    const secondary = skinToken('--muted', dark ? '#cbd5e1' : '#6b7280');
    const tertiary = skinToken('--faint', dark ? '#9ca3af' : '#4b5563');

    const tip = doc.createElement('div');
    applyBaseStyles(tip, dark);

    // Header cards already display the full title prominently - skip the
    // title row in the tooltip so it shows only the supplementary info
    // (journal, authors, page) the user doesn't already see.
    const isHeader = span.classList.contains('zaibar-cite-header');

    if (info.title && !isHeader) {
      const titleEl = doc.createElement('div');
      titleEl.textContent = info.title;
      titleEl.style.fontWeight = '600';
      titleEl.style.marginBottom = '4px';
      tip.appendChild(titleEl);
    }
    if (info.journal) {
      const journalEl = doc.createElement('div');
      journalEl.textContent = info.journal;
      journalEl.style.fontStyle = 'italic';
      journalEl.style.color = secondary;
      journalEl.style.marginBottom = '4px';
      tip.appendChild(journalEl);
    }
    if (info.authors) {
      const authorsEl = doc.createElement('div');
      authorsEl.textContent = info.authors;
      authorsEl.style.color = tertiary;
      tip.appendChild(authorsEl);
    }
    if (page) {
      const pageEl = doc.createElement('div');
      // Range (e.g. "5-12") shows "p.5-12"; single page shows "p.<page>".
      // Single `p.` prefix for both - the range conveys multipage on its own.
      pageEl.textContent = rangeText ? `p.${rangeText}` : `p.${page}`;
      pageEl.style.marginTop = '4px';
      pageEl.style.color = secondary;
      pageEl.style.fontSize = '11px';
      tip.appendChild(pageEl);
    }
    if (line) {
      const lineEl = doc.createElement('div');
      lineEl.textContent = lineRangeText ? `L.${lineRangeText}` : `L.${line}`;
      lineEl.style.marginTop = '4px';
      lineEl.style.color = secondary;
      lineEl.style.fontSize = '11px';
      tip.appendChild(lineEl);
    }

    // Nothing meaningful to show - caller will skip rendering.
    if (!tip.children.length) return null;

    return tip;
  };

  const positionTooltip = (tip: HTMLElement) => {
    const spanRect = span.getBoundingClientRect();
    const view = doc.defaultView;
    const vw = view?.innerWidth ?? spanRect.right + 200;
    const vh = view?.innerHeight ?? 800;
    const GAP = 6;
    const isHeader = span.classList.contains('zaibar-cite-header');

    // Header cards prefer below (so the tooltip extends section-info
    // downward, not over the previous paragraph). Inline pills prefer above
    // (so the tooltip doesn't cover the next line of text the user is
    // reading). Either preference flips when near the corresponding edge.
    let placeBelow = isHeader;
    if (placeBelow && spanRect.bottom > vh - 160) placeBelow = false;
    else if (!placeBelow && spanRect.top < 120) placeBelow = true;

    // Anchor: centered horizontally on the span.
    tip.style.left = `${spanRect.left + spanRect.width / 2}px`;
    if (placeBelow) {
      tip.style.top = `${spanRect.bottom + GAP}px`;
      tip.style.transform = 'translateX(-50%) translateY(0)';
    } else {
      tip.style.top = `${spanRect.top - GAP}px`;
      tip.style.transform = 'translateX(-50%) translateY(-100%)';
    }

    // Horizontal flip / clamp if the centered tooltip would overflow.
    const tipRect = tip.getBoundingClientRect();
    const verticalOnly = placeBelow ? 'translateY(0)' : 'translateY(-100%)';
    if (tipRect.left < 8) {
      tip.style.left = `${Math.max(8, spanRect.left)}px`;
      tip.style.transform = verticalOnly;
    } else if (tipRect.right > vw - 8) {
      tip.style.left = `${Math.min(vw - 8, spanRect.right)}px`;
      tip.style.transform = `${verticalOnly} translateX(-100%)`;
    }
  };

  const show = () => {
    if (hideTimer !== undefined) {
      doc.defaultView?.clearTimeout(hideTimer);
      hideTimer = undefined;
    }
    if (showTimer !== undefined) return;
    showTimer = doc.defaultView?.setTimeout(() => {
      showTimer = undefined;
      if (tooltip) return;
      const built = buildTooltip();
      if (!built) return;
      tooltip = built;
      // Mount on the pill itself. position:fixed takes the tooltip out of
      // flow, so the pill's inline-flex layout and overflow:hidden
      // (text-ellipsis) are unaffected, and the tooltip is not clipped by
      // them. This also keeps the tooltip in the same document context as
      // the span, avoiding the XUL-document (no <body>) problem.
      span.appendChild(tooltip);
      positionTooltip(tooltip);
      // Trigger fade-in on the next frame.
      doc.defaultView?.requestAnimationFrame(() => {
        if (!tooltip) return;
        tooltip.style.opacity = '1';
      });
    }, 180);
  };

  const hide = () => {
    if (showTimer !== undefined) {
      doc.defaultView?.clearTimeout(showTimer);
      showTimer = undefined;
    }
    if (!tooltip) return;
    const el = tooltip;
    tooltip = null;
    el.style.opacity = '0';
    hideTimer = doc.defaultView?.setTimeout(() => {
      el.remove();
    }, 180);
  };

  span.addEventListener('mouseenter', show);
  span.addEventListener('mouseleave', hide);
  // Hide when the user clicks (the reader will open, the pill may scroll away).
  span.addEventListener('click', hide);
}

interface CitationMetadata {
  title: string;
  journal: string;
  authors: string;
}

function buildCitationMetadata(itemId: number): CitationMetadata {
  const empty = { title: '', journal: '', authors: '' };
  try {
    const item = Zotero.Items.get(itemId);
    if (!item) return empty;
    const meta = metadataItem(item);
    const title = (meta.getField?.('title') as string | undefined)?.trim() ?? '';
    const journal = (meta.getField?.('publicationTitle') as string | undefined)?.trim() ?? '';
    let authors = '';
    try {
      authors = creatorNames(meta).join(', ');
    } catch {
      // ignore
    }
    return { title, journal, authors };
  } catch {
    return empty;
  }
}

export function onLLMStreamStartV2(session: Session) {
  ztoolkit.log('LLM stream started:', session.id);

  updateSectionInputArea(session.id, true);
  // Reset all auto-scroll state for the new turn.
  session.pending.shouldAutoScroll = true;
  session.pending.scrollUserPaused = false;
  session.pending.scrollLengthPaused = false;
  session.pending.scrollUserOverride = false;
  session.pending.inToolPhase = false;
  session.pending.currentTextSegment = null;
  const container = getMessageContainer(session);
  if (!container) return;
  bindAutoScrollTracker(container, session);

  const doc = container.ownerDocument;
  if (!doc) return;

  if (session.pending.shouldRenderUserBubble && session.pending.displayUserText?.trim()) {
    container.appendChild(
      createUserMessageBubble(
        container.ownerDocument,
        session.pending.displayUserText.trim(),
        [],
        () => undefined,
        session.pending.displayReferenceText,
        session.pending.displayReferenceLocation
      )
    );
    session.pending.shouldRenderUserBubble = false;
  }

  // Disable the Retry button on the previous assistant bubble - once a new
  // turn starts, prior replies are no longer retryable. Only the latest is.
  const prevPop = session.lastAssistantPop;
  if (prevPop && prevPop.isConnected) {
    const prevRetry = prevPop.querySelector('.retry-action') as HTMLButtonElement | null;
    if (prevRetry) {
      prevRetry.disabled = true;
      prevRetry.style.opacity = '0.4';
      // HTML `disabled` only blocks clicks, not CSS :hover - so the
      // hover:border/bg/text + transition-all from BUTTON_VARIANTS.action
      // would still animate on mouseover. pointer-events:none stops the
      // button from receiving hover at all, keeping the dimmed state static.
      prevRetry.style.pointerEvents = 'none';
    }
  }

  const pop = ChatBox({
    doc,
    isUser: false,
    onRegenerate: () => addon.chatManager.regenerateLastResponse(session),
  }) as HTMLElement;
  setChatTranslationPreview(pop, session.pending.translationRequest?.selectedText);
  // pop.setAttribute("data-request-id", data.requestId);

  const chatMessage = pop.querySelector('.chat-message') as HTMLElement | null;
  if (chatMessage) {
    const sourceLabel = session.sourceLabel;
    const shouldShowSourceLabel = !!sourceLabel && !!session.pending.isNewSource;

    if (sourceLabel) {
      pop.dataset.sourceLabel = sourceLabel;
    }

    if (shouldShowSourceLabel) {
      const sourceEl = doc.createElement('div');
      sourceEl.classList.add('chat-source-label', 'text-xs', 'tracking-wider', 'font-semibold', 'text-slate-400', 'dark:text-neutral-500', 'mb-1');
      sourceEl.textContent = `Source: ${sourceLabel}`;
      sourceEl.style.userSelect = 'none';
      chatMessage.appendChild(sourceEl);
    }

    const contentEl = doc.createElement('div');
    contentEl.classList.add('chat-message-content');
    contentEl.appendChild(createThinkingPlaceholder(doc));
    chatMessage.appendChild(contentEl);
    // Non-agent path: the single content element is the active text segment.
    session.pending.currentTextSegment = contentEl;
  }

  container.appendChild(pop);
  session.pending.messagePop = pop;
  // Track the latest assistant bubble for Retry (disable on next turn, locate
  // for removal on retry).
  session.lastAssistantPop = pop as HTMLElement;
  maybeAutoScroll(session);
}

function createThinkingPlaceholder(doc: Document): HTMLElement {
  const placeholder = doc.createElement('div');
  placeholder.classList.add('zaibar-thinking-placeholder');
  placeholder.setAttribute('role', 'status');
  placeholder.setAttribute('aria-live', 'polite');

  const label = doc.createElement('span');
  label.classList.add('zaibar-thinking-placeholder-label');
  label.textContent = getString('thinking-card-title');
  placeholder.appendChild(label);

  const dots = doc.createElement('span');
  dots.classList.add('zaibar-thinking-placeholder-dots');
  dots.setAttribute('aria-hidden', 'true');
  for (let index = 0; index < 3; index++) {
    const dot = doc.createElement('span');
    dot.classList.add('zaibar-thinking-placeholder-dot');
    dot.textContent = '•';
    dots.appendChild(dot);
  }
  placeholder.appendChild(dots);
  return placeholder;
}

function removeThinkingPlaceholder(chatMessage: HTMLElement): void {
  for (const placeholder of chatMessage.querySelectorAll('.zaibar-thinking-placeholder')) {
    const content = placeholder.parentElement;
    placeholder.remove();
    if (content?.classList.contains('chat-message-content') && !content.innerHTML.trim()) content.remove();
  }
}

export async function onLLMStreamUpdateV2(data: {
  session: Session;
  fullText: string;
  segmentText?: string;
  isToolCommentary?: boolean;
  isFinalAnswer?: boolean;
  force?: boolean;
  renderContext?: MarkdownRenderContext;
  isCurrent?: () => boolean;
}) {
  const pending = data.session.pending;
  if (data.isCurrent && !data.isCurrent()) return;
  const pop = data.session.pending.messagePop;
  if (!pop) return;

  const { text: renderedText, isFinal } = readToolAnswer(data.segmentText ?? data.fullText);
  if (!renderedText && (data.segmentText ?? data.fullText)) return;

  let chatMessage = data.session.pending.currentTextSegment as HTMLElement | null;
  let createdTextSegment = false;
  // onReasoningStartV2 removes empty .chat-message-content placeholders to
  // keep the reasoning card in stream order. After reasoning ends, the first
  // text-delta arrives but the content div is gone — recreate it so the final
  // answer actually renders instead of being silently dropped.
  if (!chatMessage || !chatMessage.isConnected) {
    const messageEl = pop.querySelector('.chat-message') as HTMLElement | null;
    if (!messageEl) return;
    chatMessage = messageEl.ownerDocument!.createElement('div');
    chatMessage.classList.add('chat-message-content');
    messageEl.appendChild(chatMessage);
    data.session.pending.currentTextSegment = chatMessage;
    data.session.pending.lastRenderedLength = 0;
    createdTextSegment = true;
  }

  const newLen = renderedText.length;
  const prevLen = data.session.pending.lastRenderedLength ?? 0;
  if (!createdTextSegment && !data.force && newLen - prevLen < 20 && prevLen > 0) return;

  const html = await renderMarkdown(renderedText, data.session.itemId, data.renderContext);
  if (
    data.session.pending !== pending ||
    !chatMessage.isConnected ||
    pending.currentTextSegment !== chatMessage ||
    (data.isCurrent && !data.isCurrent())
  )
    return;
  updateMarkdownContent(chatMessage, html, attachMarkdownHandlers);
  answerSegmentMarkdown.set(chatMessage, renderedText);
  chatMessage.classList.toggle('chat-tool-commentary', !!data.isToolCommentary);
  updateToolActivityText(chatMessage, !data.isToolCommentary && (isFinal || !!data.isFinalAnswer), renderedText);
  (pop as HTMLElement).dataset.markdown = stripToolAnswerMarker(data.fullText);
  data.session.pending.lastRenderedLength = newLen;
  // Keep the active segment reference in sync; the updater preserves its root.
  data.session.pending.currentTextSegment = chatMessage as HTMLElement;

  maybeAutoScroll(data.session);
}

/**
 * Follow a streaming answer immediately. Mark programmatic scroll events so
 * they do not change the user's pause/override flags. Manual history jumps
 * keep their own smooth-scroll behavior.
 */
function followToBottom(container: HTMLElement) {
  const host = container as HTMLElement & { __markProgrammaticScroll?: () => void };
  host.__markProgrammaticScroll?.();
  container.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
}

/**
 * Unified auto-scroll decision. Rules (highest priority first):
 *  1. User scrolled up (scrollUserPaused) → never scroll.
 *  2. Tool phase (inToolPhase) → always follow to bottom.
 *  3. Final-answer text phase:
 *     - If the active text segment, when scrolled to bottom, would have its
 *       top at ≤6px from the viewport top (i.e. content from seg-top to
 *       scroll-bottom ≥ viewport height − 6), AND the user hasn't explicitly
 *       overridden by scrolling to bottom → set scrollLengthPaused, stop.
 *     - Otherwise → follow to bottom.
 * `shouldAutoScroll` is the user-intent master flag (set on stream start,
 * cleared on user-scroll-up, re-set on user-scroll-to-bottom).
 */
function maybeAutoScroll(session: Session) {
  const pop = session.pending.messagePop as HTMLElement | undefined;
  const container = pop?.parentElement as HTMLElement | undefined;
  if (!pop || !container) return;
  // Rule 1: user paused (highest priority).
  if (session.pending.scrollUserPaused) return;
  if (!session.pending.shouldAutoScroll) return;
  // Rule 2: tool phase always follows.
  if (session.pending.inToolPhase) {
    followToBottom(container);
    return;
  }
  // Rule 3: final-answer text phase.
  const seg = session.pending.currentTextSegment;
  if (seg && !session.pending.scrollUserOverride) {
    // Projected seg-top distance from viewport top when scrolled to bottom:
    //   clientHeight - (scrollHeight - segTopAbsolute)
    // If ≤ 6 → the segment fills the viewport → stop.
    const containerTop = container.getBoundingClientRect().top;
    const segTopAbsolute = seg.getBoundingClientRect().top - containerTop + container.scrollTop;
    const contentFromSegTopToBottom = container.scrollHeight - segTopAbsolute;
    if (contentFromSegTopToBottom >= container.clientHeight - 6) {
      session.pending.scrollLengthPaused = true;
      return;
    }
  }
  // User overrode (scrollUserOverride) → always follow, bypass 6px.
  session.pending.scrollLengthPaused = false;
  followToBottom(container);
}

/**
 * Track user scroll intent. Binds once per container; re-binds just refresh
 * the active session id (window mode reuses one container across items).
 *  - user scrolls up (wheel/touch/scrollbar) → scrollUserPaused=true (stop)
 *  - user scrolls back to bottom → clear pauses, set override (follow)
 * Programmatic followToBottom is suppressed via __markProgrammaticScroll.
 */
function bindAutoScrollTracker(container: HTMLElement, session: Session) {
  const host = container as HTMLElement & {
    __autoScrollBound?: boolean;
    __autoScrollSessionId?: string;
    __programmaticScrollUntil?: number;
    __markProgrammaticScroll?: () => void;
  };
  host.__autoScrollSessionId = session.id;
  if (host.__autoScrollBound) return;
  host.__autoScrollBound = true;

  const BOTTOM_THRESHOLD = 16;
  const PROGRAMMATIC_GRACE_MS = 600;
  const getSession = (): Session | undefined => {
    const id = host.__autoScrollSessionId;
    return id ? addon.chatManager.sessionsMap.get(id) : undefined;
  };
  const isNearBottom = () => {
    const { scrollTop, scrollHeight, clientHeight } = container;
    return scrollHeight - scrollTop - clientHeight <= BOTTOM_THRESHOLD;
  };
  const isProgrammatic = () => (host.__programmaticScrollUntil ?? 0) > Date.now();
  host.__markProgrammaticScroll = () => {
    host.__programmaticScrollUntil = Date.now() + PROGRAMMATIC_GRACE_MS;
  };

  // User scrolled up — highest priority pause.
  const userScrollUp = (s: Session) => {
    s.pending.scrollUserPaused = true;
    s.pending.scrollUserOverride = false;
    s.pending.shouldAutoScroll = false;
  };
  // User scrolled to bottom. Two cases:
  //  - If currently length-paused (final answer exceeded viewport): set
  //    scrollUserOverride so this segment keeps following to the bottom,
  //    bypassing the 6px rule until the user scrolls up again or a new
  //    final-answer segment starts.
  //  - Otherwise (still within viewport / tool phase): just clear the
  //    user-pause and let the normal rules apply. Setting override here
  //    would wrongly disable the 6px stop for the rest of the reply.
  const userScrollToBottom = (s: Session) => {
    s.pending.scrollUserPaused = false;
    s.pending.shouldAutoScroll = true;
    if (s.pending.scrollLengthPaused) {
      s.pending.scrollLengthPaused = false;
      s.pending.scrollUserOverride = true;
    }
    maybeAutoScroll(s);
  };

  // Scroll listener catches scrollbar drag and keyboard paging. Suppress
  // events generated by programmatic following.
  const onScroll = () => {
    if (isProgrammatic()) return;
    const s = getSession();
    if (!s) return;
    if (isNearBottom()) userScrollToBottom(s);
    else userScrollUp(s);
  };

  const onWheel = (e: WheelEvent) => {
    const s = getSession();
    if (!s) return;
    if (e.deltaY < 0) {
      userScrollUp(s);
    } else if (e.deltaY > 0 && isNearBottom()) {
      userScrollToBottom(s);
    }
  };

  let lastTouchY: number | null = null;
  const onTouchMove = (e: TouchEvent) => {
    const s = getSession();
    if (!s) return;
    const t = e.touches[0];
    if (!t) return;
    const prev = lastTouchY;
    lastTouchY = t.clientY;
    if (prev == null) return;
    const delta = t.clientY - prev; // finger down (positive) → content scrolls up → away from bottom
    if (delta > 0) {
      userScrollUp(s);
    } else if (delta < 0 && isNearBottom()) {
      userScrollToBottom(s);
    }
  };
  const onTouchEnd = () => {
    lastTouchY = null;
  };

  container.addEventListener('scroll', onScroll, { passive: true });
  container.addEventListener('wheel', onWheel, { passive: true });
  container.addEventListener('touchmove', onTouchMove, { passive: true });
  container.addEventListener('touchend', onTouchEnd, { passive: true });
}

export function onLLMStreamEndV2(session: Session, usage?: TokenUsage, aborted?: boolean) {
  const pop = session.pending.messagePop;
  if (pop) {
    const assistantContent = (pop as HTMLElement).dataset.markdown || '';
    const chatMessage = pop.querySelector('.chat-message') as HTMLElement | null;
    if (chatMessage) {
      const hadPlaceholder = !!chatMessage.querySelector('.zaibar-thinking-placeholder');
      removeThinkingPlaceholder(chatMessage);
      onReasoningEndV2(session, aborted);
      foldToolActivity(chatMessage, pop as HTMLElement);
      if (aborted && hadPlaceholder) {
        const status = pop.ownerDocument!.createElement('div');
        status.classList.add('chat-message-content');
        status.textContent = getString('thinking-card-stopped');
        chatMessage.appendChild(status);
      }
    }
    captureAssistantPreviewSnapshot(pop as HTMLElement);
    const actions = pop.querySelector('.chat-actions');
    if (actions) {
      actions.classList.remove('hidden');
      appendUsageBadge(actions as HTMLElement, usage);
      maybeAutoScroll(session);
    }

    // Auto-copy to clipboard if flag is set
    if (session.pending.shouldCopyResponse) {
      const markdown = (pop as HTMLElement).dataset.markdown;
      if (markdown) {
        try {
          new ztoolkit.Clipboard().addText(markdown, 'text/plain').copy();
          ztoolkit.log('Auto-copied markdown to clipboard');
        } catch (e) {
          ztoolkit.log('Auto-copy failed:', e);
        }
      }
    }

    // Append turn to conversation history (sidebar mode).
    // In agent mode the history is managed by consumeAgentStream using the
    // SDK's response.messages, so skip the simple text-only append here.
    // Aborted (stopped/superseded) non-agent turns are also skipped so a
    // partial reply isn't recorded - consistent with the agent path's guard.
    if (!session.pending.isAgentMode && !aborted) {
      const userMessage = session.pending.userMessage;
      if (userMessage) {
        session.conversationHistory.push(userMessage);
      }
      if (assistantContent) {
        session.conversationHistory.push({
          role: 'assistant',
          content: assistantContent,
        });
      }
    }
    addon.chatManager.recordCompletedTurn(session, (pop as HTMLElement).dataset.markdown || '', aborted, persistedTokenCounts(usage));
  }
  updateSectionInputArea(session.id, false);
  cleanupRequestData(session);
  if (usage) {
    onTokenUsageUpdateV2(session, usage);
  }
}

function cacheActiveModelContextWindow(contextWindow: number | undefined): void {
  if (!contextWindow || !(contextWindow > 0)) return;
  const v2 = addon.data.userProviderConfigV2;
  const active = v2?.active;
  if (!v2 || !active) return;
  const target = v2.addedModels.find((m) => m.providerId === active.providerId && m.id === active.modelId);
  if (!target || target.limit?.context === contextWindow) return;
  if (target.limit?.context && target.limit.context > 0 && active.providerId !== 'codex-subscription' && active.providerId !== 'claude-code-local') {
    return;
  }
  target.limit = { context: contextWindow, output: target.limit?.output ?? 0 };
  void saveV2Config(v2).catch(() => undefined);
}

export function onTokenUsageUpdateV2(session: Session, usage: TokenUsage): void {
  session.lastUsage = normalizeUsage(usage);
  cacheActiveModelContextWindow(session.lastUsage.contextWindow);
  updateContextTokenIndicator(session.id, session.lastUsage);
}

function appendUsageBadge(actions: HTMLElement, usage: any): void {
  const normalized = normalizeUsage(usage);
  const hasAny = normalized.promptTokens !== undefined || normalized.completionTokens !== undefined || normalized.totalTokens !== undefined;
  if (!hasAny) return;
  const doc = actions.ownerDocument!;
  const existing = actions.querySelector('.chat-token-usage');
  if (existing) existing.remove();
  const badge = doc.createElement('span');
  badge.classList.add(
    'chat-token-usage',
    'ml-auto',
    'text-xs',
    'font-medium',
    'px-2',
    'py-0.5',
    'rounded-md',
    'bg-slate-200/80',
    'text-slate-700',
    'dark:bg-zinc-700/80',
    'dark:text-zinc-200',
    'select-none',
    'whitespace-nowrap'
  );
  const promptStr = formatTokenCount(normalized.promptTokens);
  const compStr = formatTokenCount(normalized.completionTokens);
  // Show how much of the input came from the prompt cache: cached input costs a
  // fraction of fresh input, so the raw input count alone overstates the cost.
  const cached = normalized.cachedTokens;
  const prompt = normalized.promptTokens;
  const cachedShare = cached !== undefined && prompt && cached <= prompt ? Math.round((cached / prompt) * 100) : undefined;
  badge.textContent = `↑${promptStr}${cachedShare !== undefined ? ` (${getString('token-usage-cached-short', { args: { percent: cachedShare } })})` : ''} ↓${compStr}`;
  const titleParts: string[] = [];
  if (normalized.promptTokens !== undefined) titleParts.push(`${getString('token-usage-input')}: ${normalized.promptTokens.toLocaleString()}`);
  if (cached !== undefined) titleParts.push(`${getString('token-usage-cache-read')}: ${cached.toLocaleString()}`);
  if (normalized.cacheWriteTokens !== undefined)
    titleParts.push(`${getString('token-usage-cache-write')}: ${normalized.cacheWriteTokens.toLocaleString()}`);
  if (normalized.completionTokens !== undefined)
    titleParts.push(`${getString('token-usage-output')}: ${normalized.completionTokens.toLocaleString()}`);
  if (normalized.totalTokens !== undefined) titleParts.push(`${getString('token-usage-total')}: ${normalized.totalTokens.toLocaleString()}`);
  badge.title = titleParts.join(' · ');
  actions.appendChild(badge);
}

function updateContextTokenIndicator(sessionId: string, usage: TokenUsage): void {
  // Total context = previous turn's input + output (what the next request would carry).
  const contextLimit = getActiveModelContextLimit();
  const info = contextTokenInfo(usage, contextLimit);
  for (const wrapper of addon.data.sharedInputAreas) {
    (wrapper as any)._inputAreaAPI?.setContextTokens?.(sessionId, info, contextLimit);
  }
  const indicator = querySessionElement(sessionId, '.input-context-tokens') as HTMLElement | null;
  if (indicator && !indicator.querySelector('.input-context-ring')) {
    indicator.textContent = info.text;
    indicator.title = info.title;
  }
}

export function onLLMStreamErrorV2(data: { session: Session; error: string }) {
  finishReasoningRender(data.session);
  ztoolkit.log('LLM stream error:', data.session.id, data.error);
  let pop = data.session.pending.messagePop;

  // If no message pop exists yet (error during init), create one
  if (!pop) {
    const container = getMessageContainer(data.session);
    if (container) {
      const doc = container.ownerDocument;
      pop = ChatBox({ doc, isUser: false }) as HTMLElement;
      container.appendChild(pop);
      data.session.pending.messagePop = pop;
    }
  }

  if (pop) {
    const actions = pop.querySelector('.chat-actions');
    if (actions) {
      actions.classList.remove('hidden');
    }
    const chatMessage = pop.querySelector<HTMLElement>('.chat-message');
    if (chatMessage) {
      removeThinkingPlaceholder(chatMessage);
      endTextSegment(data.session);
      const error = chatMessage.ownerDocument.createElement('div');
      error.classList.add('chat-message-content', 'ai-bar-error-text');
      error.textContent = data.error;
      chatMessage.appendChild(error);
      foldToolActivity(chatMessage, pop as HTMLElement);
    }
    captureAssistantPreviewSnapshot(pop as HTMLElement);
    maybeAutoScroll(data.session);
  }
  // Clear streaming state
  updateSectionInputArea(data.session.id, false);
  cleanupRequestData(data.session);
}

function cleanupRequestData(session: Session) {
  reasoningRenders.get(session.pending.reasoningBox as HTMLElement)?.dispose();
  session.pending = {};
  addon.chatManager.notifyHistoryStateChanged();
}

const answerSegmentMarkdown = new WeakMap<Element, string>();
const toolActivities = new WeakMap<
  HTMLElement,
  ReturnType<typeof createToolActivity> & { awaitingAnswer: boolean; runningTools: Map<string, string> }
>();

function collectToolActivity(message: HTMLElement, answer?: HTMLElement) {
  const children = [...message.children];
  const lastTool = children.findLastIndex((child) => child.matches('.tool-call-box:not(.chat-reasoning), .agent-ask-user, .chat-tool-translation'));
  let group = toolActivities.get(message);
  if (!group && lastTool < 0) return;
  const lastReasoning = group ? children.findLastIndex((child) => child.classList.contains('chat-reasoning')) : -1;
  const pendingBoundary = Math.max(lastReasoning, answer ? children.indexOf(answer) : -1);

  // A new tool makes any preceding text part of its step. Also include
  // commentary identified directly by the backend.
  const activity = children.filter(
    (child, index) =>
      child.matches('.tool-call-box, .agent-ask-user, .chat-tool-commentary') ||
      (index < pendingBoundary && child.classList.contains('chat-tool-pending-text')) ||
      (index < lastTool && child.matches('.chat-message-content:not(.ai-bar-error-text)'))
  );
  if (!group && activity.length) {
    group = { ...createToolActivity(message.ownerDocument), awaitingAnswer: true, runningTools: new Map() };
    toolActivities.set(message, group);
    activity[0].before(group.root);
  }
  group?.content.append(...activity);
  return group;
}

function showToolActivity(message: HTMLElement): void {
  const group = collectToolActivity(message);
  if (group) {
    group.awaitingAnswer = true;
    group.openForProgress();
  }
}

function updateToolActivityText(segment: HTMLElement, isFinal: boolean, text: string): void {
  const message = segment.parentElement;
  const group = message && toolActivities.get(message);
  const pending = !!group?.awaitingAnswer && !isFinal;
  if (pending && !segment.classList.contains('chat-tool-pending-text') && text.trim() && !group?.runningTools.size) {
    group?.setStatus(getString('chat-tool-activity-commentary'));
  }
  segment.classList.toggle('chat-tool-pending-text', pending);
  if (message && isFinal && text.trim()) foldToolActivityForAnswer(message, segment);
}

function updateToolActivityStatus(session: Session, status: string, call?: { toolCallId: string; toolName: string }, running = false): void {
  const message = session.pending.messagePop?.querySelector<HTMLElement>('.chat-message');
  const group = message && toolActivities.get(message);
  if (!group?.awaitingAnswer) return;
  if (!call) {
    group.setStatus(status);
    return;
  }
  if (running) group.runningTools.set(call.toolCallId, call.toolName);
  else group.runningTools.delete(call.toolCallId);
  const active = [...group.runningTools.values()].at(-1);
  group.setStatus(active ? `${active} · ${getString('tool-call-status-running')}` : `${call.toolName} · ${status}`);
}

function foldToolActivityForAnswer(message: HTMLElement, answer: HTMLElement): void {
  if (!toolActivities.get(message)?.awaitingAnswer) return;
  const group = collectToolActivity(message, answer)!;
  group.awaitingAnswer = false;
  group.setStatus('');
  group.setExpanded(false);
}

function foldToolActivity(message: HTMLElement, pop: HTMLElement): void {
  const group = collectToolActivity(message);
  if (group?.awaitingAnswer) {
    group.setExpanded(false);
    group.setStatus('');
  }

  const remaining = [...message.children];
  for (const child of remaining) child.classList.remove('chat-tool-pending-text');
  const translation = remaining.findLast((child) => child.classList.contains('chat-tool-translation'));
  if (!group && !translation) return;
  const answer = remaining
    .filter((child) => child.classList.contains('chat-message-content'))
    .map((child) => answerSegmentMarkdown.get(child)?.trim())
    .filter(Boolean)
    .join('\n\n');
  pop.dataset.markdown = answer || (translation && answerSegmentMarkdown.get(translation)) || '';
}

function withoutToolAnswerMarkers(message: ModelMessage): ModelMessage {
  if (message.role !== 'assistant') return message;
  const content =
    typeof message.content === 'string'
      ? stripToolAnswerMarker(message.content)
      : message.content.map((part) => (part.type === 'text' ? { ...part, text: stripToolAnswerMarker(part.text) } : part));
  return { ...message, content };
}

function getMessageContainer(session: Session): HTMLElement | null {
  return querySessionElement(session.id, '.message-container') as HTMLElement | null;
}

function querySessionElement(sessionId: string, selector: string): Element | null {
  const result = sessionElement(sessionId, selector);
  if (result) return result;
  for (const wrapper of addon.data.sharedInputAreas) {
    if (wrapper.dataset.sessionId !== sessionId) continue;
    if (wrapper.matches(selector)) return wrapper;
    const result = wrapper.querySelector(selector);
    if (result) return result;
  }
  return null;
}

/**
 * Update the send/stop button in the inputArea inside a section's shadow DOM.
 * Called after isStreaming changes so the UI reflects current state.
 */
function updateSectionInputArea(sessionId: string, isStreaming: boolean) {
  let handledBySharedInput = false;
  for (const wrapper of addon.data.sharedInputAreas) {
    (wrapper as any)._inputAreaAPI?.setStreaming?.(sessionId, isStreaming);
    if (wrapper.dataset.sessionId === sessionId) handledBySharedInput = true;
  }
  if (handledBySharedInput) return;
  const body = addon.data.sidePaneBodyMap?.get(sessionId);
  if (!body) return;
  const inputArea = querySessionElement(sessionId, '.input-area');
  if (!inputArea) return;

  const doc = body.ownerDocument;
  const textarea = inputArea.querySelector('textarea') as HTMLTextAreaElement | null;
  const hasText = (textarea?.value?.trim()?.length ?? 0) > 0;

  const sendBtn = inputArea.querySelector('.input-send-btn') as HTMLButtonElement | null;
  if (!sendBtn) return;

  setSendButtonMode(sendBtn, isStreaming);
  if (!isStreaming) {
    const images = (inputArea.closest('.input-area-wrapper') as any)?._imagePreviewAPI?.getCount?.() ?? 0;
    setSendBtnEnabled(sendBtn, hasText || images > 0);
  }
}

export function onToolCallStartV2(session: Session, toolCall: any) {
  Zotero.debug('[zaibar-chatui] onToolCallStartV2 ' + toolCall.toolName);
  const pop = session.pending.messagePop;
  if (!pop) return;
  const chatMessage = pop.querySelector('.chat-message') as HTMLElement | null;
  if (!chatMessage) return;
  removeThinkingPlaceholder(chatMessage);
  endTextSegment(session);

  const box = ToolCallBox({
    doc: pop.ownerDocument!,
    toolName: toolCall.toolName,
    summary: getString('tool-call-status-running'),
    details: JSON.stringify(toolCall.input ?? toolCall.args, null, 2),
    isExpanded: toolCall.toolName === 'capture_page',
  });
  chatMessage.appendChild(box);
  session.pending.toolCallBoxes = session.pending.toolCallBoxes || new Map();
  session.pending.toolCallBoxes.set(toolCall.toolCallId, box);
  showToolActivity(chatMessage);
  updateToolActivityStatus(session, getString('tool-call-status-running'), toolCall, true);

  maybeAutoScroll(session);
}

function endTextSegment(session: Session): void {
  const currentText = session.pending.currentTextSegment;
  if (currentText && !currentText.innerHTML.trim()) currentText.remove();
  session.pending.currentTextSegment = null;
  session.pending.lastRenderedLength = 0;
}

export function onToolCallEndV2(session: Session, toolResult: any) {
  Zotero.debug('[zaibar-chatui] onToolCallEndV2 ' + toolResult.toolName);
  const box = session.pending.toolCallBoxes?.get(toolResult.toolCallId);
  const output = toolResult.output ?? toolResult.result;
  const hasError = output && typeof output === 'object' && 'error' in output;
  const status = getString(hasError ? 'tool-call-status-error' : 'tool-call-status-done');
  if (toolResult.toolName === 'translate' && output && typeof output === 'object' && !hasError) {
    const chatMessage = session.pending.messagePop?.querySelector<HTMLElement>('.chat-message');
    if (!chatMessage) return;
    const card = buildTranslateDetails(chatMessage.ownerDocument!, output);
    card.classList.add('chat-tool-translation');
    answerSegmentMarkdown.set(card, output.translatedText);
    if (box) {
      updateToolCallBox(box, getString('tool-call-status-done'), output.translatedText);
    }
    chatMessage.appendChild(card);
    collectToolActivity(chatMessage);
    updateToolActivityStatus(session, status, toolResult);
    maybeAutoScroll(session);
    return;
  }
  if (!box) return;
  updateToolActivityStatus(session, status, toolResult);

  if (toolResult.toolName === 'ask_user' && Array.isArray(output)) {
    const parts: string[] = [];
    const detailLines: string[] = [];
    for (let i = 0; i < output.length; i++) {
      const a = output[i];
      const selected = a.selectedOptions?.join(', ') || '(none)';
      const custom = a.customInput ? ` [+ "${a.customInput}"]` : '';
      parts.push(`${selected}${custom}`);
      detailLines.push(`Q: ${a.question}\n  → ${selected}${custom}`);
    }
    const summary = parts.join('; ');
    updateToolCallBox(box, summary, detailLines.join('\n\n'));
    return;
  }

  if (toolResult.toolName === 'grep' && output && typeof output === 'object') {
    const input = toolResult.input ?? toolResult.args ?? {};
    const detailsEl = buildGrepDetails(box.ownerDocument!, input, output);
    const excerpts = Array.isArray(output.excerpts) ? output.excerpts : [];
    const matchCount = typeof output.matches === 'number' ? output.matches : excerpts.length;
    const patternStr = typeof input.pattern === 'string' && input.pattern ? `“${input.pattern}”` : '';
    const summary = patternStr
      ? `${getString('tool-call-status-done')} · ${matchCount} ${matchCount === 1 ? 'match' : 'matches'} · ${patternStr}`
      : `${getString('tool-call-status-done')} · ${matchCount} ${matchCount === 1 ? 'match' : 'matches'}`;
    updateToolCallBox(box, summary, detailsEl);
    return;
  }

  if (toolResult.toolName === 'tree' && output && typeof output === 'object' && typeof output.tree === 'string') {
    updateToolCallBox(box, getString('tool-call-status-done'), output.tree);
    return;
  }

  if (toolResult.toolName === 'search_papers' && output && typeof output === 'object' && Array.isArray(output.candidates)) {
    const candidateCount = output.candidates.length;
    const confidence = output.highConfidence ? 'high confidence' : output.requiresConfirmation ? 'confirmation required' : 'no DOI found';
    updateToolCallBox(box, `${getString('tool-call-status-done')} · ${candidateCount} candidates · ${confidence}`, JSON.stringify(output, null, 2));
    return;
  }

  if (toolResult.toolName === 'add_paper' && output && typeof output === 'object' && output.status === 'added') {
    const attachmentStatus = output.fullTextDownloaded ? 'full text downloaded' : 'no full-text attachment';
    updateToolCallBox(box, `${getString('tool-call-status-done')} · ${attachmentStatus}`, JSON.stringify(output, null, 2));
    return;
  }

  if (toolResult.toolName === 'read' && output && typeof output === 'object' && output.text) {
    updateToolCallBox(box, getString('tool-call-status-done'), output.text);
    return;
  }

  if (toolResult.toolName === 'capture_page' && output && typeof output === 'object' && output.dataUrl) {
    const imgDoc = box.ownerDocument;
    const img = imgDoc.createElement('img');
    img.src = output.dataUrl;
    img.classList.add('max-w-full', 'max-h-96', 'object-contain', 'rounded-lg', 'cursor-pointer');
    img.addEventListener('click', () => {
      const root = box.getRootNode() as any;
      let parent: HTMLElement;
      let ownerDoc: Document;
      if (root.host) {
        const reader = session.sourceTabId ? getReaderByTabId(session.sourceTabId) : null;
        if (reader) {
          const iframeWindow = (reader as any)._iframeWindow;
          const readerDoc = iframeWindow?.[0]?.document;
          if (readerDoc?.body) {
            parent = readerDoc.body;
            ownerDoc = readerDoc;
          } else {
            parent = root as unknown as HTMLElement;
            ownerDoc = imgDoc;
          }
        } else {
          parent = root as unknown as HTMLElement;
          ownerDoc = imgDoc;
        }
      } else {
        parent = imgDoc.body;
        ownerDoc = imgDoc;
      }
      createImageViewer([output.dataUrl], 0, parent, ownerDoc);
    });
    updateToolCallBox(box, `Page ${output.pageNumber}`, img);
    if (!session.capturedPageImages) session.capturedPageImages = [];
    session.capturedPageImages.push(output.dataUrl);
    return;
  }

  if (hasError) {
    const errDoc = box.ownerDocument;
    const errEl = errDoc.createElement('span');
    errEl.classList.add('text-red-600', 'dark:text-red-400');
    errEl.textContent = JSON.stringify(output, null, 2);
    updateToolCallBox(box, getString('tool-call-status-error'), errEl);
  } else {
    updateToolCallBox(box, getString('tool-call-status-done'), JSON.stringify(output, null, 2));
  }
}

function buildGrepDetails(doc: Document, input: any, output: any): HTMLElement {
  const container = doc.createElement('div');
  container.classList.add('flex', 'flex-col', 'gap-2');

  const params = doc.createElement('div');
  params.classList.add('flex', 'flex-wrap', 'gap-x-3', 'gap-y-1.5', 'pb-2', 'border-b', 'border-slate-200', 'dark:border-zinc-700');
  const paramItems: string[] = [];
  if (typeof input.pattern === 'string' && input.pattern) paramItems.push(`pattern: ${input.pattern}`);
  if (input.useRegex) paramItems.push('regex: true');
  if (input.maxResults != null) paramItems.push(`max: ${input.maxResults}`);
  if (input.itemId != null) paramItems.push(`itemId: ${input.itemId}`);
  for (const item of paramItems) {
    const pill = doc.createElement('span');
    pill.classList.add(
      'inline-flex',
      'items-center',
      'px-1.5',
      'py-0',
      'rounded-md',
      'bg-slate-200/70',
      'dark:bg-zinc-700/70',
      'text-slate-600',
      'dark:text-zinc-300'
    );
    pill.textContent = item;
    params.appendChild(pill);
  }
  container.appendChild(params);

  const results = doc.createElement('div');
  results.classList.add('whitespace-pre-wrap');
  const excerpts = Array.isArray(output.excerpts) ? output.excerpts : [];
  const lines: string[] = [];
  for (const m of excerpts) {
    const lineNo = m?.line != null ? `${m.line}` : '?';
    const pageStr = m?.page != null ? `(P${m.page})` : '';
    const source = m?.attachmentId ? `${m.attachmentTitle} (#${m.attachmentId}) · ` : '';
    lines.push(`${source}${lineNo}${pageStr}| ${m?.excerpt ?? ''}`);
  }
  const unavailable = (output.unreadableAttachments ?? []).map((entry: any) => `${entry.attachmentTitle} (#${entry.attachmentId}): ${entry.error}`);
  results.textContent = [...(lines.length ? lines : ['(no matches)']), ...unavailable].join('\n');
  container.appendChild(results);

  return container;
}

export function buildTranslateDetails(doc: Document, output: TranslationResult | any): HTMLElement {
  const t = output.textType as string;
  const container = doc.createElement('div');
  container.classList.add(
    'translate-result',
    'flex',
    'flex-col',
    'gap-1',
    'my-2',
    'p-4',
    'rounded-xl',
    'shadow-lg',
    'border',
    'border-slate-200',
    'dark:border-zinc-700',
    'border-l-4',
    'border-l-rose-500',
    'bg-white',
    'dark:bg-zinc-900'
  );

  if (t === 'word') {
    const normalizedPos = normalizePartOfSpeech(output.pos);
    const wordEl = doc.createElement('div');
    wordEl.classList.add('text-2xl', 'font-bold', 'text-slate-800', 'dark:text-zinc-100');
    wordEl.textContent = output.originalText;
    container.appendChild(wordEl);

    if (output.pronunciation) {
      const pronEl = doc.createElement('div');
      pronEl.classList.add('text-base', 'text-rose-600', 'dark:text-rose-400', 'font-mono');
      pronEl.textContent = output.pronunciation;
      container.appendChild(pronEl);
    }

    if (normalizedPos || output.translatedText) {
      const meaningEl = doc.createElement('div');
      meaningEl.classList.add('text-lg', 'text-slate-700', 'dark:text-zinc-200');
      if (normalizedPos) {
        const posSpan = doc.createElement('span');
        posSpan.classList.add('mr-1');
        posSpan.style.fontFamily = `ui-serif, Georgia, 'Times New Roman', Cambria, 'Songti SC', 'SimSun', 'Noto Serif CJK SC', serif`;
        posSpan.style.fontStyle = 'italic';
        posSpan.textContent = normalizedPos;
        meaningEl.appendChild(posSpan);
      }
      if (output.translatedText) {
        const meaningText = doc.createElement('span');
        meaningText.classList.add('font-bold');
        meaningText.textContent = output.translatedText;
        meaningEl.appendChild(meaningText);
      }
      container.appendChild(meaningEl);
    }

    if (output.explanation) {
      const explanationEl = doc.createElement('div');
      explanationEl.classList.add('text-sm', 'leading-relaxed', 'text-slate-500', 'dark:text-zinc-400');
      explanationEl.textContent = output.explanation;
      container.appendChild(explanationEl);
    }

    const validOtherMeanings: Array<{ pos: string; translatedText: string[] }> = Array.isArray(output.otherMeanings)
      ? output.otherMeanings
          .map((meaning: any) => ({
            pos: normalizePartOfSpeech(meaning?.pos),
            translatedText: Array.isArray(meaning?.translatedText)
              ? meaning.translatedText.filter((text: any) => typeof text === 'string' && Boolean(text.trim()))
              : [],
          }))
          .filter((meaning: any): meaning is { pos: string; translatedText: string[] } => Boolean(meaning.pos && meaning.translatedText.length > 0))
      : [];
    if (validOtherMeanings.length > 0) {
      const divider = doc.createElement('div');
      divider.classList.add('border-t', 'border-slate-200', 'dark:border-zinc-600', 'my-1');
      container.appendChild(divider);

      for (const m of validOtherMeanings) {
        const otherEl = doc.createElement('div');
        otherEl.classList.add('text-base', 'text-slate-500', 'dark:text-zinc-400');
        const posSpan = doc.createElement('span');
        posSpan.classList.add('mr-1');
        posSpan.style.fontFamily = `ui-serif, Georgia, 'Times New Roman', Cambria, 'Songti SC', 'SimSun', 'Noto Serif CJK SC', serif`;
        posSpan.style.fontStyle = 'italic';
        posSpan.textContent = m.pos;
        otherEl.appendChild(posSpan);
        otherEl.appendChild(doc.createTextNode(m.translatedText.join('；')));
        container.appendChild(otherEl);
      }
    }
  } else if (t === 'abbreviation') {
    const abbrEl = doc.createElement('div');
    abbrEl.classList.add('text-2xl', 'font-bold', 'text-slate-800', 'dark:text-zinc-100');
    abbrEl.textContent = output.originalText;
    container.appendChild(abbrEl);

    if (output.fullForm) {
      const fullEl = doc.createElement('div');
      fullEl.classList.add(
        'rounded-md',
        'bg-rose-100',
        'dark:bg-rose-900/40',
        'px-1.5',
        'py-0.5',
        'font-mono',
        'text-base',
        'font-medium',
        'text-rose-700',
        'dark:text-rose-300',
        'inline-block'
      );
      fullEl.textContent = output.fullForm;
      container.appendChild(fullEl);
    }

    const trans = output.translatedText;
    if (trans) {
      const transEl = doc.createElement('div');
      transEl.classList.add('text-lg', 'text-slate-700', 'dark:text-zinc-200');
      const label = doc.createElement('span');
      label.classList.add('text-sm', 'text-slate-500', 'dark:text-zinc-400', 'mr-1');
      label.textContent = 'abbr.';
      transEl.appendChild(label);
      const transText = doc.createElement('span');
      transText.classList.add('font-bold');
      transText.textContent = trans;
      transEl.appendChild(transText);
      container.appendChild(transEl);
    }

    if (output.explanation) {
      const explEl = doc.createElement('div');
      explEl.classList.add('text-base', 'text-slate-500', 'dark:text-zinc-400');
      explEl.textContent = output.explanation;
      container.appendChild(explEl);
    }
  } else if (t === 'text') {
    const translationEl = doc.createElement('div');
    translationEl.classList.add('translation-markdown', 'whitespace-pre-wrap', 'text-lg', 'leading-relaxed', 'text-slate-700', 'dark:text-zinc-200');
    translationEl.textContent = output.translatedText || '';
    container.appendChild(translationEl);
  }

  return container;
}

/** Replace the empty streaming placeholder with a validated translation card. */
export function onTranslationResultV2(session: Session, output: TranslationResult): void {
  onTranslationPartialV2(session, output);
  const pop = session.pending.messagePop as HTMLElement | undefined;
  if (!pop) return;
  pop.dataset.markdown = output.translatedText;
  if (output.textType === 'text') {
    const markdownEl = pop.querySelector('.translate-result .translation-markdown') as HTMLElement | null;
    if (markdownEl) {
      void renderMarkdown(output.translatedText, session.itemId).then((html) => {
        if (!markdownEl.isConnected) return;
        markdownEl.classList.remove('whitespace-pre-wrap');
        markdownEl.innerHTML = html;
        attachMarkdownHandlers(markdownEl);
        maybeAutoScroll(session);
      });
    }
  }
}

/** Render a partial structured object without ever exposing its JSON text. */
export function onTranslationPartialV2(session: Session, output: Partial<TranslationResult> & Record<string, any>): void {
  const pop = session.pending.messagePop as HTMLElement | undefined;
  const chatMessage = pop?.querySelector('.chat-message') as HTMLElement | null;
  if (!pop || !chatMessage) return;
  if (!output.textType && !output.translatedText) return;

  for (const content of chatMessage.querySelectorAll('.chat-message-content')) content.remove();
  for (const card of chatMessage.querySelectorAll('.translate-result')) card.remove();
  chatMessage.appendChild(buildTranslateDetails(chatMessage.ownerDocument!, output));
  session.pending.currentTextSegment = null;
  maybeAutoScroll(session);
}

export function clearTranslationPreviewV2(session: Session): void {
  const pop = session.pending.messagePop as HTMLElement | undefined;
  const chatMessage = pop?.querySelector('.chat-message') as HTMLElement | null;
  if (!chatMessage) return;
  for (const card of chatMessage.querySelectorAll('.translate-result')) card.remove();
}

export function onReasoningStartV2(session: Session) {
  finishReasoningRender(session);
  const pop = session.pending.messagePop as HTMLElement | undefined;
  if (!pop) return;
  const chatMessage = pop.querySelector('.chat-message') as HTMLElement | null;
  if (!chatMessage) return;
  removeThinkingPlaceholder(chatMessage);

  const doc = pop.ownerDocument!;
  const reasoningText = doc.createElement('div');
  reasoningText.classList.add('whitespace-pre-wrap');

  const box = ToolCallBox({
    doc,
    toolName: 'thinking',
    icon: Icons.Brain,
    summary: getString('thinking-card-title'),
    details: reasoningText,
    isExpanded: true,
  });
  box.classList.add('chat-reasoning');

  // Remove any empty placeholder content divs so the reasoning card lands at
  // the true end of the stream order (text will create a fresh div after it).
  const contentDivs = chatMessage.querySelectorAll('.chat-message-content');
  for (const div of contentDivs) {
    if (!div.innerHTML.trim()) {
      div.remove();
    }
  }
  session.pending.currentTextSegment = null;
  session.pending.lastRenderedLength = 0;
  chatMessage.appendChild(box);
  if (toolActivities.has(chatMessage)) {
    showToolActivity(chatMessage);
    updateToolActivityStatus(session, getString('thinking-card-title'));
  }

  session.pending.reasoningBox = box;
  session.pending.reasoningTextEl = reasoningText;
  const pending = session.pending;
  const node = doc.createTextNode('');
  reasoningText.appendChild(node);
  let buffer = '';
  let committed = 0;
  const commit = (text: string) => {
    if (session.pending !== pending || pending.reasoningTextEl !== reasoningText || !reasoningText.isConnected) return;
    node.appendData(text.slice(committed));
    committed = text.length;
    const details = box.querySelector('.tool-call-details') as HTMLElement | null;
    if (details) details.scrollTop = details.scrollHeight;
    maybeAutoScroll(session);
  };
  const renderer = createStreamRenderer(async (text, isCurrent) => {
    if (isCurrent()) commit(text);
  });
  reasoningRenders.set(box as HTMLElement, {
    update(text) {
      buffer += text;
      renderer.update(buffer);
    },
    finish() {
      // End/Stop are synchronous UI boundaries: append the last tail now.
      commit(buffer);
      renderer.dispose();
    },
    dispose: () => renderer.dispose(),
  });
}

const reasoningRenders = new WeakMap<HTMLElement, { update: (text: string) => void; finish: () => void; dispose: () => void }>();

function finishReasoningRender(session: Session): void {
  const box = session.pending.reasoningBox as HTMLElement | undefined;
  if (!box) return;
  reasoningRenders.get(box)?.finish();
  reasoningRenders.delete(box);
}

export function onReasoningDeltaV2(session: Session, text: string) {
  const box = session.pending.reasoningBox as HTMLElement | undefined;
  if (box) reasoningRenders.get(box)?.update(text);
}

export function onReasoningEndV2(session: Session, aborted?: boolean) {
  finishReasoningRender(session);
  const box = session.pending.reasoningBox as HTMLElement | undefined;
  if (!box) return;

  const summaryEl = box.querySelector('.tool-call-summary') as HTMLElement | null;
  if (summaryEl) summaryEl.textContent = getString(aborted ? 'thinking-card-stopped' : 'thinking-card-done');
  updateToolActivityStatus(session, getString(aborted ? 'thinking-card-stopped' : 'thinking-card-done'));

  // Preserve the reasoning card's existing end-of-segment behavior.
  const detailsPanel = box.querySelector('.tool-call-details');
  detailsPanel?.classList.remove('max-h-[32rem]', 'overflow-y-auto');
  detailsPanel?.classList.add('max-h-0', 'overflow-hidden');
  box.querySelector('.tool-call-chevron')?.classList.remove('rotate-180');

  session.pending.reasoningBox = undefined;
  session.pending.reasoningTextEl = undefined;
}

/**
 * Consume the fullStream from a ToolLoopAgent result, rendering text deltas
 * and tool-call / tool-result UI in the current chat message bubble.
 *
 * Text segments and tool cards are interleaved in stream order:
 *   text-segment-1 → tool-card-1 → text-segment-2 → tool-card-2 → ...
 */
export async function consumeAgentStream(
  session: Session,
  result: any,
  options?: { deferContextOverflow?: boolean }
): Promise<{ failed: boolean; error?: unknown; hadText: boolean; contextOverflowBeforeOutput: boolean }> {
  const pop = session.pending.messagePop as HTMLElement | undefined;
  if (!pop) return { failed: true, hadText: false, contextOverflowBeforeOutput: false };

  const chatMessage = pop.querySelector('.chat-message') as HTMLElement | null;
  if (!chatMessage) return { failed: true, hadText: false, contextOverflowBeforeOutput: false };

  const doc = pop.ownerDocument!;

  // Reuse the .chat-message-content created by onLLMStreamStartV2 for the
  // first text segment.  Clear the placeholder "Thinking..." on first content.
  let currentTextSegment = chatMessage.querySelector<HTMLElement>(':scope > .chat-message-content');
  let firstText = true;

  let textBuffer = '';
  let aborted = false;
  let streamFailure: unknown;
  let contextOverflowBeforeOutput = false;
  let fullMarkdownBuffer = ''; // accumulate raw markdown for copy
  const renderContext: MarkdownRenderContext = new Map();
  const streamPending = session.pending;
  function createTextRenderer() {
    return createStreamRenderer(async (text, isCurrent) => {
      if (!isCurrent() || session.pending !== streamPending || !chatMessage!.isConnected) return;
      const answer = readToolAnswer(text);
      if (!answer.text) return;
      const seg = ensureTextSegment();
      const pending = session.pending;
      const html = await renderMarkdown(answer.text, session.itemId, renderContext);
      if (!isCurrent() || session.pending !== pending || !seg.isConnected || pending.currentTextSegment !== seg) return;
      updateMarkdownContent(seg, html, attachMarkdownHandlers);
      answerSegmentMarkdown.set(seg, answer.text);
      updateToolActivityText(seg, answer.isFinal, answer.text);
      maybeAutoScroll(session);
    });
  }
  let textRenderer = createTextRenderer();

  function ensureTextSegment(): HTMLElement {
    if (!currentTextSegment) {
      currentTextSegment = doc.createElement('div');
      currentTextSegment.classList.add('chat-message-content');
      chatMessage!.appendChild(currentTextSegment);
      // New final-answer segment: reset override and length-pause so the
      // 6px rule applies fresh (a previous override was scoped to the
      // prior segment that had exceeded the viewport).
      session.pending.scrollUserOverride = false;
      session.pending.scrollLengthPaused = false;
    }
    // Entering text mode: clear tool-phase flag so the 6px rule evaluates.
    session.pending.inToolPhase = false;
    session.pending.currentTextSegment = currentTextSegment;
    return currentTextSegment;
  }

  // Render the accumulated text buffer into the current segment.
  // Does NOT clear the buffer — callers are responsible for resetting
  // between segments via startNewTextSegment().
  async function flushTextBuffer(): Promise<void> {
    if (!textBuffer) return;
    await textRenderer.flush(textBuffer);
  }

  function startNewTextSegment(): void {
    textRenderer.dispose();
    textRenderer = createTextRenderer();
    currentTextSegment = null;
    textBuffer = '';
    session.pending.currentTextSegment = null;
  }

  /** Mark tool phase active: always-follow scroll, bypass 6px rule. */
  function enterToolPhase(): void {
    session.pending.inToolPhase = true;
    session.pending.scrollLengthPaused = false;
  }

  try {
    for await (const part of result.fullStream) {
      if (session.pending.abortController?.signal.aborted || part.type === 'abort') {
        aborted = true;
        break;
      }

      switch (part.type) {
        case 'reasoning-start': {
          await flushTextBuffer();
          // If the current text segment is an empty placeholder, drop it so
          // the reasoning card is appended in true stream order and the next
          // text-delta creates a fresh segment after the reasoning card.
          if (currentTextSegment && !currentTextSegment.innerHTML.trim()) {
            currentTextSegment.remove();
          }
          startNewTextSegment();
          // Reasoning is interim content, not the final answer — treat like
          // tool phase (always follow) so the reasoning card stays in view.
          enterToolPhase();
          onReasoningStartV2(session);
          break;
        }
        case 'reasoning-delta': {
          onReasoningDeltaV2(session, part.text);
          break;
        }
        case 'reasoning-end': {
          onReasoningEndV2(session);
          break;
        }
        case 'text-delta': {
          // Text deltas mean we've left the tool phase. Keep the active
          // segment in sync before the scheduled render and auto-scroll.
          if (session.pending.inToolPhase) {
            session.pending.inToolPhase = false;
            session.pending.scrollLengthPaused = false;
          }
          if (firstText) {
            firstText = false;
            if (currentTextSegment) currentTextSegment.innerHTML = '';
          }
          if (!currentTextSegment) ensureTextSegment();
          if (!textBuffer && fullMarkdownBuffer && part.text) fullMarkdownBuffer += '\n\n';
          textBuffer += part.text; // AI SDK v6: field is `text`, not `textDelta`
          fullMarkdownBuffer += part.text;
          (pop as HTMLElement).dataset.markdown = fullMarkdownBuffer;
          textRenderer.update(textBuffer);
          break;
        }
        case 'tool-call':
          await flushTextBuffer();
          startNewTextSegment();
          enterToolPhase();
          // ask_user and translate render their own cards.
          if (part.toolName === 'translate') {
            updateToolActivityStatus(session, getString('tool-call-status-running'), part, true);
          } else if (part.toolName !== 'ask_user') {
            onToolCallStartV2(session, part);
          }
          break;
        case 'tool-result':
          enterToolPhase();
          if (part.toolName === 'translate') {
            await flushTextBuffer();
            startNewTextSegment();
          }
          // ask_user results are already shown by the Q&A cards
          if (part.toolName !== 'ask_user') {
            onToolCallEndV2(session, part);
          }
          break;
        case 'tool-error': {
          ztoolkit.log('[chatUI] agent stream tool error part:', part);
          enterToolPhase();
          const errMsg = part.error || 'Tool execution failed';
          const errEl = doc.createElement('span');
          errEl.classList.add('text-red-600', 'dark:text-red-400');
          errEl.textContent = errMsg;
          const box = session.pending.toolCallBoxes?.get(part.toolCallId);
          if (box) {
            updateToolCallBox(box, getString('tool-call-status-error'), errEl);
          } else {
            const errBox = ToolCallBox({
              doc,
              toolName: part.toolName || 'unknown',
              summary: getString('tool-call-status-error'),
              details: errEl,
            });
            chatMessage!.appendChild(errBox);
            showToolActivity(chatMessage!);
          }
          updateToolActivityStatus(session, getString('tool-call-status-error'), part);
          break;
        }
        case 'error': {
          await flushTextBuffer();
          ztoolkit.log('[chatUI] agent stream error part:', part);
          const errObj = (part as any)?.error ?? part;
          streamFailure = errObj;
          if (options?.deferContextOverflow && !fullMarkdownBuffer.trim() && isContextOverflowError(errObj)) {
            contextOverflowBeforeOutput = true;
            aborted = true;
            break;
          }
          const errMsg = buildErrorMessage(errObj);
          textRenderer.dispose();
          onLLMStreamErrorV2({ session, error: errMsg });
          aborted = true;
          break;
        }
      }

      // Text scrolls after the scheduled DOM render, not on every received token.
      if (part.type !== 'text-delta' && part.type !== 'reasoning-delta' && session.pending.shouldAutoScroll) {
        maybeAutoScroll(session);
      }
    }
  } catch (e: any) {
    await textRenderer.flush(textBuffer || undefined).catch(() => undefined);
    if (session.pending.abortController?.signal.aborted || e?.name === 'AbortError' || e?.name === 'AI_AbortError') {
      aborted = true;
    } else {
      ztoolkit.log('[chatUI] agent stream iteration failed:', e);
      streamFailure = e;
      if (options?.deferContextOverflow && !fullMarkdownBuffer.trim() && isContextOverflowError(e)) {
        contextOverflowBeforeOutput = true;
        aborted = true;
      } else {
        const errMsg = buildErrorMessage(e);
        textRenderer.dispose();
        onLLMStreamErrorV2({ session, error: errMsg });
        aborted = true;
      }
    }
  }

  if (contextOverflowBeforeOutput) {
    textRenderer.dispose();
    return { failed: true, error: streamFailure, hadText: false, contextOverflowBeforeOutput: true };
  }

  // Flush remaining text (skip if buffer is empty to avoid creating an empty segment)
  try {
    if (textBuffer) await flushTextBuffer();
  } finally {
    textRenderer.dispose();
  }

  // Collect raw markdown for copy/regenerate
  (pop as HTMLElement).dataset.markdown = stripToolAnswerMarker(fullMarkdownBuffer).trim();

  let agentUsage: any;
  aborted ||= !!session.pending.abortController?.signal.aborted;
  if (!aborted) {
    try {
      const response = await result.response;
      if (response?.messages && Array.isArray(response.messages)) {
        if (session.pending.userMessage) {
          session.conversationHistory.push(session.pending.userMessage);
        }
        if (session.pending.agentResumeMessages?.length) {
          session.conversationHistory.push(...session.pending.agentResumeMessages.map(withoutToolAnswerMarkers));
        }
        session.conversationHistory.push(...response.messages.map(withoutToolAnswerMarkers));
      }
      agentUsage = (response as any)?.usage;
      if (!agentUsage) {
        try {
          agentUsage = await (result as any).usage;
        } catch (e) {
          ztoolkit.log('[chatUI] agent usage fetch failed:', e);
        }
      }
      if (typeof agentUsage?.cachedInputTokens === 'number') {
        Zotero.debug(`[zaibar-cache] agent cachedInputTokens=${agentUsage.cachedInputTokens}`);
      }
    } catch (e) {
      ztoolkit.log('[chatUI] failed to get agent response messages:', e);
    }
  }

  onLLMStreamEndV2(session, agentUsage, aborted);
  return {
    failed: aborted,
    error: streamFailure,
    hadText: Boolean(fullMarkdownBuffer.trim()),
    contextOverflowBeforeOutput: false,
  };
}

export function onAgentAskUser(session: Session, payload: AskUserPayload) {
  Zotero.debug('[zaibar-chatui] onAgentAskUser questions=' + (payload.questions?.length || 0));
  const pop = session.pending.messagePop;
  if (!pop) {
    // Fallback if no message pop exists
    if (session.pending.userAnswerResolve) {
      session.pending.userAnswerResolve([]);
    }
    return;
  }

  const chatMessage = pop.querySelector('.chat-message') as HTMLElement | null;
  if (!chatMessage) {
    if (session.pending.userAnswerResolve) {
      session.pending.userAnswerResolve([]);
    }
    return;
  }

  const doc = pop.ownerDocument!;
  removeThinkingPlaceholder(chatMessage);
  endTextSegment(session);
  const questions = payload.questions || [];

  const wrapper = doc.createElement('div');
  wrapper.classList.add(
    'agent-ask-user',
    'rounded-xl',
    'border',
    'border-slate-200',
    'dark:border-zinc-700',
    'bg-slate-50',
    'dark:bg-zinc-800',
    'p-3',
    'my-2'
  );

  const state: Array<{ selected: Set<number>; customInput: string }> = questions.map(() => ({ selected: new Set(), customInput: '' }));

  questions.forEach((q, qIndex) => {
    const qWrapper = doc.createElement('div');
    qWrapper.classList.add('agent-ask-user-question', 'mb-3');

    const qTitle = doc.createElement('div');
    qTitle.classList.add('text-sm', 'font-medium', 'text-slate-800', 'dark:text-zinc-100', 'mb-2');
    qTitle.textContent = q.question;
    qWrapper.appendChild(qTitle);

    const options = q.options || [];
    const hasOptions = q.options !== null;
    const inputType = q.multiple ? 'checkbox' : 'radio';
    const groupName = `agent-ask-${session.id}-${qIndex}`;
    const customOptIndex = options.length; // virtual index for the custom input option
    let customAnswerInput: HTMLInputElement | undefined;

    options.forEach((option, optIndex) => {
      const label = doc.createElement('label');
      label.classList.add('flex', 'items-start', 'gap-2', 'text-sm', 'text-slate-700', 'dark:text-zinc-200', 'mb-2', 'cursor-pointer');

      const input = ztoolkit.UI.createElement(doc, 'input', { namespace: 'html' }) as HTMLInputElement;
      input.type = inputType;
      input.name = groupName;
      input.value = option.label;
      input.classList.add('mt-0.5', 'flex-shrink-0');
      input.addEventListener('change', () => {
        if (inputType === 'radio') {
          state[qIndex].selected.clear();
          state[qIndex].selected.add(optIndex);
          // clear custom input when a preset option is selected
          state[qIndex].customInput = '';
          if (customAnswerInput) customAnswerInput.value = '';
        } else {
          if (input.checked) {
            state[qIndex].selected.add(optIndex);
          } else {
            state[qIndex].selected.delete(optIndex);
          }
        }
      });

      label.appendChild(input);
      const optionText = doc.createElement('span');
      optionText.classList.add('flex', 'min-w-0', 'flex-col');
      const optionLabel = doc.createElement('span');
      optionLabel.classList.add('font-medium');
      optionLabel.textContent = option.label;
      optionText.appendChild(optionLabel);
      if (option.description) {
        const optionDescription = doc.createElement('span');
        optionDescription.classList.add('text-xs', 'text-slate-500', 'dark:text-zinc-400');
        optionDescription.textContent = option.description;
        optionText.appendChild(optionDescription);
      }
      label.appendChild(optionText);
      qWrapper.appendChild(label);
    });

    if (!hasOptions || q.isOther) {
      const customLabel = doc.createElement('label');
      customLabel.classList.add('flex', 'items-center', 'gap-2', 'text-sm', 'text-slate-700', 'dark:text-zinc-200', 'mb-1');

      let customSelector: HTMLInputElement | undefined;
      if (hasOptions) {
        customSelector = ztoolkit.UI.createElement(doc, 'input', { namespace: 'html' }) as HTMLInputElement;
        customSelector.type = inputType;
        customSelector.name = groupName;
        customSelector.value = '__custom__';
        customSelector.addEventListener('change', () => {
          if (inputType === 'radio') {
            state[qIndex].selected.clear();
            state[qIndex].selected.add(customOptIndex);
          } else if (customSelector!.checked) {
            state[qIndex].selected.add(customOptIndex);
          } else {
            state[qIndex].selected.delete(customOptIndex);
          }
        });
        customLabel.appendChild(customSelector);
      }

      const customInput = ztoolkit.UI.createElement(doc, 'input', { namespace: 'html' }) as HTMLInputElement;
      customAnswerInput = customInput;
      customInput.type = q.isSecret ? 'password' : 'text';
      customInput.classList.add(
        'flex-1',
        'px-2',
        'py-1',
        'text-sm',
        'rounded',
        'border',
        'border-slate-300',
        'dark:border-zinc-600',
        'bg-white',
        'dark:bg-zinc-900',
        'text-slate-800',
        'dark:text-zinc-100'
      );
      customInput.placeholder = getString(hasOptions ? 'tool-call-ask-user-custom-placeholder' : 'tool-call-ask-user-input-placeholder');

      customInput.addEventListener('focus', () => {
        if (customSelector && !customSelector.checked) {
          customSelector.checked = true;
          customSelector.dispatchEvent(new Event('change'));
        }
      });
      customInput.addEventListener('input', () => {
        state[qIndex].customInput = customInput.value;
      });

      customLabel.appendChild(customInput);
      qWrapper.appendChild(customLabel);
    }

    wrapper.appendChild(qWrapper);
  });

  const submitBtn = ztoolkit.UI.createElement(doc, 'button', { namespace: 'html' }) as HTMLButtonElement;
  submitBtn.textContent = getString('tool-call-ask-user-submit');
  submitBtn.classList.add(
    'px-3',
    'py-1.5',
    'text-sm',
    'font-medium',
    'rounded-lg',
    'bg-rose-500',
    'text-white',
    'hover:bg-rose-600',
    'transition-colors'
  );

  let onAbort: (() => void) | undefined;
  const abortSignal = session.pending.abortController?.signal;

  submitBtn.addEventListener('click', () => {
    if (onAbort && abortSignal) {
      abortSignal.removeEventListener('abort', onAbort);
    }

    const answers = questions.map((q, i) => {
      const options = q.options || [];
      const selectedIndices = Array.from(state[i].selected).sort((a, b) => a - b);
      const selectedOptions = selectedIndices.filter((idx) => idx < options.length).map((idx) => options[idx].label);
      const hasCustom = q.options === null || (q.isOther && selectedIndices.includes(options.length));
      return {
        question: q.question,
        selectedOptions,
        customInput: hasCustom && state[i].customInput ? state[i].customInput : undefined,
      };
    });

    try {
      // Replace question controls with a collapsible Q&A result card
      const details = doc.createElement('div');
      details.classList.add('flex', 'flex-col', 'gap-3');

      answers.forEach((a, i) => {
        const block = doc.createElement('div');
        block.classList.add('flex', 'flex-col', 'gap-2');
        if (i < answers.length - 1) {
          block.classList.add('border-b', 'border-slate-200', 'dark:border-zinc-700', 'pb-3');
        }

        const questionRow = doc.createElement('div');
        questionRow.classList.add('flex', 'items-center', 'gap-2');
        const qIcon = ztoolkit.UI.createElement(
          doc,
          'span',
          IconView({ iconMarkup: Icons.CircleQuestion, sizeRem: 0.9, extraClasses: ['text-rose-500', 'flex-shrink-0'] })
        );
        questionRow.appendChild(qIcon);
        const qText = doc.createElement('div');
        qText.classList.add('text-xs', 'font-medium', 'text-slate-700', 'dark:text-zinc-200');
        qText.textContent = a.question;
        questionRow.appendChild(qText);
        block.appendChild(questionRow);

        const answerRow = doc.createElement('div');
        answerRow.classList.add('flex', 'items-center', 'gap-2');
        const aIcon = ztoolkit.UI.createElement(
          doc,
          'span',
          IconView({ iconMarkup: Icons.MessageSquare, sizeRem: 0.9, extraClasses: ['text-emerald-500', 'flex-shrink-0'] })
        );
        answerRow.appendChild(aIcon);
        const aText = doc.createElement('div');
        aText.classList.add('text-xs', 'text-slate-600', 'dark:text-zinc-300');
        const selected = a.selectedOptions?.length ? a.selectedOptions.join(', ') : '(none)';
        const custom = a.customInput ? ` — ${a.customInput}` : '';
        aText.textContent = `${selected}${custom}`;
        answerRow.appendChild(aText);
        block.appendChild(answerRow);

        details.appendChild(block);
      });

      const resultBox = ToolCallBox({
        doc,
        toolName: 'ask_user',
        summary: getString('tool-call-status-done'),
        details,
        isExpanded: false,
      });

      wrapper.parentNode?.replaceChild(resultBox, wrapper);
      updateToolActivityStatus(session, getString('tool-call-status-done'));
    } catch (e: any) {
      Zotero.debug('[zaibar-chatui] ask_user submit failed: ' + (e?.message || e));
      ztoolkit.log('[chatUI] ask_user submit failed:', e);
    }

    if (session.pending.userAnswerResolve) {
      session.pending.userAnswerResolve(answers);
      session.pending.userAnswerResolve = undefined;
      session.pending.userAnswerReject = undefined;
    }
  });

  const btnRow = doc.createElement('div');
  btnRow.classList.add('flex', 'justify-end');
  btnRow.appendChild(submitBtn);
  wrapper.appendChild(btnRow);

  chatMessage.appendChild(wrapper);
  showToolActivity(chatMessage);
  updateToolActivityStatus(session, getString('tool-call-status-pending'));

  if (abortSignal) {
    onAbort = () => {
      abortSignal.removeEventListener('abort', onAbort!);
      if (session.pending.userAnswerReject) {
        session.pending.userAnswerReject(new DOMException('Aborted', 'AbortError'));
        session.pending.userAnswerResolve = undefined;
        session.pending.userAnswerReject = undefined;
      }
      wrapper.remove();
      updateSectionInputArea(session.id, false);
    };
    if (abortSignal.aborted) {
      onAbort();
      return;
    }
    abortSignal.addEventListener('abort', onAbort);
  }

  maybeAutoScroll(session);
}
