import { readUIMessageStream, toUIMessageStream, type UIMessageChunk, type TextStreamPart, type ToolSet } from 'ai';
import type {
  AskUserPartData,
  ChatBackendKind,
  ChatMessageMetadata,
  ChatMessageSnapshot,
  ChatUIMessage,
  ChatUIMessageChunk,
  CompactToolDetails,
  CompactToolDisplayOutput,
  StreamAnnotation,
  ProgressPartData,
  TextPartPhase,
  TranslationPartData,
} from '../types/chatUIMessage';
import type { Answer, Question, ReplyUsage, TranslationData } from '../ui/chat/contract';
import { deriveMessagePresentation, isCompactToolDisplayOutput, type TranslateFn } from '../utils/chatMessagePresentation';
import { sdkTimeoutError } from './llm/errors';
import { createInitialSnapshot, messageMetadata } from './chatStreamStore';
import { getString } from '../utils/locale';
import { normalizePartOfSpeech } from '../utils/translation';
import { formatFigureIndexForUI } from '../utils/toolCardDisplay';

const INLINE_TEXT_LIMIT = 2048;
const MAX_PAYLOAD_ENTRIES = 256;
const MAX_PAYLOAD_TOTAL_CHARS = 16 * 1024 * 1024;
const DEFAULT_COALESCE_MS = 16;
const MAX_COALESCE_MS = 48;
const MAX_COALESCED_CHARS = 4096;

/**
 * Bounded host-side LRU store for heavy tool outputs (> 2 KiB text, base64 PDF
 * captures) so AI SDK 7's `readUIMessageStream` never repeatedly `structuredClone`s
 * large strings on every subsequent text delta.
 */
export class DisplayPayloadStore {
  private readonly entries = new Map<string, string>();
  private totalChars = 0;

  constructor(
    private readonly maxEntries = MAX_PAYLOAD_ENTRIES,
    private readonly maxTotalChars = MAX_PAYLOAD_TOTAL_CHARS
  ) {}

  put(key: string, value: string): string {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.totalChars -= existing.length;
      this.entries.delete(key);
    }
    this.entries.set(key, value);
    this.totalChars += value.length;
    this.evict();
    return key;
  }

  get(key: string): string | undefined {
    const value = this.entries.get(key);
    if (value === undefined) return undefined;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  deleteByPrefix(prefix: string): void {
    for (const [key, value] of Array.from(this.entries.entries())) {
      if (key.startsWith(prefix)) {
        this.totalChars -= value.length;
        this.entries.delete(key);
      }
    }
  }

  clear(): void {
    this.entries.clear();
    this.totalChars = 0;
  }

  get size(): number {
    return this.entries.size;
  }

  private evict(): void {
    while (this.entries.size > this.maxEntries || (this.totalChars > this.maxTotalChars && this.entries.size > 1)) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const val = this.entries.get(oldest)!;
      this.totalChars -= val.length;
      this.entries.delete(oldest);
    }
  }
}

export const sharedDisplayPayloadStore = new DisplayPayloadStore();

export interface PendingAskEntry {
  requestId: string;
  sessionId: string;
  turnRequestId: number;
  questions: Question[];
  resolve: (answers: Answer[]) => void;
  reject: (reason?: any) => void;
  onSettled?: (status: 'answered' | 'cancelled', maskedAnswers?: Answer[], summary?: string) => void;
}

/**
 * Host-owned ask_user handler registry. Message snapshots carry ONLY serializable
 * `requestId` + `questions` — never callbacks, Promises, or Session objects.
 */
export class AskUserRegistry {
  private readonly pending = new Map<string, PendingAskEntry>();
  private sequence = 0;

  register(params: {
    sessionId: string;
    turnRequestId: number;
    questions: Question[];
    signal?: AbortSignal;
    onSettled?: (status: 'answered' | 'cancelled', maskedAnswers?: Answer[], summary?: string) => void;
  }): { requestId: string; promise: Promise<Answer[]>; cancel: () => void } {
    const requestId = `ask-${++this.sequence}-${Date.now().toString(36)}`;
    const onAbort = () => this.cancel(requestId);
    const promise = new Promise<Answer[]>((resolve, reject) => {
      this.pending.set(requestId, {
        requestId,
        sessionId: params.sessionId,
        turnRequestId: params.turnRequestId,
        questions: params.questions,
        resolve,
        reject,
        onSettled(status, answers, summary) {
          params.signal?.removeEventListener('abort', onAbort);
          params.onSettled?.(status, answers, summary);
        },
      });
    });
    if (params.signal?.aborted) {
      this.cancel(requestId);
    } else {
      params.signal?.addEventListener('abort', onAbort, { once: true });
    }
    return { requestId, promise, cancel: () => this.cancel(requestId) };
  }

  submit(requestId: string, answers: Answer[]): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    this.pending.delete(requestId);
    const masked = answers.map((answer, index) =>
      entry.questions[index]?.isSecret && answer.customInput ? { ...answer, customInput: '••••' } : answer
    );
    const summary = safeLocale('tool-call-status-done', 'Done');
    try {
      entry.onSettled?.('answered', masked, summary);
    } finally {
      entry.resolve(answers);
    }
    return true;
  }

  cancel(requestId: string): boolean {
    const entry = this.pending.get(requestId);
    if (!entry) return false;
    this.pending.delete(requestId);
    try {
      entry.onSettled?.('cancelled');
    } finally {
      entry.reject(new DOMException('Cancelled', 'AbortError'));
    }
    return true;
  }

  cancelForSession(sessionId: string, turnRequestId?: number): void {
    for (const entry of Array.from(this.pending.values())) {
      if (entry.sessionId !== sessionId) continue;
      if (turnRequestId !== undefined && entry.turnRequestId !== turnRequestId) continue;
      this.cancel(entry.requestId);
    }
  }

  has(requestId: string): boolean {
    return this.pending.has(requestId);
  }
}

export const sharedAskUserRegistry = new AskUserRegistry();

export function safeLocale(key: string, fallback?: string): string {
  try {
    const value = getString(key as any);
    if (value && value !== key) return value;
  } catch {
    // Headless Node tests may not initialize Zotero localization.
  }
  return fallback ?? key;
}

export function toTranslationData(output: any): TranslationData {
  const validOtherMeanings: Array<{ pos: string; translatedText: string[] }> = Array.isArray(output?.otherMeanings)
    ? output.otherMeanings
        .map((meaning: any) => ({
          pos: normalizePartOfSpeech(meaning?.pos),
          translatedText: Array.isArray(meaning?.translatedText)
            ? meaning.translatedText.filter((text: any) => typeof text === 'string' && Boolean(text.trim()))
            : [],
        }))
        .filter((meaning: any): meaning is { pos: string; translatedText: string[] } => Boolean(meaning.pos && meaning.translatedText.length > 0))
    : [];
  return {
    textType: output?.textType,
    originalText: output?.originalText,
    translatedText: output?.translatedText,
    pronunciation: output?.pronunciation,
    fullForm: output?.fullForm,
    explanation: output?.explanation,
    pos: normalizePartOfSpeech(output?.pos),
    otherMeanings: validOtherMeanings,
    examples: Array.isArray(output?.examples) ? output.examples.filter((x: unknown) => typeof x === 'string') : [],
  };
}

function storeTextIfLarge(text: string, payloadStore: DisplayPayloadStore, key: string): CompactToolDetails {
  if (text.length <= INLINE_TEXT_LIMIT) return text;
  const payloadRef = payloadStore.put(key, text);
  return {
    kind: 'deferred-text',
    payloadRef,
    preview: text.slice(0, 240) + '…',
    length: text.length,
  };
}

function buildCompactGrepDetails(input: any, output: any, payloadStore: DisplayPayloadStore, key: string): CompactToolDetails {
  const paramItems: string[] = [];
  if (typeof input?.pattern === 'string' && input.pattern) paramItems.push(`pattern: ${input.pattern}`);
  if (input?.useRegex) paramItems.push('regex: true');
  if (input?.maxResults != null) paramItems.push(`max: ${input.maxResults}`);
  if (input?.itemId != null) paramItems.push(`itemId: ${input.itemId}`);
  const excerpts = Array.isArray(output?.excerpts) ? output.excerpts : [];
  const lines: string[] = [];
  for (const m of excerpts) {
    const lineNo = m?.line != null ? `${m.line}` : '?';
    const pageStr = m?.page != null ? `(P${m.page})` : '';
    const source = m?.attachmentId ? `${m.attachmentTitle} (#${m.attachmentId}) · ` : '';
    lines.push(`${source}${lineNo}${pageStr}| ${m?.excerpt ?? ''}`);
  }
  const unavailable = (output?.unreadableAttachments ?? []).map((entry: any) => `${entry.attachmentTitle} (#${entry.attachmentId}): ${entry.error}`);
  const fullResults = [...(lines.length ? lines : ['(no matches)']), ...unavailable].join('\n');
  if (fullResults.length > INLINE_TEXT_LIMIT) {
    return {
      kind: 'grep',
      params: paramItems,
      payloadRef: payloadStore.put(key, fullResults),
    };
  }
  return { kind: 'grep', params: paramItems, results: fullResults };
}

/**
 * Format a tool output into a compact, `structuredClone`-cheap display payload
 * without mutating the original tool output received by the model.
 */
export function compactToolOutputForUI(params: {
  toolName: string;
  input?: any;
  output: unknown;
  payloadStore: DisplayPayloadStore;
  payloadKey: string;
}): CompactToolDisplayOutput {
  const { toolName, input, output, payloadStore, payloadKey } = params;
  if (isCompactToolDisplayOutput(output)) return output;

  const doneLabel = safeLocale('tool-call-status-done', 'Done');
  const errorLabel = safeLocale('tool-call-status-error', 'Error');
  const hasError = Boolean(output && typeof output === 'object' && 'error' in (output as any));

  const display = (
    details: CompactToolDetails,
    summary = doneLabel,
    flags?: Pick<CompactToolDisplayOutput, 'hideGenericCard' | 'isError'>
  ): CompactToolDisplayOutput => ({ __zaibarDisplay: true, toolName, summary, details, ...flags });

  if (toolName === 'translate' && output && typeof output === 'object' && !hasError)
    return display(String((output as any).translatedText ?? ''), doneLabel, { hideGenericCard: true });
  if (toolName === 'ask_user') return display('', doneLabel, { hideGenericCard: true });

  if (toolName === 'grep' && output && typeof output === 'object' && !hasError) {
    const obj = output as any;
    const excerpts = Array.isArray(obj.excerpts) ? obj.excerpts : [];
    const matchCount = typeof obj.matches === 'number' ? obj.matches : excerpts.length;
    const patternStr = typeof input?.pattern === 'string' && input.pattern ? `“${input.pattern}”` : '';
    const summary = `${doneLabel} · ${matchCount} ${matchCount === 1 ? 'match' : 'matches'}${patternStr ? ' · ' + patternStr : ''}`;
    return display(buildCompactGrepDetails(input, obj, payloadStore, payloadKey), summary);
  }

  const obj = output && typeof output === 'object' ? (output as Record<string, any>) : undefined;
  const text = (value: string, summary = doneLabel) => display(storeTextIfLarge(value, payloadStore, payloadKey), summary);
  if (toolName === 'tree' && typeof obj?.tree === 'string') return text(obj.tree);
  if (toolName === 'search_papers' && obj && Array.isArray(obj.candidates)) {
    const confidence = obj.highConfidence ? 'high confidence' : obj.requiresConfirmation ? 'confirmation required' : 'no DOI found';
    return text(JSON.stringify(obj, null, 2), `${doneLabel} · ${obj.candidates.length} candidates · ${confidence}`);
  }
  if (toolName === 'add_paper' && obj?.status === 'added') {
    const status = obj.fullTextDownloaded ? 'full text downloaded' : 'no full-text attachment';
    return text(JSON.stringify(obj, null, 2), `${doneLabel} · ${status}`);
  }

  if (!hasError && toolName === 'get_figure' && Array.isArray(obj?.images)) {
    const pages = obj.images.map((img: any, i: number) => ({
      pageNumber: img.pageNumber,
      payloadRef: payloadStore.put(payloadKey + ':' + i, img.dataUrl),
      ...(typeof img.width === 'number' && img.width > 0 ? { width: img.width } : {}),
      ...(typeof img.height === 'number' && img.height > 0 ? { height: img.height } : {}),
    }));
    return display(
      { kind: 'figures', pages, attachmentId: obj.attachmentId, caption: obj.caption, title: obj.title },
      'Fig. ' + obj.figureNumber + ' · p. ' + obj.pageNumbers.join(', ')
    );
  }
  if (!hasError && toolName === 'read' && obj) {
    const summary = [
      obj.returnedPageRange ? 'p. ' + obj.returnedPageRange : obj.returnedLineRange ? 'L' + obj.returnedLineRange : '',
      obj.totalCharacters != null ? obj.totalCharacters.toLocaleString() + ' ' + safeLocale('tool-call-chars', 'chars') : '',
      obj.figureCount != null ? 'Fig. × ' + obj.figureCount : '',
      obj.truncated ? '…' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return text(
      [
        obj.text,
        Array.isArray(obj.figures) ? formatFigureIndexForUI(obj.figures) : obj.figures ? JSON.stringify(obj.figures, null, 2) : '',
        obj.figureError,
        obj.failedPages?.length ? 'Failed pages: ' + obj.failedPages.join(', ') : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      summary || doneLabel
    );
  }
  if (!hasError && (toolName === 'glob' || toolName === 'get_items') && Array.isArray(obj?.items))
    return text(JSON.stringify(obj, null, 2), obj.items.length + ' / ' + obj.total);
  if (toolName === 'capture_page' && typeof obj?.dataUrl === 'string') {
    const payloadRef = payloadStore.put(payloadKey, obj.dataUrl);
    return display({ kind: 'image', payloadRef, pageNumber: obj.pageNumber }, `Page ${obj.pageNumber}`);
  }

  const serialized = typeof output === 'string' ? output : (JSON.stringify(output, null, 2) ?? '');
  return hasError
    ? display({ kind: 'error', message: serialized.length > 4096 ? serialized.slice(0, 4096) + '…' : serialized }, errorLabel, { isError: true })
    : text(serialized);
}

export interface OrderedUIChunkStreamOptions {
  sessionId: string;
  requestId: number;
  messageId: string;
  backend: ChatBackendKind;
  sourceLabel?: string;
  translationPreview?: string;
  payloadStore?: DisplayPayloadStore;
  coalesceMs?: number;
  schedule?: (callback: () => void, delayMs: number) => () => void;
  now?: () => number;
  onTransientProgress?: (progress: ProgressPartData) => void;
}

export interface OrderedUIChunkController {
  readonly stream: ReadableStream<ChatUIMessageChunk>;
  push(chunk: ChatUIMessageChunk, options?: { phase?: TextPartPhase }): void;
  pushTextDelta(id: string, delta: string, phase?: TextPartPhase): void;
  endText(id: string, phase?: TextPartPhase): void;
  markTextSuperseded(id: string): void;
  pushReasoningStart(id: string): void;
  pushReasoningDelta(id: string, delta: string): void;
  pushReasoningEnd(id: string, aborted?: boolean): void;
  pushTranslation(id: string, data: TranslationPartData): void;
  pushAskUser(id: string, data: AskUserPartData): void;
  pushTransientProgress(data: ProgressPartData): void;
  flushBuffered(): void;
  finish(metadata?: Partial<ChatMessageMetadata>): void;
  abort(metadata?: Partial<ChatMessageMetadata>): void;
  fail(errorText: string, metadata?: Partial<ChatMessageMetadata>): void;
  readonly hadVisibleOutput: boolean;
  readonly closed: boolean;
}

/**
 * Single ordered per-request chunk normalizer and coalescer placed directly
 * ahead of AI SDK 7's `readUIMessageStream`.
 *
 * Guarantees:
 * - Adjacent text/reasoning deltas with the same `(id, phase)` are concatenated
 *   (never dropped, first delta flushes immediately at 0ms).
 * - Any non-coalesceable boundary (tool, reasoning, data, source, phase/id change,
 *   step, finish, abort, error) flushes prior buffered deltas in exact order first.
 * - Heavy tool outputs are compacted to `CompactToolDisplayOutput` + `payloadRef`
 *   before entering `readUIMessageStream` so `structuredClone` stays O(1).
 * - Carries display annotations on UI parts, never on the model response messages.
 * - Explicitly closes open text/reasoning blocks and fails still-running tools on
 *   abort/error so no part stays stuck streaming or falsely succeeds.
 */
export function createOrderedUIChunkStream(options: OrderedUIChunkStreamOptions): OrderedUIChunkController {
  const payloadStore = options.payloadStore ?? sharedDisplayPayloadStore;
  const payloadPrefix = `${options.sessionId}:${options.requestId}:`;
  const coalesceMs = options.coalesceMs ?? DEFAULT_COALESCE_MS;
  const now = options.now ?? (() => Date.now());
  const schedule =
    options.schedule ??
    ((cb: () => void, delayMs: number) => {
      const handle = setTimeout(cb, delayMs);
      return () => clearTimeout(handle);
    });

  let streamController!: ReadableStreamDefaultController<ChatUIMessageChunk>;
  let closed = false;
  let startedChunkSent = false;
  let hadVisibleOutput = false;
  let seq = 0;

  // Coalescing buffer for adjacent text-delta / reasoning-delta chunks.
  let buffered:
    | {
        kind: 'text' | 'reasoning';
        id: string;
        delta: string;
        phase?: TextPartPhase;
      }
    | undefined;
  let cancelTimer: (() => void) | undefined;
  let lastFlushAt = 0;

  // Only producer-side work in flight. UIMessage owns the ordered parts.
  type Block = { id: string; annotation: StreamAnnotation; emittedFirst: boolean };
  type Invocation = { step: number; toolName: string; input?: unknown; dynamic?: boolean };
  let step = 0;
  let text: Block | undefined;
  const reasoning = new Map<string, Block>();
  const activeTools = new Map<string, Invocation>();
  const pendingQuestions = new Map<string, number>();

  const stream = new ReadableStream<ChatUIMessageChunk>({
    start(controller) {
      streamController = controller;
    },
    cancel() {
      closed = true;
      cancelTimer?.();
      cancelTimer = undefined;
      buffered = undefined;
    },
  });

  function clearTimer() {
    if (cancelTimer) {
      cancelTimer();
      cancelTimer = undefined;
    }
  }

  const identity = messageMetadata(options);
  function ensureStarted(start?: Extract<ChatUIMessageChunk, { type: 'start' }>) {
    if (startedChunkSent || closed) return;
    startedChunkSent = true;
    streamController.enqueue({ ...start, type: 'start', messageId: options.messageId, messageMetadata: { ...start?.messageMetadata, ...identity } });
  }

  function enqueueRaw(chunk: ChatUIMessageChunk) {
    if (closed) return;
    ensureStarted();
    streamController.enqueue(chunk);
  }

  function flushBuffered() {
    clearTimer();
    if (!buffered || closed) {
      buffered = undefined;
      return;
    }
    const pending = buffered;
    buffered = undefined;
    lastFlushAt = now();
    if (pending.kind === 'text' && text && pending.phase) {
      enqueueRaw({ type: 'text-delta', id: pending.id, delta: pending.delta, providerMetadata: { zaibarUI: text.annotation } });
    } else enqueueRaw({ type: `${pending.kind}-delta`, id: pending.id, delta: pending.delta });
  }

  function armFlushTimer() {
    if (cancelTimer || closed) return;
    if (coalesceMs <= 0) {
      flushBuffered();
      return;
    }
    const elapsed = lastFlushAt ? now() - lastFlushAt : coalesceMs;
    const wait = Math.max(0, Math.min(MAX_COALESCE_MS, coalesceMs - elapsed));
    if (wait === 0) {
      flushBuffered();
      return;
    }
    cancelTimer = schedule(() => {
      cancelTimer = undefined;
      flushBuffered();
    }, wait);
  }

  // The model response and saved history never consume these display-only chunks.
  // SDK text parts drop the transport ID. The namespace is owned by this adapter.
  const segmentId = (id: string) => `seg:${step}:${id}`;

  function editClosedText(id: string, edit: TextPartPhase | 'replaced') {
    // A tool boundary may have closed the text before Codex reports its phase.
    enqueueRaw({ type: 'message-metadata', messageMetadata: { ...identity, textEdits: { [segmentId(id)]: edit } } });
  }

  function ensureTextOpen(id: string, phase?: TextPartPhase): Block {
    if (text?.id === id) {
      if (phase && !text.annotation.phase) text.annotation = { ...text.annotation, phase };
      return text;
    }
    closeText();
    const annotation: StreamAnnotation = { key: `text:${++seq}`, segment: segmentId(id), ...(phase ? { phase } : {}) };
    text = { id, annotation, emittedFirst: false };
    enqueueRaw({ type: 'text-start', id, providerMetadata: { zaibarUI: annotation } });
    return text;
  }

  function closeText() {
    if (!text) return;
    const { id, annotation } = text;
    if (buffered?.kind === 'text') flushBuffered();
    text = undefined;
    enqueueRaw({ type: 'text-end', id, providerMetadata: { zaibarUI: annotation } });
  }

  function ensureReasoningOpen(id: string): Block {
    const existing = reasoning.get(id);
    if (existing) return existing;
    const annotation = { key: `reasoning:${++seq}`, startedAt: now() };
    const block = { id, annotation, emittedFirst: false };
    reasoning.set(id, block);
    enqueueRaw({ type: 'reasoning-start', id, providerMetadata: { zaibarUI: annotation } });
    return block;
  }

  function endReasoningInternal(id: string, aborted = false) {
    if (buffered?.kind === 'reasoning' && buffered.id === id) flushBuffered();
    const block = reasoning.get(id);
    if (!block) return;
    reasoning.delete(id);
    enqueueRaw({ type: 'reasoning-end', id, providerMetadata: { zaibarUI: { ...block.annotation, endedAt: now(), aborted } } });
  }

  function beginTool(id: string, toolName: string, dynamic?: boolean): Invocation {
    const entry = { step, toolName, dynamic };
    activeTools.set(id, entry);
    return entry;
  }

  function toolInput(input: unknown, id: string) {
    let serialized: string | undefined;
    try {
      serialized = typeof input === 'string' ? input : JSON.stringify(input, null, 2);
    } catch {
      return { input: {} };
    }
    if (!serialized || serialized.length <= INLINE_TEXT_LIMIT) return { input };
    const details = storeTextIfLarge(serialized, payloadStore, `${payloadPrefix}in:${step}:${id}`);
    return { input: { deferred: true }, details };
  }

  function push(chunk: ChatUIMessageChunk, pushOpts?: { phase?: TextPartPhase }) {
    if (closed || !chunk || typeof chunk !== 'object') return;
    const raw = chunk as any;

    // 1. Short-circuit transient progress events before readUIMessageStream.
    if (raw.type === 'data-progress' && raw.transient) {
      flushBuffered();
      options.onTransientProgress?.(raw.data as ProgressPartData);
      return;
    }

    // Deliver the first delta immediately. Never batch across IDs, phases or kinds.
    if (raw.type === 'text-delta' || raw.type === 'reasoning-delta') {
      const kind = raw.type === 'text-delta' ? 'text' : 'reasoning';
      const id = String(raw.id || `${kind}-0`);
      const delta = typeof raw.delta === 'string' ? raw.delta : '';
      if (!delta) return;
      if (kind === 'reasoning' || delta.trim()) hadVisibleOutput = true;
      const phase = kind === 'text' ? pushOpts?.phase : undefined;
      if (buffered && (buffered.kind !== kind || buffered.id !== id || (phase && phase !== buffered.phase))) flushBuffered();
      const open = kind === 'text' ? ensureTextOpen(id, phase) : ensureReasoningOpen(id);
      if (!open.emittedFirst) {
        open.emittedFirst = true;
        lastFlushAt = now();
        enqueueRaw({ type: raw.type, id, delta, providerMetadata: { zaibarUI: open.annotation } });
        return;
      }
      if (buffered) buffered.delta += delta;
      else buffered = { kind, id, delta, phase: kind === 'text' ? text?.annotation.phase : undefined };
      if (buffered.delta.length >= MAX_COALESCED_CHARS) flushBuffered();
      else armFlushTimer();
      return;
    }

    // All other chunks are ordering boundaries: flush any buffered deltas first!
    flushBuffered();

    switch (raw.type) {
      case 'start':
        return ensureStarted(raw);
      case 'text-start': {
        const id = String(raw.id || `text-${++seq}`);
        ensureTextOpen(id, pushOpts?.phase);
        return;
      }
      case 'text-end': {
        const id = String(raw.id || 'text-0');
        if (text?.id === id) closeText();
        return;
      }
      case 'reasoning-start': {
        const id = String(raw.id || `reasoning-${++seq}`);
        // Close any open text segment before reasoning starts so text before & after stay distinct.
        closeText();
        hadVisibleOutput = true;
        ensureReasoningOpen(id);
        return;
      }
      case 'reasoning-end': {
        const id = String(raw.id || 'reasoning-0');
        endReasoningInternal(id, false);
        return;
      }
      case 'tool-input-start':
      case 'tool-input-available':
      case 'tool-input-error': {
        closeText();
        hadVisibleOutput = true;
        const { toolCallId: id, toolName, dynamic } = raw;
        const invocation = beginTool(id, toolName, dynamic);
        if (raw.type === 'tool-input-start') return enqueueRaw(raw);
        if (toolName === 'grep') invocation.input = raw.input;
        if (raw.type === 'tool-input-error') activeTools.delete(id);
        const { input, details } = toolInput(raw.input, id);
        return enqueueRaw({ ...raw, input, ...(details ? { toolMetadata: { ...raw.toolMetadata, zaibarUI: details } } : {}) });
      }
      case 'tool-output-denied':
      case 'tool-output-error':
      case 'tool-output-available': {
        const { toolCallId, dynamic } = raw;
        let meta = activeTools.get(toolCallId);
        if (!meta) {
          // SDK requires an invocation before a local backend can supply its result.
          meta = beginTool(toolCallId, raw.toolName || 'tool', dynamic);
          meta.input = {};
          enqueueRaw({
            type: 'tool-input-available',
            toolCallId,
            toolName: meta.toolName,
            input: {},
            ...(dynamic ? { dynamic: true } : {}),
            ...(raw.providerExecuted ? { providerExecuted: true } : {}),
          });
        }
        if (raw.type !== 'tool-output-available' || !raw.preliminary) activeTools.delete(toolCallId);
        if (raw.type !== 'tool-output-available') return enqueueRaw(raw);
        const toolName = meta.toolName;
        const compact = compactToolOutputForUI({
          toolName,
          input: meta.input,
          output: raw.output,
          payloadStore,
          payloadKey: `${payloadPrefix}out:${meta.step}:${raw.toolCallId}`,
        });
        enqueueRaw({
          ...raw,
          output: compact,
        });
        // Emit dedicated Translation card chunk when the `translate` tool succeeds.
        if (toolName === 'translate' && raw.output && typeof raw.output === 'object' && !('error' in raw.output)) {
          pushTranslation(`tool-tr:${meta.step}:${raw.toolCallId}`, {
            data: toTranslationData(raw.output),
            isToolTranslation: true,
            final: true,
            markdown: typeof raw.output.translatedText === 'string' ? raw.output.translatedText : undefined,
          });
        }
        return;
      }
      case 'start-step':
        step++;
        return enqueueRaw(raw);
      case 'reset-step':
        for (const [id, origin] of pendingQuestions)
          if (origin === step) {
            pendingQuestions.delete(id);
            sharedAskUserRegistry.cancel(id);
          }
        for (const [id, call] of activeTools) if (call.step === step) activeTools.delete(id);
        text = undefined;
        reasoning.clear();
        step++;
        return enqueueRaw(raw);
      case 'source-url':
      case 'source-document':
      case 'file':
      case 'reasoning-file':
      case 'tool-input-delta':
      case 'tool-approval-request':
      case 'tool-approval-response':
      case 'finish-step':
      case 'message-metadata':
      case 'finish': {
        enqueueRaw(raw);
        return;
      }
      case 'abort': {
        complete('abort');
        return;
      }
      case 'error': {
        complete('fail', undefined, String(raw.errorText || 'Stream error'));
        return;
      }
      default: {
        if (typeof raw.type === 'string' && raw.type.startsWith('data-')) {
          if (raw.type === 'data-translation' && !raw.data?.cleared) hadVisibleOutput = true;
          if (raw.type === 'data-ask-user') {
            hadVisibleOutput = true;
            if (raw.data?.status === 'pending') pendingQuestions.set(raw.data.requestId, step);
            else if (raw.data) pendingQuestions.delete(raw.data.requestId);
          }
          enqueueRaw(raw);
        }
      }
    }
  }

  function pushTranslation(id: string, data: TranslationPartData) {
    if (closed) return;
    push({ type: 'data-translation', id, data } as ChatUIMessageChunk);
  }

  function pushAskUser(id: string, data: AskUserPartData) {
    if (closed) return;
    closeText();
    push({ type: 'data-ask-user', id, data } as ChatUIMessageChunk);
  }

  function pushTransientProgress(data: ProgressPartData) {
    if (closed) return;
    push({ type: 'data-progress', transient: true, data } as ChatUIMessageChunk);
  }

  function closeOpenBlocks(aborted: boolean, errorReason?: string) {
    flushBuffered();
    closeText();
    for (const openId of reasoning.keys()) endReasoningInternal(openId, aborted);

    // Ensure running tools never stay spinning or get displayed as succeeded on abort/error.
    if (aborted || errorReason !== undefined) {
      const stopText = errorReason ?? safeLocale('thinking-card-stopped', 'Stopped');
      for (const [toolCallId, call] of activeTools) {
        enqueueRaw({ type: 'tool-output-error', toolCallId, errorText: stopText, ...(call.dynamic ? { dynamic: true } : {}) });
      }
      sharedAskUserRegistry.cancelForSession(options.sessionId, options.requestId);
    }
  }

  function complete(kind: 'finish' | 'abort' | 'fail', metadata?: Partial<ChatMessageMetadata>, error?: string) {
    if (closed) return;
    const aborted = kind === 'abort';
    closeOpenBlocks(aborted, error);
    const messageMetadata = { ...identity, completed: true, ...(aborted ? { aborted } : {}), ...(kind === 'fail' ? { error } : {}), ...metadata };
    enqueueRaw(
      kind === 'fail' ? { type: 'message-metadata', messageMetadata } : { type: 'finish', finishReason: aborted ? 'other' : 'stop', messageMetadata }
    );
    closed = true;
    streamController.close();
  }

  return {
    stream,
    push,
    pushTextDelta: (id, delta, phase) => push({ type: 'text-delta', id, delta } as ChatUIMessageChunk, phase ? { phase } : undefined),
    endText: (id, phase) => {
      flushBuffered();
      if (text?.id === id) {
        if (phase) text.annotation = { ...text.annotation, phase };
        closeText();
      } else if (phase) editClosedText(id, phase);
    },
    markTextSuperseded: (id) => {
      flushBuffered();
      editClosedText(id, 'replaced');
    },
    pushReasoningStart: (id) => push({ type: 'reasoning-start', id } as ChatUIMessageChunk),
    pushReasoningDelta: (id, delta) => push({ type: 'reasoning-delta', id, delta } as ChatUIMessageChunk),
    pushReasoningEnd: (id, aborted = false) => {
      if (closed) return;
      flushBuffered();
      endReasoningInternal(id, aborted);
    },
    pushTranslation,
    pushAskUser,
    pushTransientProgress,
    flushBuffered,
    finish: (metadata) => complete('finish', metadata),
    abort: (metadata) => complete('abort', metadata),
    fail: (error, metadata) => complete('fail', metadata, error),
    get hadVisibleOutput() {
      return hadVisibleOutput;
    },
    get closed() {
      return closed;
    },
  };
}

/**
 * Adapter for backends or fallback paths that only emit cumulative segment
 * snapshots (`(fullText, segmentText)`). Tracks confirmed prefixes per segment:
 * - Normal prefix growth -> emits only incremental `text-delta`
 * - Duplicate / empty snapshot -> no-op
 * - Prefix rollback or mid-string correction -> marks previous segment superseded
 *   and emits a clean replacement text block (no blind slicing, no duplication).
 */
export class CumulativeTextAdapter {
  private segmentSeq = 0;
  private currentId: string | undefined;
  private confirmed = '';
  private currentPhase: TextPartPhase | undefined;

  constructor(
    private readonly controller: OrderedUIChunkController,
    private readonly prefix = 'seg'
  ) {}

  pushSnapshot(nextText: string, phase?: TextPartPhase): void {
    if (!nextText) {
      if (this.currentId && this.confirmed) {
        // Explicit empty rollback: supersede previous block cleanly.
        this.controller.endText(this.currentId);
        this.controller.markTextSuperseded(this.currentId);
        this.currentId = undefined;
        this.confirmed = '';
      }
      return;
    }

    if (!this.currentId || (phase && this.currentPhase && phase !== this.currentPhase)) {
      if (this.currentId) this.controller.endText(this.currentId);
      this.currentId = `${this.prefix}-${++this.segmentSeq}`;
      this.currentPhase = phase;
      this.confirmed = nextText;
      this.controller.pushTextDelta(this.currentId, nextText, phase);
      return;
    }

    if (nextText === this.confirmed) return;

    if (nextText.startsWith(this.confirmed)) {
      const delta = nextText.slice(this.confirmed.length);
      this.confirmed = nextText;
      if (phase) this.currentPhase = phase;
      if (delta) this.controller.pushTextDelta(this.currentId, delta, this.currentPhase);
      return;
    }

    // Prefix rollback or correction: supersede the diverging block and emit a clean replacement.
    this.controller.endText(this.currentId);
    this.controller.markTextSuperseded(this.currentId);
    this.currentId = `${this.prefix}-${++this.segmentSeq}`;
    if (phase) this.currentPhase = phase;
    this.confirmed = nextText;
    this.controller.pushTextDelta(this.currentId, nextText, this.currentPhase);
  }

  splitSegment(): void {
    if (this.currentId) {
      this.controller.endText(this.currentId);
      this.currentId = undefined;
      this.confirmed = '';
      this.currentPhase = undefined;
    }
  }
}

export interface UnifiedStreamRunnerOptions extends OrderedUIChunkStreamOptions {
  t?: TranslateFn;
  onSnapshot?: (snapshot: ChatMessageSnapshot) => void;
}

export interface UnifiedStreamRunner {
  readonly chunks: OrderedUIChunkController;
  readonly done: Promise<ChatMessageSnapshot>;
  getLatestSnapshot(): ChatMessageSnapshot;
  /** Feed AI SDK 7 `result.stream` directly through native `toUIMessageStream`. */
  pumpSdkStream(params: {
    stream: ReadableStream<TextStreamPart<ToolSet>>;
    tools?: Record<string, any>;
    abortSignal?: AbortSignal;
    getAbortReason?: () => unknown;
    isCurrent?: () => boolean;
    formatError?: (error: unknown) => string;
    deferContextOverflow?: boolean;
    hasSideEffect?: () => boolean;
    isContextOverflow?: (error: unknown) => boolean;
  }): Promise<{
    aborted: boolean;
    error?: unknown;
    hadVisibleOutput: boolean;
    contextOverflowBeforeOutput: boolean;
  }>;
}

/**
 * Single authoritative UIMessage snapshot assembler shared by all 4 backends.
 * Runs AI SDK 7's `readUIMessageStream` over `createOrderedUIChunkStream` and
 * publishes immutable `ChatMessageSnapshot` values.
 */
export function createUnifiedStreamRunner(options: UnifiedStreamRunnerOptions): UnifiedStreamRunner {
  const translate: TranslateFn = options.t ?? ((key: string) => safeLocale(key));
  let revision = 0;
  let transientStatus: string | undefined;
  const toolProgress = new Map<string, string>();
  const toolProgressPhase = new Map<string, ProgressPartData['phase']>();
  let latestSnapshot: ChatMessageSnapshot = createInitialSnapshot(options);

  function publish(snapshot: ChatMessageSnapshot) {
    if (toolProgress.size || snapshot.toolProgress || toolProgressPhase.size || snapshot.toolProgressPhase) {
      const phases = new Map<string, NonNullable<ProgressPartData['phase']>>();
      if (!snapshot.complete) {
        for (const [id, phase] of toolProgressPhase) {
          if (phase) phases.set(id, phase);
        }
      }
      snapshot = {
        ...snapshot,
        toolProgress: !snapshot.complete && toolProgress.size ? Object.fromEntries(toolProgress) : undefined,
        toolProgressPhase: phases.size ? Object.fromEntries(phases) : undefined,
      };
    }
    const presentation = deriveMessagePresentation(snapshot, translate);
    latestSnapshot = {
      ...snapshot,
      presentation,
      answerMarkdown: presentation.answerMarkdown,
      historyMarkdown: presentation.historyMarkdown,
      previewText: snapshot.complete ? presentation.answerMarkdown.replace(/\s+/g, ' ').trim() : undefined,
    };
    options.onSnapshot?.(latestSnapshot);
  }

  const chunks = createOrderedUIChunkStream({
    ...options,
    onTransientProgress(progress) {
      if (progress.toolCallId) {
        if (progress.status) {
          toolProgress.set(progress.toolCallId, progress.status);
          if (progress.phase) toolProgressPhase.set(progress.toolCallId, progress.phase);
          else toolProgressPhase.delete(progress.toolCallId);
        } else {
          toolProgress.delete(progress.toolCallId);
          toolProgressPhase.delete(progress.toolCallId);
        }
      }
      transientStatus = progress.status || undefined;
      options.onTransientProgress?.(progress);
      if (!latestSnapshot.complete) {
        publish({ ...latestSnapshot, revision: ++revision, transientStatus });
      }
    },
  });

  const done = (async (): Promise<ChatMessageSnapshot> => {
    const uiStream = readUIMessageStream<ChatUIMessage>({
      stream: chunks.stream as ReadableStream<UIMessageChunk>,
      terminateOnError: true,
    });

    try {
      for await (const uiMessage of uiStream) {
        const meta = (uiMessage.metadata ?? {}) as Partial<ChatMessageMetadata>;
        const complete = Boolean(meta.completed);
        const aborted = Boolean(meta.aborted);
        const error = meta.error;
        if (complete || aborted || error) transientStatus = undefined;

        publish({
          revision: ++revision,
          message: uiMessage,
          transientStatus,
          answerMarkdown: '',
          started: chunks.hadVisibleOutput || uiMessage.parts.some((p) => p.type !== 'step-start'),
          complete,
          aborted,
          error,
          usage: meta.usage,
        });
      }
    } catch (error) {
      const errText = error instanceof Error ? error.message : String(error);
      transientStatus = undefined;
      publish({
        ...latestSnapshot,
        revision: ++revision,
        transientStatus: undefined,
        complete: true,
        error: latestSnapshot.error ?? errText,
      });
    }
    return latestSnapshot;
  })();

  async function pumpSdkStream(params: Parameters<UnifiedStreamRunner['pumpSdkStream']>[0]) {
    let rawError: unknown;
    let aborted = false;
    const sdkStream = params.stream.pipeThrough(
      new TransformStream({
        transform(part, ctrl) {
          if (part.type === 'error') rawError ??= part.error ?? part;
          ctrl.enqueue(part);
        },
      })
    );

    // The SDK UI finish-step chunk omits finishReason. Preserve the boundary
    // for progress text emitted *after* a tool call in the same model step.
    const stepText = new Set<string>();
    const uiChunkStream = toUIMessageStream({
      messageMetadata: ({ part }) => (part.type === 'finish-step' ? { toolStep: part.finishReason === 'tool-calls' } : undefined),
      stream: sdkStream,
      tools: params.tools as any,
      sendReasoning: true,
      sendSources: true,
      sendStart: false,
      sendFinish: false,
      // The SDK also uses this formatter for recoverable tool errors. Only
      // stream failures and explicit error chunks should fail the whole turn.
      onError: (err) => (params.formatError ? params.formatError(err) : err instanceof Error ? err.message : String(err)),
    });

    const chunkReader = uiChunkStream.getReader();
    const cancel = () => {
      aborted = true;
      void chunkReader.cancel().catch(() => undefined);
    };
    const stale = () => params.abortSignal?.aborted || (params.isCurrent && !params.isCurrent());
    params.abortSignal?.addEventListener('abort', cancel, { once: true });
    try {
      while (!stale()) {
        const { value, done: uiDone } = await chunkReader.read();
        if (stale()) break;
        if (uiDone) break;
        if (value.type === 'error') {
          rawError ??= new Error(value.errorText);
          break;
        }
        if (value.type === 'abort') {
          const timeout = sdkTimeoutError(params.getAbortReason?.() ?? value.reason);
          if (timeout) rawError ??= timeout;
          else aborted = true;
          break;
        }
        if (value.type === 'message-metadata' && value.messageMetadata && 'toolStep' in value.messageMetadata) {
          if (value.messageMetadata.toolStep) for (const id of stepText) chunks.endText(id, 'commentary');
          stepText.clear();
          continue;
        }
        if (value.type === 'start-step' || value.type === 'reset-step') stepText.clear();
        if (value.type === 'text-start') stepText.add(value.id);
        chunks.push(value as ChatUIMessageChunk);
      }
    } catch (err) {
      if (params.abortSignal?.aborted || (err as any)?.name === 'AbortError' || (err as any)?.name === 'AI_AbortError') {
        aborted = true;
      } else {
        rawError ??= err;
      }
    } finally {
      params.abortSignal?.removeEventListener('abort', cancel);
      aborted ||= Boolean(stale());
      if (aborted || rawError) void chunkReader.cancel().catch(() => undefined);
      chunkReader.releaseLock();
    }

    const contextOverflowBeforeOutput = Boolean(
      !aborted &&
      rawError &&
      params.deferContextOverflow &&
      !chunks.hadVisibleOutput &&
      !params.hasSideEffect?.() &&
      params.isContextOverflow?.(rawError)
    );

    return {
      aborted,
      error: rawError,
      hadVisibleOutput: chunks.hadVisibleOutput,
      contextOverflowBeforeOutput,
    };
  }

  return {
    chunks,
    done,
    getLatestSnapshot: () => latestSnapshot,
    pumpSdkStream,
  };
}
