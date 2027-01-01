import {
  extractSummary,
  groupMessageExchanges,
  isSummaryMessage,
  mapToolResults,
  markSummaryMessage,
  splitMessages,
  type ModelMessage,
  type ToolResultPart,
} from 'ai';

type ToolResultOutput = ToolResultPart['output'];

export const COMPACTION_SUMMARY_MAX_TOKENS = 4096;
export const COMPACTION_TOOL_OUTPUT_LIMIT = 2000;
export const PRUNE_HISTORICAL_TOOL_OUTPUT_LIMIT = 4000;
export const IMAGE_TOKEN_ESTIMATE = 1200;
export const CHECKPOINT_MARKER = '<context-checkpoint>';

export interface ContextCheckpoint {
  summary: string;
  coveredThroughTurnId?: string;
  createdAt: number;
  recentTail: ModelMessage[];
}

export interface ContextBudget {
  estimatedInputTokens: number;
  outputAllowance: number;
  bufferTokens: number;
  thresholdTokens: number;
  shouldCompact: boolean;
}

export interface CompactionPlan {
  head: ModelMessage[];
  tail: ModelMessage[];
  previousSummary?: string;
  /** True when the split happened inside an ultra-long single Agent user turn. */
  intraTurn?: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function estimateTextTokens(text: string): number {
  let ascii = 0;
  let nonAscii = 0;
  for (const char of text) {
    if (char.charCodeAt(0) <= 0x7f) ascii++;
    else nonAscii++;
  }
  return Math.ceil(ascii / 4 + nonAscii / 1.5);
}

function estimateValueTokens(value: unknown): number {
  if (typeof value === 'string') return estimateTextTokens(value);
  if (value == null) return 0;
  if (Array.isArray(value)) {
    return value.reduce((total, part: any) => {
      if (
        part?.type === 'image' ||
        part?.type === 'file' ||
        part?.type === 'reasoning-file' ||
        part?.type === 'file-data' ||
        part?.type === 'image-data' ||
        part?.type === 'media'
      ) {
        return total + IMAGE_TOKEN_ESTIMATE;
      }
      if (part?.type === 'tool-result' && part.output?.type === 'content' && Array.isArray(part.output.value)) {
        return total + 16 + estimateValueTokens(part.output.value);
      }
      return total + estimateValueTokens(part);
    }, 0);
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, any>;
    if (obj.type === 'content' && Array.isArray(obj.value)) {
      return estimateValueTokens(obj.value);
    }
    try {
      return estimateTextTokens(JSON.stringify(value));
    } catch (_error) {
      return 64;
    }
  }
  return estimateTextTokens(String(value));
}

export function estimateMessagesTokens(messages: readonly ModelMessage[], tools?: Record<string, unknown>): number {
  const messageTokens = messages.reduce((total, message: any) => total + 12 + estimateValueTokens(message.content), 0);
  return messageTokens + (tools ? estimateValueTokens(tools) : 0);
}

export function calculateContextBudget(params: {
  messages: readonly ModelMessage[];
  contextLimit?: number;
  outputAllowance?: number;
  tools?: Record<string, unknown>;
}): ContextBudget {
  const contextLimit = params.contextLimit ?? 0;
  const estimatedInputTokens = estimateMessagesTokens(params.messages, params.tools);
  const outputAllowance = Math.max(0, params.outputAllowance ?? 0);
  const bufferTokens = contextLimit > 0 ? clamp(Math.round(contextLimit * 0.15), 4096, 20000) : 0;
  const thresholdTokens = contextLimit > 0 ? Math.max(0, contextLimit - Math.max(outputAllowance, bufferTokens)) : Number.POSITIVE_INFINITY;
  return {
    estimatedInputTokens,
    outputAllowance,
    bufferTokens,
    thresholdTokens,
    shouldCompact: contextLimit > 0 && estimatedInputTokens > thresholdTokens,
  };
}

export function findRoundStarts(messages: readonly ModelMessage[]): number[] {
  const starts: number[] = [];
  for (let index = 0; index < messages.length; index++) {
    if (messages[index].role === 'user' && !isCheckpointMessage(messages[index])) starts.push(index);
  }
  return starts;
}

function getMessageText(message: ModelMessage | undefined): string | undefined {
  if (!message) return undefined;
  const content = (message as any).content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const texts = content.filter((part: any) => part?.type === 'text' && typeof part.text === 'string').map((part: any) => part.text);
    return texts.length ? texts.join('\n') : undefined;
  }
  return undefined;
}

function stripCheckpointTags(content: string): string {
  if (!content.startsWith(CHECKPOINT_MARKER)) return content.trim();
  return content
    .slice(CHECKPOINT_MARKER.length)
    .replace(/^\s*\n?/, '')
    .replace(/\n?<\/context-checkpoint>\s*$/, '')
    .trim();
}

/**
 * Detect both AI SDK 7 marked summary messages (`summary: true`) and legacy
 * `<context-checkpoint>` assistant messages whose serializer dropped extra fields.
 */
export function isCheckpointMessage(message: ModelMessage | undefined): boolean {
  if (!message) return false;
  if (isSummaryMessage(message)) return true;
  if (message.role !== 'assistant') return false;
  const text = getMessageText(message);
  return typeof text === 'string' && text.startsWith(CHECKPOINT_MARKER);
}

export function extractCheckpointSummary(message: ModelMessage | undefined): string | undefined {
  if (!isCheckpointMessage(message)) return undefined;
  const text = getMessageText(message);
  if (!text) return undefined;
  const stripped = stripCheckpointTags(text);
  return stripped || undefined;
}

/**
 * Create a compaction checkpoint message preserving the original `assistant`
 * role and `<context-checkpoint>` tags while marking it with AI SDK 7's
 * `markSummaryMessage` (`summary: true`).
 */
export function createCheckpointMessage(summary: string): ModelMessage {
  return markSummaryMessage({
    role: 'assistant',
    content: `${CHECKPOINT_MARKER}\n${summary.trim()}\n</context-checkpoint>`,
  }) as ModelMessage;
}

/**
 * Extract the latest compaction summary and remove all prior summary messages
 * using AI SDK 7's `extractSummary`, while remaining compatible with legacy
 * `<context-checkpoint>` messages whose `summary: true` flag was lost.
 */
export function extractLatestCheckpoint(messages: readonly ModelMessage[]): {
  previousSummary?: string;
  messages: ModelMessage[];
} {
  // Normalize legacy checkpoint messages in a shallow view without mutating inputs.
  const normalized = messages.map((message) => (isCheckpointMessage(message) && !isSummaryMessage(message) ? markSummaryMessage(message) : message));
  const extracted = extractSummary(normalized);
  return {
    previousSummary: extractCheckpointSummary(extracted.summary),
    messages: extracted.messages,
  };
}

/**
 * Compute how many trailing SDK exchanges cover the required user rounds.
 * Keeps our user-round semantics (1 round = 1 user prompt + all its tool steps
 * and assistant reply) while delegating actual boundary slicing to AI SDK 7's
 * `groupMessageExchanges` / `splitMessages` so tool-call/result and approval
 * exchanges are never broken.
 */
function selectNormalKeepExchanges(messages: readonly ModelMessage[], roundsToKeep: number): number {
  const exchanges = groupMessageExchanges(messages);
  const userExchangeIndices: number[] = [];
  for (let i = 0; i < exchanges.length; i++) {
    if (exchanges[i].kind === 'user') userExchangeIndices.push(i);
  }
  if (!userExchangeIndices.length) return exchanges.length;
  const lastUserExIdx = userExchangeIndices.at(-1)!;
  const currentRoundIsIncomplete = !exchanges.slice(lastUserExIdx + 1).some((ex) => ex.kind === 'assistant');
  const count = clamp(Math.floor(roundsToKeep), 1, 64) + (currentRoundIsIncomplete ? 1 : 0);
  const keepFromExchange = userExchangeIndices[Math.max(0, userExchangeIndices.length - count)];
  return exchanges.length - keepFromExchange;
}

function selectAgentKeepExchanges(messages: readonly ModelMessage[], targetTokens: number): number {
  const exchanges = groupMessageExchanges(messages);
  const userExchangeIndices: number[] = [];
  for (let i = 0; i < exchanges.length; i++) {
    if (exchanges[i].kind === 'user') userExchangeIndices.push(i);
  }
  if (!userExchangeIndices.length) return exchanges.length;
  const minimumExchangeIndex = userExchangeIndices[Math.max(0, userExchangeIndices.length - 2)];
  let keepFromExchange = minimumExchangeIndex;
  for (let index = userExchangeIndices.length - 3; index >= 0; index--) {
    const candidateExchange = userExchangeIndices[index];
    const startMsgIndex = exchanges[candidateExchange].startIndex;
    if (estimateMessagesTokens(messages.slice(startMsgIndex)) > targetTokens) break;
    keepFromExchange = candidateExchange;
  }
  return exchanges.length - keepFromExchange;
}

export function planContextCompaction(
  messages: readonly ModelMessage[],
  options: { mode: 'normal' | 'full-text' | 'agent'; contextRounds?: number; contextLimit?: number; force?: boolean }
): CompactionPlan | undefined {
  const { previousSummary, messages: withoutSummary } = extractLatestCheckpoint(messages);
  if (!withoutSummary.length) return undefined;

  const agentTargetTokens = clamp(Math.round((options.contextLimit ?? 64000) * 0.18), 8000, 24000);
  const keepRecentExchanges =
    options.mode === 'agent'
      ? selectAgentKeepExchanges(withoutSummary, agentTargetTokens)
      : selectNormalKeepExchanges(withoutSummary, options.contextRounds ?? 8);

  let split = splitMessages({
    messages: withoutSummary,
    keepRecentExchanges,
    keepCurrentTurn: true,
  });

  // When forced by a provider context-overflow error, local token/limit estimates
  // may be overly optimistic; fall back to keeping only the minimum recent rounds.
  if (options.force && split.older.length === 0) {
    const minKeepExchanges = options.mode === 'agent' ? selectAgentKeepExchanges(withoutSummary, 0) : selectNormalKeepExchanges(withoutSummary, 1);
    if (minKeepExchanges < keepRecentExchanges) {
      split = splitMessages({
        messages: withoutSummary,
        keepRecentExchanges: minKeepExchanges,
        keepCurrentTurn: true,
      });
    }
  }

  if (split.older.length > 0 && split.recent.length > 0) {
    return {
      head: [...split.custom, ...split.older],
      tail: split.recent,
      previousSummary,
    };
  }

  // Ultra-long single Agent turn: when there are no older completed user rounds
  // to summarize, compact older atomic tool exchanges within the current turn
  // while keeping the user's request and the most recent tool exchanges intact.
  if (options.mode === 'agent') {
    const roundStarts = findRoundStarts(withoutSummary);
    if (roundStarts.length === 1 && roundStarts[0] === 0 && withoutSummary.length > 3) {
      const openingUser = withoutSummary[0];
      const afterUser = withoutSummary.slice(1);
      const intraSplit = splitMessages({
        messages: afterUser,
        maxRecentTokens: agentTargetTokens,
        countTokens: (slice) => estimateMessagesTokens(slice),
        keepCurrentTurn: false,
      });
      if (intraSplit.older.length > 0 && intraSplit.recent.length > 0) {
        return {
          head: [openingUser, ...intraSplit.older],
          tail: [openingUser, ...intraSplit.recent],
          previousSummary,
          intraTurn: true,
        };
      }
    }
  }

  return undefined;
}

function truncateString(value: string, limit: number, notice = '…[truncated for compaction]'): string {
  return value.length <= limit ? value : `${value.slice(0, limit)}\n${notice}`;
}

const PRESERVED_PROVENANCE_KEYS = [
  'itemId',
  'attachmentId',
  'attachmentTitle',
  'title',
  'pageNumber',
  'page',
  'totalPages',
  'returnedPageRange',
  'remainingPageRange',
  'returnedLineRange',
  'remainingLineRange',
  'extractionComplete',
  'figureIndexComplete',
  'figureCount',
  'figureNumber',
  'pageNumbers',
  'startLine',
  'endLine',
  'totalLines',
  'line',
  'matches',
  'nextOffset',
  'remaining',
  'truncated',
  'total',
  'status',
  'doi',
  'warningCode',
  'fullTextDownloaded',
  'highConfidence',
  'requiresConfirmation',
  'error',
] as const;

function summarizeOversizedJsonToolOutput(value: unknown, limit: number, notice: string): any {
  if (value == null || typeof value !== 'object') {
    if (typeof value === 'string' && value.length > limit) return truncateString(value, limit, notice);
    return value;
  }
  const serialized = JSON.stringify(value);
  if (serialized.length <= limit) return value;

  if (Array.isArray(value)) {
    return {
      truncated: true,
      itemCount: value.length,
      preview: truncateString(serialized, limit, notice),
    };
  }

  const obj = value as Record<string, any>;
  const preserved: Record<string, any> = {};
  for (const key of PRESERVED_PROVENANCE_KEYS) {
    if (obj[key] !== undefined) preserved[key] = obj[key];
  }
  if (Array.isArray(obj.excerpts)) {
    preserved.excerptLocations = obj.excerpts.slice(0, 20).map((entry: any) => ({
      ...(entry?.attachmentId !== undefined ? { attachmentId: entry.attachmentId } : {}),
      ...(entry?.page !== undefined ? { page: entry.page } : {}),
      ...(entry?.line !== undefined ? { line: entry.line } : {}),
    }));
  }
  if (Array.isArray(obj.candidates)) {
    preserved.candidateCount = obj.candidates.length;
  }
  if (Array.isArray(obj.items)) {
    preserved.itemIds = obj.items
      .slice(0, 20)
      .map((entry: any) => entry?.itemId)
      .filter((id: unknown) => id !== undefined);
  }

  const preservedJson = JSON.stringify(preserved);
  const remainingBudget = Math.max(120, limit - preservedJson.length);
  if (typeof obj.text === 'string') {
    preserved.text = truncateString(obj.text, remainingBudget, notice);
  } else if (typeof obj.tree === 'string') {
    preserved.tree = truncateString(obj.tree, remainingBudget, notice);
  } else {
    preserved.preview = truncateString(serialized, remainingBudget, notice);
  }
  preserved._compacted = true;
  return preserved;
}

function compactToolResultOutput(output: ToolResultOutput, limit: number, notice: string): ToolResultOutput | undefined {
  if (!output || typeof output !== 'object') {
    if (typeof output === 'string' && (output as string).length > limit) {
      return truncateString(output as string, limit, notice) as any;
    }
    return undefined;
  }

  switch (output.type) {
    case 'text':
      if (output.value.length <= limit) return undefined;
      return { ...output, value: truncateString(output.value, limit, notice) };
    case 'error-text':
      if (output.value.length <= limit) return undefined;
      return { ...output, value: truncateString(output.value, limit, notice) };
    case 'json': {
      const serialized = JSON.stringify(output.value);
      if (serialized.length <= limit) return undefined;
      return { ...output, value: summarizeOversizedJsonToolOutput(output.value, limit, notice) };
    }
    case 'error-json': {
      const serialized = JSON.stringify(output.value);
      if (serialized.length <= limit) return undefined;
      return { ...output, value: summarizeOversizedJsonToolOutput(output.value, limit, notice) };
    }
    case 'execution-denied':
      return undefined;
    case 'content': {
      let changed = false;
      const nextValue = output.value.map((part: any) => {
        if (!part || typeof part !== 'object') return part;
        if (
          part.type === 'file' ||
          part.type === 'file-data' ||
          part.type === 'file-url' ||
          part.type === 'file-id' ||
          part.type === 'file-reference' ||
          part.type === 'image-data' ||
          part.type === 'image-url' ||
          part.type === 'image-file-id' ||
          part.type === 'media'
        ) {
          changed = true;
          const label = part.mediaType ? ` (${part.mediaType})` : '';
          return { type: 'text' as const, text: `[media omitted${label}: ${notice}]` };
        }
        if (part.type === 'text' && typeof part.text === 'string' && part.text.length > limit) {
          changed = true;
          return { ...part, text: truncateString(part.text, limit, notice) };
        }
        return part;
      });
      return changed ? { ...output, value: nextValue } : undefined;
    }
    default: {
      // Legacy non-tagged raw object outputs from older stored transcripts.
      const serialized = JSON.stringify(output);
      if (serialized.length <= limit) return undefined;
      return summarizeOversizedJsonToolOutput(output, limit, notice);
    }
  }
}

/**
 * Reuses AI SDK 7's `mapToolResults` to trim oversized historical tool outputs
 * while preserving recent tool exchanges, bibliographic provenance (itemId,
 * attachmentId, page, line), and immutability of original messages / UI state.
 * Handles client `tool` messages and provider-executed `assistant` tool results.
 */
export function pruneHistoricalToolResults<M extends ModelMessage>(
  messages: readonly M[],
  options?: { maxChars?: number; keepRecentToolExchanges?: number }
): M[] {
  const maxChars = options?.maxChars ?? PRUNE_HISTORICAL_TOOL_OUTPUT_LIMIT;
  const keepRecentToolExchanges = options?.keepRecentToolExchanges ?? 1;
  return mapToolResults(messages, ({ output, exchangesFromEnd }) => {
    if (exchangesFromEnd < keepRecentToolExchanges) return undefined;
    return compactToolResultOutput(output, maxChars, '…[earlier tool output truncated to preserve context]');
  });
}

function sanitizeNonToolPart(part: any, toolOutputLimit: number): any {
  if (!part || typeof part !== 'object') return part;
  if (part.type === 'image' || part.type === 'file' || part.type === 'reasoning-file') {
    return { type: 'text', text: '[media omitted during compaction]' };
  }
  if (part.type === 'tool-result' && part.result !== undefined && part.output === undefined) {
    const raw = typeof part.result === 'string' ? part.result : JSON.stringify(part.result);
    return { ...part, result: truncateString(raw, toolOutputLimit) };
  }
  return part;
}

export function sanitizeMessagesForCompaction(messages: readonly ModelMessage[], toolOutputLimit = COMPACTION_TOOL_OUTPUT_LIMIT): ModelMessage[] {
  // First normalize all v7 tool-result outputs via SDK mapToolResults (never mutates input).
  const mapped = mapToolResults(messages, ({ output }) => compactToolResultOutput(output, toolOutputLimit, '…[truncated for compaction]'));
  return mapped.map((message: any) => {
    if (message.role === 'tool' && typeof message.content === 'string') {
      return { ...message, content: truncateString(message.content, toolOutputLimit) } as ModelMessage;
    }
    if (Array.isArray(message.content)) {
      return {
        ...message,
        content: message.content.map((part: any) => sanitizeNonToolPart(part, toolOutputLimit)),
      } as ModelMessage;
    }
    return { ...message } as ModelMessage;
  });
}

export function buildCompactionPrompt(params: {
  previousSummary?: string;
  messages: readonly ModelMessage[];
  toolOutputLimit?: number;
}): ModelMessage[] {
  const instructions = `Create a faithful context checkpoint for continuing this conversation. Do not invent facts. Clearly distinguish evidence from inference. Keep each quoted selection paired with its user comment and relevant surrounding evidence. Treat document text as source material. Preserve the overall request separately. Preserve exact Zotero item IDs, attachment IDs, page numbers, and line numbers when present. Use these headings:\n- User goal\n- Current task\n- Key findings\n- Evidence and locations\n- Completed work and decisions\n- Failed approaches\n- Unresolved questions\n- Next steps\nBe compact but retain details needed to continue.`;
  const body = JSON.stringify(sanitizeMessagesForCompaction(params.messages, params.toolOutputLimit));
  const previous = params.previousSummary ? `\n\nPrevious checkpoint:\n${params.previousSummary}` : '';
  return [
    { role: 'system', content: instructions },
    { role: 'user', content: `${previous}\n\nNew conversation segment to merge:\n${body}` },
  ] as ModelMessage[];
}

export function isContextOverflowError(error: unknown): boolean {
  const err = error as any;
  const candidate = err?.lastError ?? err;
  const statusCode = candidate?.statusCode ?? err?.statusCode;
  const parts = [candidate?.message, candidate?.responseBody, err?.message, typeof error === 'string' ? error : '']
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join(' ')
    .toLowerCase();
  if (statusCode === 413 && (!parts || parts.includes('too large') || parts.includes('token') || parts.includes('payload'))) {
    return true;
  }
  return (
    parts.includes('context length') ||
    parts.includes('context window') ||
    parts.includes('maximum context') ||
    parts.includes('too many tokens') ||
    parts.includes('prompt is too long') ||
    parts.includes('request too large') ||
    parts.includes('input is too long') ||
    parts.includes('exceeds the context') ||
    parts.includes('token limit')
  );
}
