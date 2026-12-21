import type {
  AskUserPartData,
  ChatMessageSnapshot,
  CompactToolDetails,
  CompactToolDisplayOutput,
  PartIdentityMeta,
  TranslationPartData,
} from '../types/chatUIMessage';
import type { Answer, Question, TranslationData } from '../ui/chat/contract';
import { readToolAnswer, stripToolAnswerMarker } from './toolAnswer';

export type TranslateFn = (key: any, opts?: any) => string;

export interface TextPresentationItem {
  kind: 'text';
  key: string;
  text: string;
  commentary: boolean;
  pending: boolean;
  isFinal: boolean;
  streaming: boolean;
}

export interface ReasoningPresentationItem {
  kind: 'reasoning';
  key: string;
  summary: string;
  text: string;
  streaming: boolean;
  aborted: boolean;
  durationMs?: number;
}

export interface ToolPresentationItem {
  kind: 'tool';
  key: string;
  toolCallId: string;
  toolName: string;
  summary: string;
  details: CompactToolDetails;
  state: string;
  running: boolean;
  isError: boolean;
  defaultExpanded: boolean;
}

export interface AskPresentationItem {
  kind: 'ask';
  key: string;
  requestId: string;
  questions: Question[];
}

export interface ResolvedAskPresentationItem {
  kind: 'resolved-ask';
  key: string;
  summary: string;
  answers: Answer[];
}

export interface TranslationPresentationItem {
  kind: 'translation';
  key: string;
  data: TranslationData;
  isToolTranslation: boolean;
  final: boolean;
  markdown?: string;
}

export interface FilePresentationItem {
  kind: 'file';
  key: string;
  mediaType: string;
  url: string;
  filename?: string;
}

export type PresentationItem =
  | TextPresentationItem
  | ReasoningPresentationItem
  | ToolPresentationItem
  | AskPresentationItem
  | ResolvedAskPresentationItem
  | TranslationPresentationItem
  | FilePresentationItem;

export interface PresentationSource {
  key: string;
  kind: 'url' | 'document';
  sourceId: string;
  title: string;
  url?: string;
  filename?: string;
  mediaType?: string;
}

export interface DerivedMessagePresentation {
  activityItems: PresentationItem[];
  visibleItems: PresentationItem[];
  sources: PresentationSource[];
  hasActivity: boolean;
  hasFinalAnswer: boolean;
  activityStatus: string;
  answerMarkdown: string;
  historyMarkdown: string;
  inToolPhase: boolean;
}

export function isCompactToolDisplayOutput(value: unknown): value is CompactToolDisplayOutput {
  return Boolean(value && typeof value === 'object' && (value as any).__zaibarDisplay === true);
}

function isToolPartType(part: any): boolean {
  if (!part || typeof part.type !== 'string') return false;
  return part.type === 'dynamic-tool' || part.type.startsWith('tool-');
}

function toolPartName(part: any): string {
  if (part.type === 'dynamic-tool') return String(part.toolName || 'tool');
  if (typeof part.type === 'string' && part.type.startsWith('tool-')) return part.type.slice(5);
  return String(part.toolName || 'tool');
}

function isSafeExternalUrl(url: unknown): url is string {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return Boolean(parsed.hostname) && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

function formatReasoningSummary(meta: PartIdentityMeta | undefined, streaming: boolean, t: TranslateFn): string {
  if (streaming) return t('thinking-card-title');
  if (meta?.aborted) return t('thinking-card-stopped');
  const base = t('thinking-card-done');
  if (typeof meta?.startedAt === 'number' && typeof meta?.endedAt === 'number') {
    const seconds = (meta.endedAt - meta.startedAt) / 1000;
    if (seconds >= 1) {
      return `${base} · ${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
    }
  }
  return base;
}

function formatFallbackToolInput(input: unknown, meta?: PartIdentityMeta): CompactToolDetails {
  if (meta?.inputPayloadRef) {
    return {
      kind: 'deferred-text',
      payloadRef: meta.inputPayloadRef,
      preview: meta.inputPreview ?? '',
      length: meta.inputPreview?.length ?? 0,
    };
  }
  if (meta?.inputPreview !== undefined) return meta.inputPreview;
  if (input === undefined) return '';
  if (typeof input === 'string') return input;
  try {
    return JSON.stringify(input, null, 2) ?? '';
  } catch {
    return String(input);
  }
}

function buildToolItem(part: any, meta: PartIdentityMeta | undefined, index: number, t: TranslateFn): ToolPresentationItem | undefined {
  const toolName = toolPartName(part);
  const toolCallId = String(part.toolCallId || `tool-${index}`);
  const key = meta?.key || `tool:${toolCallId}`;

  // Dedicated cards own `ask_user` (via data-ask-user) and successful `translate` (via data-translation).
  if (toolName === 'ask_user') return undefined;
  const output = part.output;
  if (isCompactToolDisplayOutput(output) && output.hideGenericCard) return undefined;
  if (toolName === 'translate' && part.state !== 'output-error' && part.state !== 'output-denied') {
    return undefined;
  }

  const state = String(part.state || 'input-available');
  const running = state === 'input-streaming' || state === 'input-available' || state === 'approval-requested';
  const isError = state === 'output-error' || state === 'output-denied' || (isCompactToolDisplayOutput(output) && !!output.isError);

  let summary: string;
  let details: CompactToolDetails;

  if (state === 'input-streaming' || state === 'input-available') {
    summary = t('tool-call-status-running');
    details = formatFallbackToolInput(part.input, meta);
  } else if (state === 'approval-requested') {
    summary = t('tool-call-status-pending');
    details = formatFallbackToolInput(part.input, meta);
  } else if (state === 'output-denied') {
    summary = t('tool-call-status-error');
    details = { kind: 'error', message: t('thinking-card-stopped') };
  } else if (state === 'output-error') {
    summary = t('tool-call-status-error');
    details = { kind: 'error', message: String(part.errorText || 'Tool execution failed') };
  } else if (isCompactToolDisplayOutput(output)) {
    summary = output.summary;
    details = output.details;
  } else if (output && typeof output === 'object' && 'error' in output) {
    summary = t('tool-call-status-error');
    details = { kind: 'error', message: JSON.stringify(output, null, 2) };
  } else {
    summary = t('tool-call-status-done');
    details = typeof output === 'string' ? output : (JSON.stringify(output, null, 2) ?? '');
  }

  return {
    kind: 'tool',
    key,
    toolCallId,
    toolName,
    summary,
    details,
    state,
    running,
    isError,
    defaultExpanded: toolName === 'capture_page',
  };
}

function findLastIndex<T>(list: readonly T[], predicate: (item: T) => boolean): number {
  for (let i = list.length - 1; i >= 0; i--) {
    if (predicate(list[i])) return i;
  }
  return -1;
}

/**
 * Pure presentation derivation from an immutable `ChatMessageSnapshot`.
 * Drives Svelte 5 `$derived` rendering and host copy/history/preview extraction
 * from one single source of truth — zero mutable StreamBlock arrays.
 */
export function deriveMessagePresentation(snapshot: ChatMessageSnapshot, t: TranslateFn): DerivedMessagePresentation {
  const parts = snapshot.message.parts as any[];
  const partMeta = snapshot.partMeta;
  const rawItems: PresentationItem[] = [];
  const sources: PresentationSource[] = [];
  const seenSourceKeys = new Set<string>();
  let standaloneTranslation: TranslationPresentationItem | undefined;
  let lastToolTranslation: TranslationPresentationItem | undefined;

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || typeof part !== 'object') continue;
    const meta = partMeta[i];
    if (meta?.superseded) continue;

    if (part.type === 'step-start') continue;

    if (part.type === 'text') {
      const rawText = typeof part.text === 'string' ? part.text : '';
      const parsed = readToolAnswer(rawText);
      const text = parsed.text;
      if (!text && rawText) continue;
      if (!text.trim() && part.state !== 'streaming') continue;
      const commentary = meta?.phase === 'commentary';
      const isFinal = !commentary && (meta?.phase === 'final_answer' || parsed.isFinal);
      rawItems.push({
        kind: 'text',
        key: meta?.key || `text:${i}`,
        text,
        commentary,
        pending: false,
        isFinal,
        streaming: part.state === 'streaming',
      });
      continue;
    }

    if (part.type === 'reasoning') {
      const streaming = part.state === 'streaming' && !snapshot.complete;
      const key = meta?.key || (part.id ? `reasoning:${part.id}` : `reasoning:${i}`);
      rawItems.push({
        kind: 'reasoning',
        key,
        summary: formatReasoningSummary(meta, streaming, t),
        text: typeof part.text === 'string' ? part.text : '',
        streaming,
        aborted: Boolean(meta?.aborted),
        durationMs: typeof meta?.startedAt === 'number' && typeof meta?.endedAt === 'number' ? Math.max(0, meta.endedAt - meta.startedAt) : undefined,
      });
      continue;
    }

    if (isToolPartType(part)) {
      const item = buildToolItem(part, meta, i, t);
      if (item) rawItems.push(item);
      continue;
    }

    if (part.type === 'data-ask-user') {
      const data = part.data as AskUserPartData | undefined;
      if (!data || data.status === 'cancelled') continue;
      const key = meta?.key || (part.id ? `ask:${part.id}` : `ask:${data.requestId}`);
      if (data.status === 'pending') {
        rawItems.push({
          kind: 'ask',
          key,
          requestId: data.requestId,
          questions: data.questions,
        });
      } else if (data.status === 'answered') {
        rawItems.push({
          kind: 'resolved-ask',
          key,
          summary: data.summary || t('tool-call-status-done'),
          answers: data.answers ?? [],
        });
      }
      continue;
    }

    if (part.type === 'data-translation') {
      const data = part.data as TranslationPartData | undefined;
      if (!data || data.cleared) continue;
      if (!data.data.textType && !data.data.translatedText) continue;
      const key = meta?.key || (part.id ? `translation:${part.id}` : `translation:${i}`);
      const item: TranslationPresentationItem = {
        kind: 'translation',
        key,
        data: data.data,
        isToolTranslation: Boolean(data.isToolTranslation),
        final: Boolean(data.final),
        markdown: data.markdown,
      };
      if (item.isToolTranslation) {
        lastToolTranslation = item;
        rawItems.push(item);
      } else {
        standaloneTranslation = item;
        rawItems.push(item);
      }
      continue;
    }

    if (part.type === 'source-url') {
      if (!isSafeExternalUrl(part.url)) continue;
      const canonical = part.url.trim();
      const dedupKey = `url:${canonical}`;
      if (seenSourceKeys.has(dedupKey)) continue;
      seenSourceKeys.add(dedupKey);
      const sourceId = String(part.sourceId || canonical);
      sources.push({
        key: meta?.key || `source-url:${sourceId}`,
        kind: 'url',
        sourceId,
        url: canonical,
        title: (typeof part.title === 'string' && part.title.trim()) || canonical,
      });
      continue;
    }

    if (part.type === 'source-document') {
      const title = (typeof part.title === 'string' && part.title.trim()) || (typeof part.filename === 'string' && part.filename.trim()) || '';
      if (!title) continue;
      const sourceId = String(part.sourceId || `${part.filename ?? ''}:${title}`);
      const dedupKey = `doc:${sourceId}:${title}`;
      if (seenSourceKeys.has(dedupKey)) continue;
      seenSourceKeys.add(dedupKey);
      sources.push({
        key: meta?.key || `source-doc:${sourceId}`,
        kind: 'document',
        sourceId,
        title,
        filename: typeof part.filename === 'string' ? part.filename : undefined,
        mediaType: typeof part.mediaType === 'string' ? part.mediaType : undefined,
      });
      continue;
    }

    if (part.type === 'file' && typeof part.url === 'string' && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(part.url)) {
      rawItems.push({
        kind: 'file',
        key: meta?.key || `file:${i}`,
        mediaType: String(part.mediaType || 'image/png'),
        url: part.url,
        filename: typeof part.filename === 'string' ? part.filename : undefined,
      });
    }
  }

  // Standalone translation replaces any transient text items while keeping reasoning visible.
  const items = standaloneTranslation ? rawItems.filter((item) => item.kind !== 'text') : rawItems;

  // Determine whether an activity group exists (matches existing UI semantics:
  // tools, ask_user, resolved-ask, or tool-translation create an activity group;
  // standalone reasoning without tools stays outside ToolActivity).
  const lastToolIndex = findLastIndex(
    items,
    (item) => item.kind === 'tool' || item.kind === 'ask' || item.kind === 'resolved-ask' || (item.kind === 'translation' && item.isToolTranslation)
  );
  const hasActivity = lastToolIndex >= 0;

  if (!hasActivity) {
    const visibleText = items
      .filter((item): item is TextPresentationItem => item.kind === 'text' && !item.commentary)
      .map((item) => stripToolAnswerMarker(item.text).trim())
      .filter(Boolean)
      .join('\n\n');
    const answerMarkdown = standaloneTranslation
      ? (standaloneTranslation.markdown || standaloneTranslation.data.translatedText || '').trim()
      : visibleText;
    const inToolPhase = items.some((item) => item.kind === 'reasoning' && item.streaming);
    return {
      activityItems: [],
      visibleItems: items,
      sources,
      hasActivity: false,
      hasFinalAnswer: snapshot.complete || Boolean(answerMarkdown),
      activityStatus: '',
      answerMarkdown,
      historyMarkdown: answerMarkdown,
      inToolPhase,
    };
  }

  // Activity group is present: partition items deterministically.
  const lastReasoningIndex = findLastIndex(items, (item) => item.kind === 'reasoning');
  const firstExplicitFinalAfterTools = items.findIndex(
    (item, idx) => idx > lastToolIndex && item.kind === 'text' && item.isFinal && Boolean(item.text.trim())
  );
  const hasExplicitFinal = firstExplicitFinalAfterTools >= 0;
  const hasFinalAnswer = hasExplicitFinal || snapshot.complete;

  const activityItems: PresentationItem[] = [];
  const visibleItems: PresentationItem[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind === 'tool' || item.kind === 'reasoning' || item.kind === 'ask' || item.kind === 'resolved-ask') {
      activityItems.push(item);
      continue;
    }
    if (item.kind === 'translation' || item.kind === 'file') {
      visibleItems.push(item);
      continue;
    }
    // Text item:
    if (item.commentary || i < lastToolIndex) {
      activityItems.push(item);
      continue;
    }
    if (hasExplicitFinal && i < firstExplicitFinalAfterTools) {
      activityItems.push(item);
      continue;
    }
    if (!hasFinalAnswer && i < lastReasoningIndex) {
      activityItems.push(item);
      continue;
    }
    const pending = !hasFinalAnswer && !item.isFinal;
    visibleItems.push(pending ? { ...item, pending: true } : item);
  }

  const effectiveHasActivity = activityItems.length > 0;

  // Derive live activity status when collapsed while still awaiting final answer.
  let activityStatus = '';
  if (effectiveHasActivity && !hasFinalAnswer && !snapshot.complete) {
    const runningTool = [...activityItems].reverse().find((item): item is ToolPresentationItem => item.kind === 'tool' && item.running);
    const pendingAsk = activityItems.some((item) => item.kind === 'ask');
    const streamingReasoning = activityItems.some((item) => item.kind === 'reasoning' && item.streaming);
    const hasPendingText = visibleItems.some((item) => item.kind === 'text' && item.pending && Boolean(item.text.trim()));

    if (snapshot.transientStatus) {
      activityStatus = snapshot.transientStatus;
    } else if (pendingAsk) {
      activityStatus = t('tool-call-status-pending');
    } else if (runningTool) {
      activityStatus = `${runningTool.toolName} · ${t('tool-call-status-running')}`;
    } else if (streamingReasoning) {
      activityStatus = t('thinking-card-title');
    } else if (hasPendingText) {
      activityStatus = t('chat-tool-activity-commentary');
    } else {
      const lastActivity = activityItems.at(-1);
      if (lastActivity?.kind === 'tool') {
        const statusLabel = lastActivity.isError ? t('tool-call-status-error') : t('tool-call-status-done');
        activityStatus = `${lastActivity.toolName} · ${statusLabel}`;
      } else if (lastActivity?.kind === 'reasoning') {
        activityStatus = lastActivity.summary;
      } else if (lastActivity?.kind === 'resolved-ask') {
        activityStatus = t('tool-call-status-done');
      }
    }
  }

  const visibleAnswer = visibleItems
    .filter((item): item is TextPresentationItem => item.kind === 'text' && !item.commentary)
    .map((item) => stripToolAnswerMarker(item.text).trim())
    .filter(Boolean)
    .join('\n\n');

  const answerMarkdown = standaloneTranslation
    ? (standaloneTranslation.markdown || standaloneTranslation.data.translatedText || '').trim()
    : visibleAnswer || (lastToolTranslation?.markdown || lastToolTranslation?.data.translatedText || '').trim();

  const hasExplicitPhaseBoundary = hasExplicitFinal || items.some((item) => item.kind === 'text' && item.commentary);
  const unphasedText = items
    .filter((item): item is TextPresentationItem => item.kind === 'text' && !item.commentary)
    .map((item) => stripToolAnswerMarker(item.text))
    .filter((text) => Boolean(text.trim()))
    .join('\n\n');
  const historyMarkdown = standaloneTranslation || hasExplicitPhaseBoundary ? answerMarkdown : unphasedText || answerMarkdown;

  const lastItem = items.at(-1);
  const inToolPhase =
    !hasFinalAnswer &&
    (activityItems.some((item) => (item.kind === 'tool' && item.running) || item.kind === 'ask' || (item.kind === 'reasoning' && item.streaming)) ||
      (lastItem !== undefined && lastItem.kind !== 'text'));

  return {
    activityItems,
    visibleItems,
    sources,
    hasActivity: effectiveHasActivity,
    hasFinalAnswer,
    activityStatus,
    answerMarkdown,
    historyMarkdown,
    inToolPhase,
  };
}
