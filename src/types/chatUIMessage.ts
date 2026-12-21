import type { UIMessage, UIMessageChunk } from 'ai';
import type { Answer, Question, ReplyUsage, TranslationData } from '../ui/chat/contract';

/** Per-stream cache for PDF line->page citation lookup; matches `markdown.ts`. */
export type MarkdownRenderContext = Map<number, Promise<Map<number, number> | undefined>>;

export type ChatBackendKind = 'api' | 'codex' | 'claude-code' | 'agy' | 'saved';

export type TextPartPhase = 'commentary' | 'final_answer';

export interface ChatMessageMetadata {
  sessionId: string;
  requestId: number;
  messageId: string;
  backend: ChatBackendKind;
  sourceLabel?: string;
  translationPreview?: string;
  usage?: ReplyUsage;
  aborted?: boolean;
  error?: string;
  completed?: boolean;
}

export interface TranslationPartData {
  data: TranslationData;
  isToolTranslation: boolean;
  final?: boolean;
  markdown?: string;
  cleared?: boolean;
}

export interface AskUserPartData {
  requestId: string;
  questions: Question[];
  status: 'pending' | 'answered' | 'cancelled';
  answers?: Answer[];
  summary?: string;
}

export interface ProgressPartData {
  status: string;
  toolCallId?: string;
  toolName?: string;
  running?: boolean;
}

export type ChatUIDataParts = {
  translation: TranslationPartData;
  'ask-user': AskUserPartData;
  progress: ProgressPartData;
};

export type ChatUIMessage = UIMessage<ChatMessageMetadata, ChatUIDataParts>;
export type ChatUIMessageChunk = UIMessageChunk<ChatMessageMetadata, ChatUIDataParts>;

export type CompactToolDetails =
  | string
  | { kind: 'deferred-text'; payloadRef: string; preview: string; length: number }
  | { kind: 'grep'; params: string[]; results?: string; payloadRef?: string }
  | { kind: 'image'; payloadRef: string; pageNumber?: number }
  | { kind: 'answers'; answers: Answer[] }
  | { kind: 'error'; message: string };

/**
 * Compact, structuredClone-cheap tool output stored in UIMessage parts.
 * Heavy strings (> 2 KiB) and base64 capture images live in the host's
 * DisplayPayloadStore and are fetched on demand via `payloadRef`.
 */
export interface CompactToolDisplayOutput {
  __zaibarDisplay: true;
  toolName: string;
  summary: string;
  isError?: boolean;
  /** True when the tool renders via a dedicated card (e.g. `translate` / `ask_user`). */
  hideGenericCard?: boolean;
  details: CompactToolDetails;
}

/**
 * Parallel per-part metadata kept alongside `UIMessage.parts`.
 * AI SDK 7 `readUIMessageStream` does not preserve stream event IDs on `text`
 * parts, so we keep stable identity, phase, and timing separately.
 */
export interface PartIdentityMeta {
  key: string;
  phase?: TextPartPhase;
  startedAt?: number;
  endedAt?: number;
  aborted?: boolean;
  superseded?: boolean;
  /** Compact serialized input string when raw input is huge. */
  inputPreview?: string;
  /** Payload reference if the raw tool input exceeded inline preview bounds. */
  inputPayloadRef?: string;
}

export interface ChatMessageSnapshot {
  revision: number;
  message: ChatUIMessage;
  partMeta: readonly PartIdentityMeta[];
  /** Ephemeral status from transient `data-progress` events; never enters history. */
  transientStatus?: string;
  /** Authoritative final answer Markdown for copy/preview (excludes commentary, reasoning, tools, sources). */
  answerMarkdown: string;
  /** Assistant Markdown committed to non-agent history (excludes explicit commentary/pre-final text; preserves unphased multi-segment replies). */
  historyMarkdown?: string;
  /** Authoritative plain preview text for TurnNavigator once complete. */
  previewText?: string;
  started: boolean;
  complete: boolean;
  aborted: boolean;
  error?: string;
  usage?: ReplyUsage;
  retryDisabled?: boolean;
}

export type SessionTranscriptEntry =
  | {
      kind: 'user';
      id: string;
      text?: string;
      images?: string[];
      reference?: string;
      createdAt?: number;
    }
  | {
      kind: 'assistant';
      id: string;
      snapshot: ChatMessageSnapshot;
      /** True when rendered directly from saved transcript turns without streaming placeholder. */
      saved?: boolean;
    };

export interface SessionTranscriptState {
  sessionId: string;
  conversationId: string;
  entries: readonly SessionTranscriptEntry[];
  streaming: boolean;
}

/**
 * Commands passed from the host into window-scoped Svelte views.
 * Keeps data unidirectional and ensures no host Promises/Sessions enter snapshots.
 */
export interface ChatViewCommands {
  renderMarkdown: (text: string, itemId?: number, context?: MarkdownRenderContext) => Promise<string>;
  patchMarkdown: (root: HTMLElement, html: string) => void;
  releaseMarkdownTree: (root: HTMLElement) => void;
  resolvePayload: (payloadRef: string) => string | undefined;
  submitAsk: (requestId: string, answers: Answer[]) => void;
  openImage: (anchor: HTMLElement, images: string[], index: number) => void;
  openUrl: (url: string) => void;
  copyText: (text: string) => boolean;
  retryMessage?: (messageId: string) => void;
  onContentChange?: () => void;
}
