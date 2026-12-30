// SPDX-License-Identifier: AGPL-3.0-only
import { consumeStream, Output, parsePartialJson, streamText, type LanguageModel, type ModelMessage, type TextStreamPart, type ToolSet } from 'ai';
import { getPref } from '../../utils/prefs';
import type { ModelSelect } from '../../utils/providers';
import {
  extractTranslationFallback,
  normalizeTranslationResultCandidate,
  repairTranslationResult,
  translationWireSchema,
  type TranslationRequestMeta,
  type TranslationResult,
} from '../../utils/translation';
import { buildApiTurnTokenUsage } from '../../utils/tokenUsage';
import { toTranslationData, type UnifiedStreamRunner } from '../uiMessageStream';
import { isCurrentRequest, type RequestToken } from '../turnHistory';
import type { Session, TokenUsage } from '../chatManager';
import { buildErrorMessage, isJsonResponseFormatCompatibilityError, classifyLLMError, sdkTimeoutError } from './errors';
import { apiTurn, debugLog, readStepUsage, requireCurrent, type StepUsageSource, type ApiCallbacks } from './runtime';
import {
  buildTimeoutConfig,
  buildModelSettings,
  buildRequestSettings,
  isQwenMtModel,
  resolveTranslationThinkingEffort,
  type SdkReasoningOption,
  type ReasoningEffort,
} from './provider';

/** Models/providers that rejected response_format=json_object / json_schema this session. */
const STRUCTURED_OUTPUT_UNSUPPORTED_MODELS = new Set<string>();
export function clearStructuredOutputUnsupportedCache(): void {
  STRUCTURED_OUTPUT_UNSUPPORTED_MODELS.clear();
}

export type TranslationAttempt = {
  output?: TranslationResult;
  rawText: string;
  plainText: boolean;
  partialTranslatedText?: string;
  partialOutput?: Record<string, any>;
  usage?: TokenUsage;
};

type TranslationAttemptParams = {
  model: LanguageModel;
  modelSelection: ModelSelect;
  messages: ModelMessage[];
  session: Session;
  token?: RequestToken;
  runner?: UnifiedStreamRunner;
  translationId?: string;
  providerOptions: Record<string, any>;
  reasoning?: SdkReasoningOption;
  maxOutputTokens?: number;
  strict: boolean;
  selectedText: string;
  targetLanguage?: string;
  effort?: ReasoningEffort;
};

export async function executeTranslationTurn(
  params: ApiCallbacks & {
    model: LanguageModel;
    modelSelection: ModelSelect;
    messages: ModelMessage[];
    session: Session;
    request: TranslationRequestMeta;
    token?: RequestToken;
    onResult?: (session: Session, output: TranslationResult) => void;
  }
): Promise<TranslationResult> {
  const { session, request, modelSelection, model, messages } = params;
  const token = params.token ?? session.ensureRequestToken();
  const { runner, finish } = apiTurn(session, token, params);
  const translationId = 'tr:' + token.requestId;
  try {
    requireCurrent(session, token);
    const depth = getPref('translate.thinkingDepth') === 'follow-chat' ? 'follow-chat' : 'minimum';
    const effort = resolveTranslationThinkingEffort(depth, session.pending.thinkingEffortOverride ?? session.thinkingEffort, modelSelection);
    const { output, usage } = await translate({
      model,
      modelSelection,
      messages,
      session,
      token,
      runner,
      translationId,
      effort,
      selectedText: request.selectedText,
      targetLanguage: request.targetLanguage,
      ...buildRequestSettings(modelSelection, effort),
    });
    requireCurrent(session, token);
    runner.chunks.pushTranslation(translationId, {
      data: toTranslationData(output),
      isToolTranslation: false,
      final: true,
      markdown: output.translatedText,
    });
    const snapshot = await finish({ usage, beforeCommit: () => params.onResult?.(session, output) });
    if (snapshot.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (snapshot.error !== undefined) throw new Error(snapshot.error);
    return output;
  } catch (error) {
    const aborted = !isCurrentRequest(session, token) || classifyLLMError(error).kind === 'aborted';
    await finish(aborted ? { aborted: true } : { error: buildErrorMessage(error) });
    throw error;
  }
}

function textResult(params: Pick<TranslationAttemptParams, 'selectedText' | 'targetLanguage'>, translatedText: string): TranslationResult {
  return { textType: 'text', originalText: params.selectedText, targetLanguage: params.targetLanguage, translatedText };
}

async function translate(
  params: Omit<TranslationAttemptParams, 'strict'> & { token: RequestToken }
): Promise<{ output: TranslationResult; usage?: TokenUsage }> {
  const { selectedText, targetLanguage, session, token, modelSelection } = params;
  const qwen = isQwenMtModel(modelSelection);
  const key = getModelKey(modelSelection);
  const attempts: TranslationAttempt[] = [];
  let usage: TokenUsage | undefined;
  for (const strict of [false, true]) {
    const input = { ...params, strict };
    let attempt: TranslationAttempt;
    if (qwen || STRUCTURED_OUTPUT_UNSUPPORTED_MODELS.has(key)) {
      attempt = await createTranslationAttempt(input, false);
    } else {
      try {
        attempt = await createTranslationAttempt(input, true);
      } catch (error) {
        requireCurrent(session, token);
        if (!isJsonResponseFormatCompatibilityError(error)) throw error;
        STRUCTURED_OUTPUT_UNSUPPORTED_MODELS.add(key);
        debugLog('[zaibar-translation] response_format unsupported, using JSON text for ' + key);
        attempt = await createTranslationAttempt(input, false);
      }
    }
    requireCurrent(session, token);
    usage = attempt.usage ?? usage;
    if (attempt.output) return { output: normalizeTranslationFinal(attempt.output, selectedText, targetLanguage), usage };
    const plain = attempt.plainText && extractTranslationFallback(attempt.rawText);
    if (plain && !strict) return { output: textResult(params, plain), usage };
    attempts.push(attempt);
  }
  const [first, second] = attempts;
  const partial = pickBestPartialTranslation(first.partialOutput, second.partialOutput, selectedText, targetLanguage);
  if (partial) return { output: partial, usage };
  const fallback =
    first.partialTranslatedText ??
    second.partialTranslatedText ??
    extractTranslationFallback(first.rawText) ??
    extractTranslationFallback(second.rawText);
  if (!fallback) throw new Error('The model did not return a usable translation.');
  return { output: textResult(params, fallback), usage };
}

interface TranslationStreamSource extends StepUsageSource {
  stream: ReadableStream<TextStreamPart<ToolSet>>;
  partialOutputStream?: ReadableStream<unknown>;
  output?: PromiseLike<unknown>;
}

/**
 * Consume a translation stream. When `structured` is true and AI SDK 7's
 * `partialOutputStream` is available, both `result.stream` (for reasoning,
 * abort, error, and fallback raw text) and `result.partialOutputStream` (for
 * typed partial objects) are consumed concurrently with coordinated
 * cancellation so neither tee branch stalls or leaks.
 */
export async function consumeTranslationStream(
  result: TranslationStreamSource,
  params: TranslationAttemptParams,
  structured: boolean,
  getAbortReason?: () => unknown
): Promise<TranslationAttempt> {
  const controller = params.token?.abortController ?? params.session.pending.abortController;
  const signal = controller?.signal;
  const isCurrent = () =>
    params.token ? isCurrentRequest(params.session, params.token) : !signal?.aborted && params.session.pending.abortController === controller;
  const runner = params.runner ?? params.session.pending.streamRunner;
  const translationId = params.translationId ?? `tr:${params.token?.requestId ?? 0}`;
  const reasoningId = `tr-r:${params.token?.requestId ?? 0}:${params.strict ? '2' : '1'}`;

  let rawText = '';
  let plainText = false;
  let partialTranslatedText: string | undefined;
  let partialOutput: Record<string, any> | undefined;
  let reasoning = false;
  let streamError: unknown;
  let aborted = false;

  const qwen = isQwenMtModel(params.modelSelection) ? createQwenMtStreamState() : undefined;
  const partialStream = structured ? result.partialOutputStream : undefined;
  const shared = new AbortController();
  function cancel() {
    aborted = true;
    shared.abort();
  }
  function check() {
    if (aborted || !isCurrent()) throw new DOMException('Cancelled', 'AbortError');
  }
  const fail = (error: unknown) => {
    streamError ??= error;
    shared.abort();
  };
  async function drain<T>(stream: ReadableStream<T>, consume: (value: T) => void | Promise<void>) {
    try {
      await consumeStream({
        stream: stream.pipeThrough(
          new TransformStream<T, never>({
            transform(value) {
              check();
              return consume(value);
            },
          })
        ),
        abortSignal: shared.signal,
        onError: fail,
      });
    } catch (error) {
      fail(error);
    }
  }
  const chunks = runner?.chunks;
  function publish(value: Record<string, unknown>) {
    if (shared.signal.aborted || !isCurrent() || !chunks || chunks.closed) return;
    chunks.pushTranslation(translationId, {
      data: toTranslationData({
        ...value,
        originalText: params.selectedText,
        ...(params.targetLanguage ? { targetLanguage: params.targetLanguage } : {}),
      }),
      isToolTranslation: false,
      final: false,
    });
  }
  function partial(value: unknown) {
    if (plainText || !value || typeof value !== 'object' || Array.isArray(value)) return;
    const fields = Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
    if (!Object.keys(fields).length) return;
    partialOutput = fields;
    if (typeof fields.translatedText === 'string' && fields.translatedText.trim()) partialTranslatedText = fields.translatedText;
    publish(fields);
  }
  function endReasoning() {
    if (reasoning && !chunks?.closed) chunks?.pushReasoningEnd(reasoningId, aborted || !isCurrent());
    reasoning = false;
  }
  async function event(part: TextStreamPart<ToolSet>) {
    switch (part.type) {
      case 'abort': {
        const timeout = sdkTimeoutError(getAbortReason?.() ?? part.reason);
        return timeout ? fail(timeout) : cancel();
      }
      case 'error':
        return fail(part.error ?? part);
      case 'reasoning-start':
      case 'reasoning-delta':
        if (!reasoning) chunks?.pushReasoningStart(reasoningId);
        reasoning = true;
        if (part.type === 'reasoning-delta') chunks?.pushReasoningDelta(reasoningId, part.text);
        return;
      case 'reasoning-end':
        return endReasoning();
      case 'text-delta':
        endReasoning();
        if (qwen) {
          consumeQwenMtStreamChunk(qwen, part.text);
          rawText = qwen.text;
        } else rawText += part.text;
        plainText ||= !!qwen || classifyTranslationStreamPrefix(rawText) === 'plain';
        if (plainText) {
          const text = qwen ? rawText : rawText.trimStart();
          if (text.trim()) publish(textResult(params, text));
        } else if (!partialStream) {
          const start = rawText.indexOf('{');
          const parsed = await parsePartialJson(rawText.slice(Math.max(0, start)));
          check();
          partial(parsed.value);
        }
    }
  }

  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (signal?.aborted) cancel();
    await Promise.all([drain(result.stream, event), partialStream && drain(partialStream, partial)]);
    check();
    if (streamError) throw streamError;
    let output: TranslationResult | undefined;
    if (qwen) {
      rawText = finalizeQwenMtStream(qwen, qwenMtUsesIncrementalOutput(params.modelSelection));
      if (!rawText.trim()) throw new Error('The Qwen-MT model returned an empty translation.');
      output = textResult(params, rawText);
    } else {
      if (structured) {
        try {
          output = normalizeTranslationResultCandidate(await result.output, params.selectedText);
        } catch (error) {
          debugLog('[zaibar-translation] schema validation: ' + classifyLLMError(error).kind);
        }
      }
      output ??= repairTranslationResult(rawText);
    }
    check();
    const { totalUsage, finalStepUsage } = await readStepUsage(result);
    check();
    return { output, rawText, plainText, partialTranslatedText, partialOutput, usage: buildApiTurnTokenUsage({ totalUsage, finalStepUsage }) };
  } finally {
    signal?.removeEventListener('abort', cancel);
    shared.abort();
    endReasoning();
  }
}

async function createTranslationAttempt(params: TranslationAttemptParams, structured: boolean): Promise<TranslationAttempt> {
  const qwen = isQwenMtModel(params.modelSelection);
  const prompt = qwen
    ? { messages: [{ role: 'user' as const, content: buildQwenMtPrompt(params.targetLanguage ?? '', params.selectedText) }] }
    : buildDedicatedTranslationPrompt(params.messages, params.strict, !structured);
  let callbackError: unknown;
  let abortReason: unknown;
  const result = streamText({
    model: params.model,
    ...prompt,
    abortSignal: params.token?.abortController?.signal ?? params.session.pending.abortController?.signal,
    timeout: buildTimeoutConfig({ kind: 'translation', effort: qwen ? 'none' : params.effort }),
    ...buildModelSettings(params.modelSelection),
    reasoning: qwen ? undefined : params.reasoning,
    maxOutputTokens: params.maxOutputTokens,
    providerOptions: params.providerOptions,
    maxRetries: 2,
    streamRetries: 0,
    ...(structured
      ? { output: Output.object({ schema: translationWireSchema, name: 'translation_result', description: 'A classified translation result.' }) }
      : {}),
    onAbort: ({ reason }) => {
      abortReason = reason;
    },
    onError: ({ error }) => {
      callbackError = error;
    },
  });
  const attempt = await consumeTranslationStream(result, params, structured, () => abortReason);
  if (callbackError) throw callbackError;
  return attempt;
}
export type TranslationStreamPrefixKind = 'pending' | 'structured' | 'plain';

/** Classify a streamed translation locally before exposing any raw JSON. */
export function classifyTranslationStreamPrefix(rawText: string): TranslationStreamPrefixKind {
  const value = rawText.trimStart();
  if (!value) return 'pending';
  if (value.startsWith('{') || value.startsWith('[')) return 'structured';

  // Wait while a possible Markdown JSON fence is still incomplete. Once the
  // opening fence is known, keep it hidden and let the JSON repair path parse it.
  const lower = value.toLowerCase();
  if ('```json'.startsWith(lower)) return 'pending';
  if (lower.startsWith('```')) return 'structured';
  return 'plain';
}

function pickBestPartialTranslation(
  first: Record<string, any> | undefined,
  second: Record<string, any> | undefined,
  selectedText: string,
  targetLanguage?: string
): TranslationResult | undefined {
  const candidates = [first, second]
    .filter((value): value is Record<string, any> => Boolean(value))
    .sort((a, b) => String(b.translatedText ?? '').length - String(a.translatedText ?? '').length);
  for (const candidate of candidates) {
    const parsed = normalizeTranslationResultCandidate(candidate, selectedText);
    if (parsed) return normalizeTranslationFinal(parsed, selectedText, targetLanguage);
  }
  return undefined;
}

function buildDedicatedTranslationPrompt(messages: ModelMessage[], strict: boolean, jsonTextFallback: boolean) {
  const sourceSystem = messages.find((message) => message.role === 'system');
  const baseSystem = sourceSystem && typeof sourceSystem.content === 'string' ? sourceSystem.content : 'You are a dedicated translation engine.';
  const contract = [
    baseSystem,
    '',
    '# JSON output contract',
    'Return exactly one JSON object and nothing else. Do not use Markdown fences, commentary, or surrounding prose.',
    jsonTextFallback
      ? 'Required fields: "textType" and "translatedText". "originalText" and "targetLanguage" are optional.'
      : 'Include every schema field. Use "" for inapplicable string fields and [] when there are no other meanings.',
    '"textType" must be "word", "abbreviation", or "text".',
    'Write all translatable natural-language fields in the requested target language, including "translatedText", "explanation", and every "otherMeanings[].translatedText". Keep only "originalText", source-language "pronunciation", source-language "fullForm", and English POS abbreviations untranslated.',
    'For "word", "translatedText" must be a concise dictionary-style equivalent in the target language, never the original word or an explanatory sentence.',
    'For "word", include the source-language "pronunciation" and English-abbreviated "pos" when available.',
    'For "word", explain only specialized, technical, domain-specific, idiomatic, or non-literal meanings, or meanings that "translatedText" alone cannot adequately convey. Avoid boilerplate such as "in this context".',
    'Every "pos" must use a conventional English abbreviation such as "n.", "v.", "vt.", "vi.", "adj.", "adv.", "prep.", "pron.", or "conj."; never use a full word or a translated label.',
    'If present, "otherMeanings" must be an array of objects shaped exactly as {"pos":"...","translatedText":["..."]}; "translatedText" must be a non-empty array of strings.',
    'For "abbreviation", both "fullForm" and "explanation" are required. Keep "fullForm" in its source language and write "translatedText" and "explanation" in the requested target language.',
    'For "text", return a fluent, accurate, academic translation. Dictionary fields do not apply.',
    'If the source is or may be a list (for example, it contains bullets such as •, ◦, □, ■, , or ; numbering; repeated short items; or a heading followed by items), preserve it as Markdown in "translatedText" instead of merging it into prose.',
    'Use "- " for unordered Markdown list items, preserve the heading separately, and use nested Markdown indentation when different bullet symbols or source indentation imply subitems.',
    jsonTextFallback ? 'Produce the JSON object as ordinary streamed text while obeying this contract.' : '',
    strict ? 'This is a retry: ensure the JSON object is complete, valid, and contains a non-empty "translatedText".' : '',
  ]
    .filter(Boolean)
    .join('\n');

  // AI SDK 7 recommends top-level `instructions`. Translation deliberately
  // excludes prior assistant and history turns.
  const userMessages = messages.filter((message) => message.role === 'user');
  const latestUserMessage = userMessages[userMessages.length - 1];
  return {
    instructions: contract,
    messages: latestUserMessage ? [latestUserMessage] : [],
  };
}

function getModelKey(selection: ModelSelect): string {
  return `${selection.providerId}::${selection.modelId}`;
}

function normalizeTranslationFinal(output: TranslationResult, selectedText: string, targetLanguage?: string): TranslationResult {
  const normalized = normalizeTranslationResultCandidate(output, selectedText) ?? ({ ...output, originalText: selectedText } as TranslationResult);
  if (targetLanguage && !normalized.targetLanguage) {
    return { ...normalized, targetLanguage };
  }
  return normalized;
}

export function qwenMtUsesIncrementalOutput(selection: Pick<ModelSelect, 'modelId'>): boolean {
  const modelId = selection.modelId.trim().toLowerCase();
  return !/^qwen-mt-(?:plus|turbo)(?:$|[-_.])/.test(modelId);
}

type QwenMtStreamMode = 'append' | 'replace';

type QwenMtStreamState = {
  mode?: QwenMtStreamMode;
  lastChunk: string;
  appendText: string;
  replaceText: string;
  text: string;
};

function createQwenMtStreamState(): QwenMtStreamState {
  return { lastChunk: '', appendText: '', replaceText: '', text: '' };
}

function consumeQwenMtStreamChunk(state: QwenMtStreamState, chunk: string): void {
  if (!chunk) return;

  const previousChunk = state.lastChunk;
  state.appendText += chunk;
  state.replaceText = chunk;

  if (!state.mode && previousChunk) {
    if (chunk.length > previousChunk.length && chunk.startsWith(previousChunk)) {
      state.mode = 'replace';
    } else if (chunk !== previousChunk) {
      state.mode = 'append';
    }
  }

  state.lastChunk = chunk;
  state.text = state.mode === 'append' ? state.appendText : state.replaceText;
}

function finalizeQwenMtStream(state: QwenMtStreamState, fallbackIncremental: boolean): string {
  if (!state.mode) {
    state.mode = fallbackIncremental ? 'append' : 'replace';
    state.text = state.mode === 'append' ? state.appendText : state.replaceText;
  }
  return state.text;
}

export function mergeQwenMtStreamChunks(chunks: string[], fallbackIncremental: boolean): { mode: QwenMtStreamMode; text: string } {
  const state = createQwenMtStreamState();
  for (const chunk of chunks) consumeQwenMtStreamChunk(state, chunk);
  const text = finalizeQwenMtStream(state, fallbackIncremental);
  return { mode: state.mode!, text };
}

export function buildQwenMtPrompt(targetLanguage: string, selectedText: string): string {
  const normalizedLanguage = targetLanguage.trim();
  const displayLanguage = getLanguageDisplayName(normalizedLanguage);
  const languageInstruction =
    displayLanguage && displayLanguage !== normalizedLanguage ? `${displayLanguage} (${normalizedLanguage})` : displayLanguage;
  return [
    `Translate the following text into ${languageInstruction || 'the requested target language'}.`,
    'Return only the translation. Do not add explanations, labels, quotation marks, or commentary.',
    '# Text to translate',
    selectedText,
  ].join('\n\n');
}

function getLanguageDisplayName(language: string): string {
  if (!language) return '';
  try {
    const displayNames = new Intl.DisplayNames(['en'], { type: 'language' });
    return displayNames.of(language) ?? language;
  } catch {
    return language;
  }
}
