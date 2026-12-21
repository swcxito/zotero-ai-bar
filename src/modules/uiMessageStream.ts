import { readUIMessageStream, toUIMessageStream, type UIMessageChunk } from 'ai';
import type {
  AskUserPartData,
  ChatBackendKind,
  ChatMessageMetadata,
  ChatMessageSnapshot,
  ChatUIMessage,
  ChatUIMessageChunk,
  CompactToolDetails,
  CompactToolDisplayOutput,
  PartIdentityMeta,
  ProgressPartData,
  TextPartPhase,
  TranslationPartData,
} from '../types/chatUIMessage';
import type { Answer, Question, ReplyUsage, TranslationData } from '../ui/chat/contract';
import { deriveMessagePresentation, isCompactToolDisplayOutput, type TranslateFn } from '../utils/chatMessagePresentation';
import { getString } from '../utils/locale';
import { normalizePartOfSpeech } from '../utils/translation';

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
  settled: boolean;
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
    let resolveFn!: (answers: Answer[]) => void;
    let rejectFn!: (reason?: any) => void;
    const promise = new Promise<Answer[]>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    const entry: PendingAskEntry = {
      requestId,
      sessionId: params.sessionId,
      turnRequestId: params.turnRequestId,
      questions: params.questions,
      settled: false,
      resolve: resolveFn,
      reject: rejectFn,
      onSettled: params.onSettled,
    };
    const onAbort = () => this.cancel(requestId);
    const cleanupSignal = () => params.signal?.removeEventListener('abort', onAbort);
    const wrappedResolve = entry.resolve;
    const wrappedReject = entry.reject;
    entry.resolve = (answers) => {
      cleanupSignal();
      wrappedResolve(answers);
    };
    entry.reject = (reason) => {
      cleanupSignal();
      wrappedReject(reason);
    };
    this.pending.set(requestId, entry);
    if (params.signal?.aborted) {
      this.cancel(requestId);
    } else {
      params.signal?.addEventListener('abort', onAbort, { once: true });
    }
    return { requestId, promise, cancel: () => this.cancel(requestId) };
  }

  submit(requestId: string, answers: Answer[]): boolean {
    const entry = this.pending.get(requestId);
    if (!entry || entry.settled) return false;
    entry.settled = true;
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
    if (!entry || entry.settled) return false;
    entry.settled = true;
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
  onCaptureImage?: (dataUrl: string) => void;
}): CompactToolDisplayOutput {
  const { toolName, input, output, payloadStore, payloadKey, onCaptureImage } = params;
  if (isCompactToolDisplayOutput(output)) return output;

  const doneLabel = safeLocale('tool-call-status-done', 'Done');
  const errorLabel = safeLocale('tool-call-status-error', 'Error');
  const hasError = Boolean(output && typeof output === 'object' && 'error' in (output as any));

  if (toolName === 'translate' && output && typeof output === 'object' && !hasError) {
    return {
      __zaibarDisplay: true,
      toolName,
      summary: doneLabel,
      hideGenericCard: true,
      details: String((output as any).translatedText ?? ''),
    };
  }

  if (toolName === 'ask_user') {
    return {
      __zaibarDisplay: true,
      toolName,
      summary: doneLabel,
      hideGenericCard: true,
      details: '',
    };
  }

  if (toolName === 'grep' && output && typeof output === 'object' && !hasError) {
    const obj = output as any;
    const excerpts = Array.isArray(obj.excerpts) ? obj.excerpts : [];
    const matchCount = typeof obj.matches === 'number' ? obj.matches : excerpts.length;
    const patternStr = typeof input?.pattern === 'string' && input.pattern ? `“${input.pattern}”` : '';
    const summary = patternStr
      ? `${doneLabel} · ${matchCount} ${matchCount === 1 ? 'match' : 'matches'} · ${patternStr}`
      : `${doneLabel} · ${matchCount} ${matchCount === 1 ? 'match' : 'matches'}`;
    return {
      __zaibarDisplay: true,
      toolName,
      summary,
      details: buildCompactGrepDetails(input, obj, payloadStore, payloadKey),
    };
  }

  if (toolName === 'tree' && output && typeof output === 'object' && typeof (output as any).tree === 'string') {
    return {
      __zaibarDisplay: true,
      toolName,
      summary: doneLabel,
      details: storeTextIfLarge((output as any).tree, payloadStore, payloadKey),
    };
  }

  if (toolName === 'search_papers' && output && typeof output === 'object' && Array.isArray((output as any).candidates)) {
    const obj = output as any;
    const candidateCount = obj.candidates.length;
    const confidence = obj.highConfidence ? 'high confidence' : obj.requiresConfirmation ? 'confirmation required' : 'no DOI found';
    return {
      __zaibarDisplay: true,
      toolName,
      summary: `${doneLabel} · ${candidateCount} candidates · ${confidence}`,
      details: storeTextIfLarge(JSON.stringify(obj, null, 2), payloadStore, payloadKey),
    };
  }

  if (toolName === 'add_paper' && output && typeof output === 'object' && (output as any).status === 'added') {
    const obj = output as any;
    const attachmentStatus = obj.fullTextDownloaded ? 'full text downloaded' : 'no full-text attachment';
    return {
      __zaibarDisplay: true,
      toolName,
      summary: `${doneLabel} · ${attachmentStatus}`,
      details: storeTextIfLarge(JSON.stringify(obj, null, 2), payloadStore, payloadKey),
    };
  }

  if (toolName === 'read' && output && typeof output === 'object' && typeof (output as any).text === 'string') {
    return {
      __zaibarDisplay: true,
      toolName,
      summary: doneLabel,
      details: storeTextIfLarge((output as any).text, payloadStore, payloadKey),
    };
  }

  if (toolName === 'capture_page' && output && typeof output === 'object' && typeof (output as any).dataUrl === 'string') {
    const obj = output as any;
    const payloadRef = payloadStore.put(payloadKey, obj.dataUrl);
    onCaptureImage?.(obj.dataUrl);
    return {
      __zaibarDisplay: true,
      toolName,
      summary: `Page ${obj.pageNumber}`,
      details: { kind: 'image', payloadRef, pageNumber: obj.pageNumber },
    };
  }

  const serialized = typeof output === 'string' ? output : (JSON.stringify(output, null, 2) ?? '');
  if (hasError) {
    return {
      __zaibarDisplay: true,
      toolName,
      summary: errorLabel,
      isError: true,
      details: { kind: 'error', message: serialized.length > 4096 ? serialized.slice(0, 4096) + '…' : serialized },
    };
  }

  return {
    __zaibarDisplay: true,
    toolName,
    summary: doneLabel,
    details: storeTextIfLarge(serialized, payloadStore, payloadKey),
  };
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
  onCaptureImage?: (dataUrl: string) => void;
}

export interface OrderedUIChunkController {
  readonly stream: ReadableStream<ChatUIMessageChunk>;
  getPartMetaSnapshot(): PartIdentityMeta[];
  push(chunk: ChatUIMessageChunk, options?: { phase?: TextPartPhase }): void;
  pushTextDelta(id: string, delta: string, phase?: TextPartPhase): void;
  endText(id: string): void;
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
 * - Tracks stable `PartIdentityMeta` aligned 1:1 with `UIMessage.parts`.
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

  // Open part tracking aligned 1:1 with AI SDK 7 `processUIMessageStream`.
  const partMeta: PartIdentityMeta[] = [];
  const openTextParts = new Map<string, { metaIndex: number; phase?: TextPartPhase; emittedFirst: boolean }>();
  const textMetaById = new Map<string, number>();
  const openReasoningParts = new Map<string, { metaIndex: number; emittedFirst: boolean }>();
  const toolMetaById = new Map<string, { metaIndex: number; toolName: string; input?: any; running: boolean; dynamic?: boolean }>();
  const dataMetaByKey = new Map<string, number>();
  const pendingAskById = new Map<string, AskUserPartData>();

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

  function ensureStarted() {
    if (startedChunkSent || closed) return;
    startedChunkSent = true;
    streamController.enqueue({
      type: 'start',
      messageId: options.messageId,
      messageMetadata: {
        sessionId: options.sessionId,
        requestId: options.requestId,
        messageId: options.messageId,
        backend: options.backend,
        sourceLabel: options.sourceLabel,
        translationPreview: options.translationPreview,
      },
    } as ChatUIMessageChunk);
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
    if (pending.kind === 'text') {
      enqueueRaw({ type: 'text-delta', id: pending.id, delta: pending.delta } as ChatUIMessageChunk);
    } else {
      enqueueRaw({ type: 'reasoning-delta', id: pending.id, delta: pending.delta } as ChatUIMessageChunk);
    }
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

  function ensureTextOpen(id: string, phase?: TextPartPhase): { metaIndex: number; phase?: TextPartPhase; emittedFirst: boolean } {
    const existing = openTextParts.get(id);
    if (existing) {
      if (phase && !existing.phase) {
        existing.phase = phase;
        partMeta[existing.metaIndex] = { ...partMeta[existing.metaIndex], phase };
      }
      return existing;
    }
    // Close any other open text block so phases/segments stay cleanly separated.
    for (const openId of Array.from(openTextParts.keys())) {
      endTextInternal(openId);
    }
    const metaIndex = partMeta.length;
    partMeta.push({ key: `text:${id}`, phase, startedAt: now() });
    const entry = { metaIndex, phase, emittedFirst: false };
    openTextParts.set(id, entry);
    textMetaById.set(id, metaIndex);
    enqueueRaw({ type: 'text-start', id } as ChatUIMessageChunk);
    return entry;
  }

  function endTextInternal(id: string) {
    if (buffered?.kind === 'text' && buffered.id === id) flushBuffered();
    const existing = openTextParts.get(id);
    if (!existing) return;
    openTextParts.delete(id);
    partMeta[existing.metaIndex] = { ...partMeta[existing.metaIndex], endedAt: now() };
    enqueueRaw({ type: 'text-end', id } as ChatUIMessageChunk);
  }

  function ensureReasoningOpen(id: string): { metaIndex: number; emittedFirst: boolean } {
    const existing = openReasoningParts.get(id);
    if (existing) return existing;
    const metaIndex = partMeta.length;
    partMeta.push({ key: `reasoning:${id}`, startedAt: now() });
    const entry = { metaIndex, emittedFirst: false };
    openReasoningParts.set(id, entry);
    enqueueRaw({ type: 'reasoning-start', id } as ChatUIMessageChunk);
    return entry;
  }

  function endReasoningInternal(id: string, aborted = false) {
    if (buffered?.kind === 'reasoning' && buffered.id === id) flushBuffered();
    const existing = openReasoningParts.get(id);
    if (!existing) return;
    openReasoningParts.delete(id);
    partMeta[existing.metaIndex] = {
      ...partMeta[existing.metaIndex],
      endedAt: now(),
      ...(aborted ? { aborted: true } : {}),
    };
    enqueueRaw({ type: 'reasoning-end', id } as ChatUIMessageChunk);
  }

  function recordToolMeta(toolCallId: string, toolName: string, input: unknown, dynamic?: boolean) {
    let existing = toolMetaById.get(toolCallId);
    if (!existing) {
      let inputPreview: string | undefined;
      let inputPayloadRef: string | undefined;
      if (input !== undefined) {
        const serialized = typeof input === 'string' ? input : (JSON.stringify(input, null, 2) ?? '');
        if (serialized.length > INLINE_TEXT_LIMIT) {
          inputPayloadRef = payloadStore.put(`${payloadPrefix}in:${toolCallId}`, serialized);
          inputPreview = serialized.slice(0, 240) + '…';
        } else {
          inputPreview = serialized;
        }
      }
      const metaIndex = partMeta.length;
      partMeta.push({
        key: `tool:${toolCallId}`,
        startedAt: now(),
        inputPreview,
        inputPayloadRef,
      });
      existing = { metaIndex, toolName, input, running: true, dynamic };
      toolMetaById.set(toolCallId, existing);
    } else if (input !== undefined) {
      existing.input = input;
      if (dynamic !== undefined) existing.dynamic = dynamic;
    }
    return existing;
  }

  function compactToolInput(input: unknown, toolCallId: string): unknown {
    if (input === undefined || input === null) return input;
    try {
      const serialized = typeof input === 'string' ? input : JSON.stringify(input);
      if (serialized && serialized.length <= INLINE_TEXT_LIMIT) return input;
      const ref = payloadStore.put(`${payloadPrefix}in:${toolCallId}`, serialized ?? '');
      return { _deferredInputRef: ref, preview: (serialized ?? '').slice(0, 240) + '…' };
    } catch {
      return {};
    }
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

    // 2. Coalesce text-delta chunks with the same `(id, phase)`.
    if (raw.type === 'text-delta') {
      const id = String(raw.id || 'text-0');
      const delta = typeof raw.delta === 'string' ? raw.delta : '';
      if (!delta) return;
      if (delta.trim()) hadVisibleOutput = true;

      if (buffered && (buffered.kind !== 'text' || buffered.id !== id || (pushOpts?.phase && buffered.phase !== pushOpts.phase))) {
        flushBuffered();
      }
      const open = ensureTextOpen(id, pushOpts?.phase);
      if (!open.emittedFirst) {
        open.emittedFirst = true;
        lastFlushAt = now();
        enqueueRaw({ type: 'text-delta', id, delta } as ChatUIMessageChunk);
        return;
      }
      if (buffered && buffered.kind === 'text' && buffered.id === id) {
        buffered.delta += delta;
      } else {
        buffered = { kind: 'text', id, delta, phase: open.phase };
      }
      if (buffered.delta.length >= MAX_COALESCED_CHARS) flushBuffered();
      else armFlushTimer();
      return;
    }

    // 3. Coalesce reasoning-delta chunks with the same `id`.
    if (raw.type === 'reasoning-delta') {
      const id = String(raw.id || 'reasoning-0');
      const delta = typeof raw.delta === 'string' ? raw.delta : '';
      if (!delta) return;
      hadVisibleOutput = true;

      if (buffered && (buffered.kind !== 'reasoning' || buffered.id !== id)) {
        flushBuffered();
      }
      const open = ensureReasoningOpen(id);
      if (!open.emittedFirst) {
        open.emittedFirst = true;
        lastFlushAt = now();
        enqueueRaw({ type: 'reasoning-delta', id, delta } as ChatUIMessageChunk);
        return;
      }
      if (buffered && buffered.kind === 'reasoning' && buffered.id === id) {
        buffered.delta += delta;
      } else {
        buffered = { kind: 'reasoning', id, delta };
      }
      if (buffered.delta.length >= MAX_COALESCED_CHARS) flushBuffered();
      else armFlushTimer();
      return;
    }

    // All other chunks are ordering boundaries: flush any buffered deltas first!
    flushBuffered();

    switch (raw.type) {
      case 'start': {
        if (!startedChunkSent) {
          startedChunkSent = true;
          streamController.enqueue({
            ...raw,
            messageId: options.messageId,
            messageMetadata: {
              ...(raw.messageMetadata ?? {}),
              sessionId: options.sessionId,
              requestId: options.requestId,
              messageId: options.messageId,
              backend: options.backend,
              sourceLabel: options.sourceLabel,
              translationPreview: options.translationPreview,
            },
          });
        }
        return;
      }
      case 'text-start': {
        const id = String(raw.id || `text-${++seq}`);
        ensureTextOpen(id, pushOpts?.phase);
        return;
      }
      case 'text-end': {
        const id = String(raw.id || 'text-0');
        endTextInternal(id);
        return;
      }
      case 'reasoning-start': {
        const id = String(raw.id || `reasoning-${++seq}`);
        // Close any open text segment before reasoning starts so text before & after stay distinct.
        for (const openId of Array.from(openTextParts.keys())) endTextInternal(openId);
        hadVisibleOutput = true;
        ensureReasoningOpen(id);
        return;
      }
      case 'reasoning-end': {
        const id = String(raw.id || 'reasoning-0');
        endReasoningInternal(id, false);
        return;
      }
      case 'tool-input-start': {
        for (const openId of Array.from(openTextParts.keys())) endTextInternal(openId);
        hadVisibleOutput = true;
        recordToolMeta(raw.toolCallId, raw.toolName, undefined, raw.dynamic);
        enqueueRaw(raw);
        return;
      }
      case 'tool-input-delta': {
        enqueueRaw(raw);
        return;
      }
      case 'tool-input-available': {
        for (const openId of Array.from(openTextParts.keys())) endTextInternal(openId);
        hadVisibleOutput = true;
        recordToolMeta(raw.toolCallId, raw.toolName, raw.input, raw.dynamic);
        enqueueRaw({
          ...raw,
          input: compactToolInput(raw.input, raw.toolCallId),
        });
        return;
      }
      case 'tool-input-error': {
        for (const openId of Array.from(openTextParts.keys())) endTextInternal(openId);
        hadVisibleOutput = true;
        const meta = recordToolMeta(raw.toolCallId, raw.toolName, raw.input, raw.dynamic);
        meta.running = false;
        partMeta[meta.metaIndex] = { ...partMeta[meta.metaIndex], endedAt: now() };
        enqueueRaw({
          ...raw,
          input: compactToolInput(raw.input, raw.toolCallId),
        });
        return;
      }
      case 'tool-approval-request': {
        enqueueRaw(raw);
        return;
      }
      case 'tool-approval-response': {
        enqueueRaw(raw);
        return;
      }
      case 'tool-output-available': {
        const existing = toolMetaById.get(raw.toolCallId);
        const toolName = existing?.toolName || raw.toolName || 'tool';
        if (!existing) {
          // Ensure invocation exists before output chunk (required by AI SDK processUIMessageStream).
          recordToolMeta(raw.toolCallId, toolName, {}, raw.dynamic);
          enqueueRaw({
            type: 'tool-input-available',
            toolCallId: raw.toolCallId,
            toolName,
            input: {},
            ...(raw.dynamic ? { dynamic: true } : {}),
            ...(raw.providerExecuted ? { providerExecuted: true } : {}),
          } as ChatUIMessageChunk);
        }
        const meta = toolMetaById.get(raw.toolCallId)!;
        if (!raw.preliminary) {
          meta.running = false;
          partMeta[meta.metaIndex] = { ...partMeta[meta.metaIndex], endedAt: now() };
        }
        const compact = compactToolOutputForUI({
          toolName,
          input: meta.input,
          output: raw.output,
          payloadStore,
          payloadKey: `${payloadPrefix}out:${raw.toolCallId}`,
          onCaptureImage: options.onCaptureImage,
        });
        enqueueRaw({
          ...raw,
          output: compact,
        });
        // Emit dedicated Translation card chunk when the `translate` tool succeeds.
        if (toolName === 'translate' && raw.output && typeof raw.output === 'object' && !('error' in raw.output)) {
          pushTranslation(`tool-tr:${raw.toolCallId}`, {
            data: toTranslationData(raw.output),
            isToolTranslation: true,
            final: true,
            markdown: typeof raw.output.translatedText === 'string' ? raw.output.translatedText : undefined,
          });
        }
        return;
      }
      case 'tool-output-error': {
        const existing = toolMetaById.get(raw.toolCallId);
        if (!existing) {
          const toolName = raw.toolName || 'tool';
          recordToolMeta(raw.toolCallId, toolName, {}, raw.dynamic);
          enqueueRaw({
            type: 'tool-input-available',
            toolCallId: raw.toolCallId,
            toolName,
            input: {},
            ...(raw.dynamic ? { dynamic: true } : {}),
          } as ChatUIMessageChunk);
        }
        const meta = toolMetaById.get(raw.toolCallId)!;
        meta.running = false;
        partMeta[meta.metaIndex] = { ...partMeta[meta.metaIndex], endedAt: now() };
        enqueueRaw(raw);
        return;
      }
      case 'tool-output-denied': {
        const meta = toolMetaById.get(raw.toolCallId);
        if (meta) {
          meta.running = false;
          partMeta[meta.metaIndex] = { ...partMeta[meta.metaIndex], endedAt: now() };
        }
        enqueueRaw(raw);
        return;
      }
      case 'source-url': {
        partMeta.push({ key: `source-url:${raw.sourceId || ++seq}` });
        enqueueRaw(raw);
        return;
      }
      case 'source-document': {
        partMeta.push({ key: `source-doc:${raw.sourceId || ++seq}` });
        enqueueRaw(raw);
        return;
      }
      case 'file':
      case 'reasoning-file': {
        partMeta.push({ key: `${raw.type}:${++seq}` });
        enqueueRaw(raw);
        return;
      }
      case 'start-step': {
        partMeta.push({ key: `step:${++seq}` });
        enqueueRaw(raw);
        return;
      }
      case 'reset-step': {
        let lastStepIdx = partMeta.length - 1;
        while (lastStepIdx >= 0 && !partMeta[lastStepIdx].key.startsWith('step:')) lastStepIdx--;
        if (lastStepIdx + 1 < partMeta.length) partMeta.splice(lastStepIdx + 1);
        openTextParts.clear();
        openReasoningParts.clear();
        enqueueRaw(raw);
        return;
      }
      case 'finish-step':
      case 'message-metadata':
      case 'finish': {
        enqueueRaw(raw);
        return;
      }
      case 'abort': {
        abort();
        return;
      }
      case 'error': {
        fail(String(raw.errorText || 'Stream error'));
        return;
      }
      default: {
        if (typeof raw.type === 'string' && raw.type.startsWith('data-')) {
          if (raw.type === 'data-translation' && !raw.data?.cleared) hadVisibleOutput = true;
          if (raw.type === 'data-ask-user') {
            hadVisibleOutput = true;
            if (raw.data?.status === 'pending') pendingAskById.set(String(raw.id), raw.data);
            else pendingAskById.delete(String(raw.id));
          }
          const dataKey = raw.id != null ? `${raw.type}:${raw.id}` : undefined;
          if (!dataKey || !dataMetaByKey.has(dataKey)) {
            const metaIndex = partMeta.length;
            partMeta.push({ key: dataKey ?? `${raw.type}:${++seq}` });
            if (dataKey) dataMetaByKey.set(dataKey, metaIndex);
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
    for (const openId of Array.from(openTextParts.keys())) endTextInternal(openId);
    push({ type: 'data-ask-user', id, data } as ChatUIMessageChunk);
  }

  function pushTransientProgress(data: ProgressPartData) {
    if (closed) return;
    push({ type: 'data-progress', transient: true, data } as ChatUIMessageChunk);
  }

  function closeOpenBlocks(aborted: boolean, errorReason?: string) {
    flushBuffered();
    for (const openId of Array.from(openTextParts.keys())) endTextInternal(openId);
    for (const openId of Array.from(openReasoningParts.keys())) endReasoningInternal(openId, aborted);

    // Ensure running tools never stay spinning or get displayed as succeeded on abort/error.
    if (aborted || errorReason !== undefined) {
      const stopText = errorReason ?? safeLocale('thinking-card-stopped', 'Stopped');
      for (const [toolCallId, meta] of toolMetaById.entries()) {
        if (!meta.running) continue;
        meta.running = false;
        partMeta[meta.metaIndex] = { ...partMeta[meta.metaIndex], endedAt: now(), aborted };
        enqueueRaw({
          type: 'tool-output-error',
          toolCallId,
          errorText: stopText,
          ...(meta.dynamic ? { dynamic: true } : {}),
        } as ChatUIMessageChunk);
      }
      for (const [askId, askData] of Array.from(pendingAskById.entries())) {
        pendingAskById.delete(askId);
        sharedAskUserRegistry.cancel(askData.requestId);
        enqueueRaw({
          type: 'data-ask-user',
          id: askId,
          data: { ...askData, status: 'cancelled' },
        } as ChatUIMessageChunk);
      }
    }
  }

  function finish(metadata?: Partial<ChatMessageMetadata>) {
    if (closed) return;
    closeOpenBlocks(false);
    enqueueRaw({
      type: 'finish',
      finishReason: 'stop',
      messageMetadata: {
        sessionId: options.sessionId,
        requestId: options.requestId,
        messageId: options.messageId,
        backend: options.backend,
        sourceLabel: options.sourceLabel,
        translationPreview: options.translationPreview,
        completed: true,
        ...metadata,
      },
    } as ChatUIMessageChunk);
    closed = true;
    streamController.close();
  }

  function abort(metadata?: Partial<ChatMessageMetadata>) {
    if (closed) return;
    closeOpenBlocks(true);
    enqueueRaw({
      type: 'finish',
      finishReason: 'other',
      messageMetadata: {
        sessionId: options.sessionId,
        requestId: options.requestId,
        messageId: options.messageId,
        backend: options.backend,
        sourceLabel: options.sourceLabel,
        translationPreview: options.translationPreview,
        completed: true,
        aborted: true,
        ...metadata,
      },
    } as ChatUIMessageChunk);
    closed = true;
    streamController.close();
  }

  function fail(errorText: string, metadata?: Partial<ChatMessageMetadata>) {
    if (closed) return;
    closeOpenBlocks(false, errorText);
    enqueueRaw({
      type: 'message-metadata',
      messageMetadata: {
        sessionId: options.sessionId,
        requestId: options.requestId,
        messageId: options.messageId,
        backend: options.backend,
        sourceLabel: options.sourceLabel,
        translationPreview: options.translationPreview,
        completed: true,
        error: errorText,
        ...metadata,
      },
    } as ChatUIMessageChunk);
    closed = true;
    streamController.close();
  }

  return {
    stream,
    getPartMetaSnapshot: () => partMeta.slice(),
    push,
    pushTextDelta: (id, delta, phase) => push({ type: 'text-delta', id, delta } as ChatUIMessageChunk, phase ? { phase } : undefined),
    endText: (id) => {
      flushBuffered();
      endTextInternal(id);
    },
    markTextSuperseded: (id) => {
      const idx = textMetaById.get(id);
      if (idx !== undefined) {
        partMeta[idx] = { ...partMeta[idx], superseded: true };
      }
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
    finish,
    abort,
    fail,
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
    stream: ReadableStream<any> | AsyncIterable<any>;
    tools?: Record<string, any>;
    abortSignal?: AbortSignal;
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

function toReadableStream<T>(input: ReadableStream<T> | AsyncIterable<T>): ReadableStream<T> {
  if (typeof (input as any).getReader === 'function') return input as ReadableStream<T>;
  const iterator = (input as AsyncIterable<T>)[Symbol.asyncIterator]();
  return new ReadableStream<T>({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

function createInitialSnapshot(options: OrderedUIChunkStreamOptions): ChatMessageSnapshot {
  return {
    revision: 0,
    message: {
      id: options.messageId,
      role: 'assistant',
      parts: [],
      metadata: {
        sessionId: options.sessionId,
        requestId: options.requestId,
        messageId: options.messageId,
        backend: options.backend,
        sourceLabel: options.sourceLabel,
        translationPreview: options.translationPreview,
      },
    },
    partMeta: [],
    answerMarkdown: '',
    started: false,
    complete: false,
    aborted: false,
  };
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
  let latestSnapshot: ChatMessageSnapshot = createInitialSnapshot(options);

  const chunks = createOrderedUIChunkStream({
    ...options,
    onTransientProgress(progress) {
      transientStatus = progress.status || undefined;
      options.onTransientProgress?.(progress);
      if (!latestSnapshot.complete) {
        latestSnapshot = {
          ...latestSnapshot,
          revision: ++revision,
          transientStatus,
        };
        options.onSnapshot?.(latestSnapshot);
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

        const partMeta = chunks.getPartMetaSnapshot();
        const provisional: ChatMessageSnapshot = {
          revision: ++revision,
          message: uiMessage,
          partMeta,
          transientStatus,
          answerMarkdown: '',
          started: chunks.hadVisibleOutput || uiMessage.parts.some((p) => p.type !== 'step-start'),
          complete,
          aborted,
          error,
          usage: meta.usage,
        };
        const presentation = deriveMessagePresentation(provisional, translate);
        latestSnapshot = {
          ...provisional,
          answerMarkdown: presentation.answerMarkdown,
          historyMarkdown: presentation.historyMarkdown,
          previewText: complete ? presentation.answerMarkdown.replace(/\s+/g, ' ').trim() : undefined,
        };
        options.onSnapshot?.(latestSnapshot);
      }
    } catch (error) {
      const errText = error instanceof Error ? error.message : String(error);
      transientStatus = undefined;
      latestSnapshot = {
        ...latestSnapshot,
        revision: ++revision,
        transientStatus: undefined,
        complete: true,
        error: latestSnapshot.error ?? errText,
      };
      options.onSnapshot?.(latestSnapshot);
    }
    return latestSnapshot;
  })();

  async function pumpSdkStream(params: {
    stream: ReadableStream<any> | AsyncIterable<any>;
    tools?: Record<string, any>;
    abortSignal?: AbortSignal;
    isCurrent?: () => boolean;
    formatError?: (error: unknown) => string;
    deferContextOverflow?: boolean;
    hasSideEffect?: () => boolean;
    isContextOverflow?: (error: unknown) => boolean;
  }) {
    let rawError: unknown;
    let aborted = false;
    let contextOverflowBeforeOutput = false;
    let firstRawEventReceived = false;
    let rawStreamError: unknown;

    // Normalize legacy test stubs that yield `text-delta` with `text` and no `id`/`text-start`.
    const sourceStream = toReadableStream(params.stream);
    let syntheticTextOpen = false;
    let syntheticTextSeq = 0;
    let syntheticReasoningOpen = false;
    let syntheticReasoningSeq = 0;

    const normalizedSdkStream = new ReadableStream<any>({
      async start(ctrl) {
        const reader = sourceStream.getReader();
        try {
          for (;;) {
            if (params.abortSignal?.aborted || (params.isCurrent && !params.isCurrent())) {
              aborted = true;
              await reader.cancel().catch(() => undefined);
              ctrl.close();
              return;
            }
            const { value: part, done: streamDone } = await reader.read();
            if (params.abortSignal?.aborted || (params.isCurrent && !params.isCurrent())) {
              aborted = true;
              await reader.cancel().catch(() => undefined);
              ctrl.close();
              return;
            }
            if (streamDone) {
              if (syntheticTextOpen) {
                ctrl.enqueue({ type: 'text-end', id: `syn-txt-${syntheticTextSeq}` });
                syntheticTextOpen = false;
              }
              if (syntheticReasoningOpen) {
                ctrl.enqueue({ type: 'reasoning-end', id: `syn-r-${syntheticReasoningSeq}` });
                syntheticReasoningOpen = false;
              }
              ctrl.close();
              return;
            }
            firstRawEventReceived = true;
            if (!part || typeof part !== 'object') continue;
            if (part.type === 'abort') {
              aborted = true;
              ctrl.close();
              return;
            }
            if (part.type === 'error') {
              rawError = part.error ?? part;
              if (params.deferContextOverflow && !chunks.hadVisibleOutput && !params.hasSideEffect?.() && params.isContextOverflow?.(rawError)) {
                contextOverflowBeforeOutput = true;
                ctrl.close();
                return;
              }
              ctrl.enqueue(part);
              return;
            }
            // Close synthetic open text on non-text boundaries for legacy mock streams.
            if (syntheticTextOpen && part.type !== 'text-delta' && part.type !== 'text-end') {
              ctrl.enqueue({ type: 'text-end', id: `syn-txt-${syntheticTextSeq}` });
              syntheticTextOpen = false;
            }
            if (syntheticReasoningOpen && part.type !== 'reasoning-delta' && part.type !== 'reasoning-end') {
              ctrl.enqueue({ type: 'reasoning-end', id: `syn-r-${syntheticReasoningSeq}` });
              syntheticReasoningOpen = false;
            }

            if (part.type === 'text-delta' && !part.id) {
              if (!syntheticTextOpen) {
                syntheticTextOpen = true;
                syntheticTextSeq++;
                ctrl.enqueue({ type: 'text-start', id: `syn-txt-${syntheticTextSeq}` });
              }
              ctrl.enqueue({ ...part, id: `syn-txt-${syntheticTextSeq}` });
              continue;
            }
            if (part.type === 'reasoning-start' && !part.id) {
              syntheticReasoningOpen = true;
              syntheticReasoningSeq++;
              ctrl.enqueue({ ...part, id: `syn-r-${syntheticReasoningSeq}` });
              continue;
            }
            if (part.type === 'reasoning-delta' && !part.id) {
              if (!syntheticReasoningOpen) {
                syntheticReasoningOpen = true;
                syntheticReasoningSeq++;
                ctrl.enqueue({ type: 'reasoning-start', id: `syn-r-${syntheticReasoningSeq}` });
              }
              ctrl.enqueue({ ...part, id: `syn-r-${syntheticReasoningSeq}` });
              continue;
            }
            if (part.type === 'reasoning-end' && !part.id && syntheticReasoningOpen) {
              syntheticReasoningOpen = false;
              ctrl.enqueue({ ...part, id: `syn-r-${syntheticReasoningSeq}` });
              continue;
            }
            ctrl.enqueue(part);
          }
        } catch (err) {
          rawStreamError = err;
          if (params.abortSignal?.aborted || (err as any)?.name === 'AbortError' || (err as any)?.name === 'AI_AbortError') {
            aborted = true;
            ctrl.close();
          } else {
            rawError = err;
            if (params.deferContextOverflow && !chunks.hadVisibleOutput && !params.hasSideEffect?.() && params.isContextOverflow?.(err)) {
              contextOverflowBeforeOutput = true;
              ctrl.close();
            } else {
              ctrl.error(err);
            }
          }
        } finally {
          reader.releaseLock();
        }
      },
    });

    const uiChunkStream = toUIMessageStream({
      stream: normalizedSdkStream,
      tools: params.tools as any,
      sendReasoning: true,
      sendSources: true,
      sendStart: false,
      sendFinish: false,
      onError: (err) => {
        rawError ??= err;
        return params.formatError ? params.formatError(err) : err instanceof Error ? err.message : String(err);
      },
    });

    const chunkReader = uiChunkStream.getReader();
    try {
      for (;;) {
        if (params.abortSignal?.aborted || (params.isCurrent && !params.isCurrent())) {
          aborted = true;
          await chunkReader.cancel().catch(() => undefined);
          break;
        }
        const { value, done: uiDone } = await chunkReader.read();
        if (params.abortSignal?.aborted || (params.isCurrent && !params.isCurrent())) {
          aborted = true;
          await chunkReader.cancel().catch(() => undefined);
          break;
        }
        if (uiDone) break;
        if (value.type === 'error') {
          rawError ??= new Error(value.errorText);
          break;
        }
        if (value.type === 'abort') {
          aborted = true;
          break;
        }
        chunks.push(value as ChatUIMessageChunk);
      }
    } catch (err) {
      if (params.abortSignal?.aborted || (err as any)?.name === 'AbortError' || (err as any)?.name === 'AI_AbortError') {
        aborted = true;
      } else {
        rawError ??= err;
      }
    } finally {
      chunkReader.releaseLock();
    }

    if (rawStreamError && !aborted && !rawError) rawError = rawStreamError;
    if (!aborted && !rawError && params.abortSignal?.aborted && firstRawEventReceived) aborted = true;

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
