/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * chatManager.ts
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

import { imageMessageParts, type ChatImage } from '../utils/chatImages';
import { displayReferences, formatReference, type ChatReference, type DraftReference } from './chatReferences';
import { getCurrentSelectionSnapshot } from '../ui/hosts/chat/selectionHint';
import type { ReferenceLocation } from './referenceLocation';
import { sessionMessageContainer } from '../utils/chatSessionDOM';
// todo 拆分文件
// TODO 优化provider管理，适配sdk
// todo !! 一个tab不止对应一个文件
import { getItemFullText, getItemMetadata } from '../utils/itemContext';
import { getPref } from '../utils/prefs';
import { defaultReplyStyleId, findReplyStyle, replyStyleSection } from '../utils/replyStyle';
import {
  SYSTEM_PROMPT_PREFIX,
  getAutoImagePrompt,
  getAgentInstructionsPrompt,
  IMAGE_ANALYSIS_PROMPT,
  IMAGE_ANALYSIS_AGENT_SUFFIX,
} from '../utils/prompts';
import { checkModelSupportsImage, getActiveModelContextLimit } from '../utils/providers';
import { ensureChatWindowReady, focusChatWindow } from '../utils/window';
import { getString } from '../utils/locale';
import { streamChatBackend } from './chatBackend';
import type { CodexBinding } from './codex/policy';
import { validateModelMessages, type ModelMessage, type SystemModelMessage, type UserModelMessage } from 'ai';
import { getItemIdFromTab } from './tabObserver';
import { globalReaderContextPrefix, snapshotGlobalReaderContext, type GlobalReaderContext } from '../utils/globalReaderContext';
import { openSidePane } from '../ui/hosts/chat/mainWindowSidePane';
import type { ItemMetadata } from '../utils/itemContext';
import {
  buildStructuredTranslationPrompt,
  getTranslationModelKey,
  TRANSLATION_SYSTEM_PROMPT,
  type TranslationRequestMeta,
} from '../utils/translation';
import {
  getSessionKind,
  getTranslationRoute,
  removeWorkspaceSource,
  selectWorkspaceKind,
  showTranslationWorkspace,
  type ChatSessionKind,
} from './chatWorkspace';
import {
  ChatHistoryStore,
  getConversationScope,
  makeConversationTitle,
  turnsToContextMessages,
  type ConversationScope,
  type MergeHistoryResult,
  type PersistedChatHistoryFile,
  type PersistedConversation,
  type PersistedTurn,
} from './chatHistoryStore';
import { clearChatMessages } from '../ui/hosts/chat/messages';
import { chatStreamStore } from './chatStreamStore';
import { sharedAskUserRegistry, sharedDisplayPayloadStore, type UnifiedStreamRunner } from './uiMessageStream';
import { openChatConfirmDialog } from '../runtime/chatDialog';
import { releaseChatView } from '../runtime/chatRuntime';
import { calculateContextBudget, createCheckpointMessage, isCheckpointMessage, type ContextCheckpoint } from './contextCompaction';
import { sanitizePersistedContextMessages, type RequestToken } from './turnHistory';
import { createSessionUsageTracker, type SessionUsageTracker } from '../utils/tokenUsage';
import { buildDocumentSnapshot, createDocumentFingerprint } from '../utils/documentSnapshot';
import { waitForSelectionContext } from '../utils/selectionContext';

if (typeof Zotero !== 'undefined') Zotero.debug?.('[zaibar-chatManager] module loaded');

export type ChatHostMode = 'sidebar' | 'window';

const MAX_READER_SOURCES = 12;

/** Per-section (per-document tab) state for sidebar chat */
export class Session {
  id: string;
  kind: ChatSessionKind;
  sourceTabId?: string;
  lockedChatMode?: 'normal' | 'agent';
  conversationHistory: ModelMessage[] = [];
  conversationId?: string;
  conversationTitle?: string;
  favorite = false;
  conversationCreatedAt?: number;
  conversationLastMessageAt?: number;
  persistedTurns: PersistedTurn[] = [];
  draftReferences: DraftReference[] = [];
  persistedContextMessages: ModelMessage[] = [];
  contextCheckpoint?: ContextCheckpoint;
  codex?: CodexBinding;
  codexThinkingEffort?: string;
  /** Claude Code --effort level; only levels the selected model reports are sent. */
  claudeThinkingEffort?: string;
  /** Antigravity (agy) thinking level; only levels the selected model reports are sent. */
  agyThinkingEffort?: string;
  sourceLabel?: string;
  chatMode: 'normal' | 'full-text' | 'agent' = 'normal';
  /** Id of the custom prompt used as this conversation's reply style; '' for none. */
  replyStyleId = '';
  thinkingEffort: 'none' | 'low' | 'medium' | 'high' | 'xhigh' = 'none';
  itemId?: number;
  /** The currently executing stream, kept outside pending so superseding
   * popup actions can wait for the old stream's cleanup to finish. */
  activeRequestPromise?: Promise<void>;
  /**
   * The selection text sent to the model in the previous turn (or undefined
   * if none was sent). Used to suppress redundant selection blocks across
   * consecutive turns with the same selection, and to emit a `<no-selection>`
   * notice only on the transition from "has selection" → "no selection".
   */
  lastSentSelectionText?: string;
  lastSentSelectionContext?: string;
  /** Token usage returned by the most recent request (persists across pending resets). */
  lastUsage?: TokenUsage;
  /** Monotonically increasing request generation for isolating stale async callbacks. */
  requestSequence = 0;
  /** Committed request IDs for preventing duplicate history commits on the same request. */
  committedRequestIds = new Set<number>();
  /** Per-session API token usage tracker backed by AI SDK 7 `tokenUsage()`. */
  readonly usageTracker: SessionUsageTracker = createSessionUsageTracker();
  /** Last server cumulative counters, used to calculate a whole Codex turn's usage. */
  codexTokenTotal?: { threadId: string; usage: TokenCounts };
  /** Conversation consumption includes stopped/retried turns across remote threads. */
  codexConsumption?: TokenCounts;
  /** Latest model context window size reported by Codex for this session. */
  codexContextWindow?: number;
  pending: {
    requestId?: number;
    messageId?: string;
    streamRunner?: UnifiedStreamRunner;
    historyCommitted?: boolean;
    turnRecorded?: boolean;
    /** Optional standalone ChatBox element used by isolated tests. */
    messagePop?: Element;
    abortController?: InstanceType<typeof AbortController>;
    shouldCopyResponse?: boolean;
    userMessage?: UserModelMessage;
    systemMessage?: SystemModelMessage;
    isNewSource?: boolean;
    // --- agent ---
    isAgentMode?: boolean;
    codexRetry?: boolean;
    /** Messages already produced in the current Agent turn before an overflow retry. */
    agentResumeMessages?: ModelMessage[];
    /** Per-request override of session.thinkingEffort. */
    thinkingEffortOverride?: Session['thinkingEffort'];
    /** Dedicated structured translation request; independent of chatMode. */
    translationRequest?: TranslationRequestMeta;
    /** Visible user text and quoted selection for the local transcript. */
    displayUserText?: string;
    displayReferenceText?: string;
    displayReferenceLocation?: ReferenceLocation;
    displayReferences?: ChatReference[];
    displaySourceLabel?: string;
    /** Popup turns create their own user bubble when the target host is ready. */
    shouldRenderUserBubble?: boolean;
  } = {};
  /**
   * Snapshot of the most recent turn, for the Retry button. Overwritten on
   * each new turn so only the last reply is retryable. Lives on `session`
   * (not `pending`) so it survives `cleanupRequestData`.
   */
  lastTurnSnapshot?: {
    userMessage: UserModelMessage;
    systemMessage: SystemModelMessage;
    thinkingEffort?: Session['thinkingEffort'];
    translationRequest?: TranslationRequestMeta;
    /** conversationHistory.length captured after the pre-turn trim, before
     *  the turn's messages were appended. Retry truncates history back to
     *  this (no-op if the turn errored/aborted and never appended). */
    historyLengthBeforeTurn: number;
    displayUserText?: string;
    displayReferenceText?: string;
    displayReferenceLocation?: ReferenceLocation;
    displayReferences?: ChatReference[];
    displaySourceLabel?: string;
    persistedTurnId?: string;
    codexBefore?: CodexBinding;
  };
  /** Most recent assistant message ID in `chatStreamStore` (survives window switches). */
  lastAssistantMessageId?: string;
  constructor(id: string, options?: { kind?: ChatSessionKind; sourceTabId?: string; lockedChatMode?: 'normal' | 'agent' }) {
    this.id = id;
    this.kind = options?.kind ?? getSessionKind(id);
    this.sourceTabId = options?.sourceTabId;
    this.lockedChatMode = options?.lockedChatMode;
    this.chatMode = (getPref('chat.defaultMode') as Session['chatMode'] | undefined) ?? 'normal';
    if (this.lockedChatMode) this.chatMode = this.lockedChatMode;
    this.replyStyleId = this.kind === 'translation' ? '' : defaultReplyStyleId();
    const savedEffort = getPref('chat.thinkingEffort') as Session['thinkingEffort'] | undefined;
    this.thinkingEffort = savedEffort ?? 'none';
    if (typeof ztoolkit !== 'undefined') {
      ztoolkit.log('[chat] new Session', id, 'chatMode=', this.chatMode, 'thinkingEffort=', this.thinkingEffort);
    }
  }

  get effectiveChatMode(): Session['chatMode'] {
    return this.lockedChatMode ?? this.chatMode;
  }

  /** Capture or allocate the request guard token for the currently active pending turn. */
  ensureRequestToken(): RequestToken {
    if (this.pending.requestId === undefined) {
      this.pending.requestId = ++this.requestSequence;
    }
    return {
      sessionId: this.id,
      requestId: this.pending.requestId,
      pending: this.pending,
      abortController: this.pending.abortController,
    };
  }
}

export type AgentToolCall = {
  toolCallId: string;
  toolName: string;
  args: any;
};

export type AgentToolResult = {
  toolCallId: string;
  toolName: string;
  result: any;
};

export type AgentUserAnswer = {
  question: string;
  selectedOptions: string[];
  customInput?: string;
};

export interface TokenCounts {
  /** All input tokens, cached ones included. */
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** Input tokens read from the provider's prompt cache. */
  cachedTokens?: number;
  /** Input tokens written to the prompt cache (Anthropic bills these above normal input). */
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  estimated?: boolean;
}

export interface TokenUsage extends TokenCounts {
  /** Codex thread's cumulative consumption, separate from context occupancy. */
  cumulative?: TokenCounts;
  /** Latest single-request context occupancy (e.g. Codex `last`), separate from multi-step totals. */
  context?: TokenCounts;
  /** Model context window size reported by a runtime (e.g. Codex `modelContextWindow`, Claude Code `modelUsage`). */
  contextWindow?: number;
}

type ChatRequestParams = (
  | {
      /** Raw user text for a normal turn. */
      userPrompt: string;
      messagesOverride?: undefined;
    }
  | {
      /**
       * Internal retry path: re-stream with pre-built messages instead of
       * re-resolving selection/context. Faithfully replays the original
       * turn's user message (avoids re-running the stateful selectionBlock
       * logic). Mutually exclusive with `userPrompt`.
       */
      messagesOverride: { userMessage: UserModelMessage; systemMessage: SystemModelMessage };
      userPrompt?: undefined;
    }
) & {
  sessionId: string;
  sessionKind: ChatSessionKind;
  sourceTabId?: string;
  sourceLabel?: string;
  doesCopyResponse?: boolean;
  isFromPopup?: boolean;
  contextPromise?: Promise<string[] | undefined>;
  /** Explicitly collected quotes, in their composer order. */
  references?: DraftReference[];
  /** Immutable selection captured by the caller before any async UI work. */
  selectionSnapshot?: {
    text?: string;
    contextPromise?: Promise<string[] | undefined>;
    location?: ReferenceLocation;
  };
  /** Active PDF captured before asynchronous composer work. Null means no active PDF. */
  globalReaderContext?: GlobalReaderContext | null;
  images?: (ChatImage | string)[];
  /** Override the session's thinkingEffort for this single request. */
  thinkingEffort?: Session['thinkingEffort'];
  /** Internal marker for the dedicated structured translation path. */
  translationRequest?: TranslationRequestMeta;
  itemId?: number;
  /** Internal transcript metadata retained by Retry. */
  displayUserText?: string;
  displayReferenceText?: string;
  displayReferenceLocation?: ReferenceLocation;
  displayReferences?: ChatReference[];
  displaySourceLabel?: string;
};

export type TranslationRequestParams = {
  manual?: boolean;
  targetLanguage: string;
  selectedText?: string;
  sourceLabel?: string;
  isFromPopup?: boolean;
  contextPromise?: Promise<string[] | undefined>;
  itemId: number;
  sourceTabId: string;
};

// Older files may contain only the visible transcript, or pre-SDK tool results.
// Recover model context in memory without rewriting the saved transcript.
function restoreContext({ contextMessages, turns, checkpoint }: PersistedConversation): ModelMessage[] {
  const saved = contextMessages.length ? contextMessages : (checkpoint?.recentTail ?? []);
  const context = validateModelMessages({ messages: saved, allowTrailingPendingToolCalls: false }).valid
    ? saved
    : sanitizePersistedContextMessages(saved);
  if (context.length && (contextMessages.length || isCheckpointMessage(context[0]))) return context;
  if (!checkpoint) return turnsToContextMessages(turns);
  // Without a known boundary we cannot safely replay turns already summarized.
  const tail =
    context.length || !turns.some((turn) => turn.id === checkpoint.coveredThroughTurnId) ? context : turnsToContextMessages(turns, checkpoint);
  return [createCheckpointMessage(checkpoint.summary), ...tail];
}

export class ChatManager {
  public chatHostMode?: ChatHostMode;
  public chatWindow?: Window;
  public currentTabID: string;
  public readonly historyStore = new ChatHistoryStore();
  public readonly streamStore = chatStreamStore;
  private historyListeners = new Set<() => void>();
  private initializedScopeConversations = new Map<ConversationScope, string>();
  private pendingSyncedConversations = new Set<string>();
  private fullTextChoices = new Map<string, 'agent' | 'snapshot' | 'cancel'>();
  /** Per-section sidebar state (keyed by item.id / sectionId) */

  public sessionsMap: Map<string, Session> = new Map();

  constructor(
    currentTabID: string,
    private readonly stream: typeof streamChatBackend = streamChatBackend
  ) {
    if (!currentTabID.trim()) {
      throw new Error('currentTabID must be a non-empty string.');
    }
    this.currentTabID = currentTabID;
  }

  async initializeHistory(): Promise<void> {
    await this.historyStore.initialize();
  }

  async flushHistory(): Promise<void> {
    await this.historyStore.flush();
  }

  private mergeTurnLists(olderTurns: PersistedTurn[], newerTurns: PersistedTurn[]): PersistedTurn[] {
    const turnMap = new Map<string, PersistedTurn>();
    for (const t of olderTurns) turnMap.set(t.id, { ...t });
    for (const t of newerTurns) turnMap.set(t.id, { ...t });
    return Array.from(turnMap.values()).sort((a, b) => a.createdAt - b.createdAt);
  }

  applyRemoteHistoryMerge(remoteFile: PersistedChatHistoryFile): MergeHistoryResult {
    const result = this.historyStore.mergeRemote(remoteFile);
    this.synchronizePrunedSessions();
    for (const session of this.sessionsMap.values()) {
      if (!session.conversationId) continue;
      const updated = this.historyStore.get(session.conversationId);
      if (!updated) continue;
      const turnsChanged =
        updated.lastMessageAt !== session.conversationLastMessageAt ||
        updated.turns.length !== session.persistedTurns.length ||
        updated.turns.some((turn, index) => turn.id !== session.persistedTurns[index].id);
      if (!turnsChanged) {
        session.conversationTitle = updated.title;
        session.favorite = updated.favorite;
        continue;
      }
      if (session.pending.abortController) {
        this.pendingSyncedConversations.add(session.conversationId);
        session.persistedTurns = this.mergeTurnLists(session.persistedTurns, updated.turns);
        if (updated.title) session.conversationTitle = updated.title;
        session.favorite = updated.favorite;
        session.conversationCreatedAt =
          session.conversationCreatedAt !== undefined ? Math.min(session.conversationCreatedAt, updated.createdAt) : updated.createdAt;
        session.conversationLastMessageAt = Math.max(session.conversationLastMessageAt ?? 0, updated.lastMessageAt);
        this.streamStore.refreshPendingHistory(session.id, updated.id, session.persistedTurns, session.pending.messageId);
        continue;
      }
      this.restoreTranscript(session, updated);
    }
    this.notifyHistoryChanged();
    return result;
  }

  subscribeHistory(listener: () => void): () => void {
    this.historyListeners.add(listener);
    return () => this.historyListeners.delete(listener);
  }

  notifyHistoryStateChanged(): void {
    this.notifyHistoryChanged();
  }

  private notifyHistoryChanged(): void {
    for (const listener of Array.from(this.historyListeners)) {
      try {
        listener();
      } catch (error) {
        ztoolkit.log('[chatHistory] listener failed:', error);
      }
    }
  }

  private synchronizePrunedSessions(): void {
    const draftIds = new Map<ConversationScope, string>();
    for (const session of this.sessionsMap.values()) {
      if (
        session.pending.abortController ||
        !session.conversationId ||
        !session.persistedTurns.length ||
        this.historyStore.get(session.conversationId)
      )
        continue;
      const scope = this.getSessionScope(session);
      if (!scope) continue;
      this.hydrateSession(session);
      const draftId = draftIds.get(scope) ?? this.createConversationId();
      draftIds.set(scope, draftId);
      this.initializedScopeConversations.set(scope, draftId);
      session.conversationId = draftId;
      this.streamStore.clear(session.id, draftId);
      const container = this.getSessionMessageContainer(session.id);
      if (container) container.dataset.conversationId = '';
    }
  }

  private createConversationId(): string {
    return `${Date.now().toString(36)}-${Zotero.Utilities.randomString(10)}`;
  }

  private getSessionScope(session: Session): ConversationScope | undefined {
    if (session.kind === 'translation') return undefined;
    return getConversationScope(session.kind, session.itemId);
  }

  private hydrateSession(session: Session, conversation?: PersistedConversation): void {
    session.lastUsage = undefined;
    session.usageTracker?.reset();
    session.committedRequestIds?.clear();
    session.codexTokenTotal = undefined;
    session.codexConsumption = undefined;
    session.codexContextWindow = undefined;
    session.codex = conversation?.codex ? { ...conversation.codex } : undefined;
    // A new conversation starts with the default reply style; a saved one keeps its own.
    session.replyStyleId = session.kind === 'translation' ? '' : conversation ? (conversation.replyStyle ?? '') : defaultReplyStyleId();
    if (!conversation) {
      session.conversationId = this.createConversationId();
      session.conversationTitle = undefined;
      session.favorite = false;
      session.conversationCreatedAt = Date.now();
      session.conversationLastMessageAt = undefined;
      session.persistedTurns = [];
      session.persistedContextMessages = [];
      session.conversationHistory = [];
      session.contextCheckpoint = undefined;
      session.sourceLabel = undefined;
      session.lastSentSelectionText = undefined;
      session.lastSentSelectionContext = undefined;
      session.lastTurnSnapshot = undefined;
      session.lastAssistantMessageId = undefined;
      return;
    }
    session.conversationId = conversation.id;
    session.conversationTitle = conversation.title;
    session.favorite = conversation.favorite;
    session.conversationCreatedAt = conversation.createdAt;
    session.conversationLastMessageAt = conversation.lastMessageAt;
    session.persistedTurns = conversation.turns.map((turn) => ({ ...turn }));
    session.contextCheckpoint = conversation.checkpoint
      ? { ...conversation.checkpoint, recentTail: conversation.checkpoint.recentTail.map((message) => ({ ...message })) }
      : undefined;
    const restoredContext = restoreContext(conversation);
    session.persistedContextMessages = restoredContext.map((message) => ({ ...message })) as ModelMessage[];
    session.conversationHistory = session.persistedContextMessages.map((message) => ({ ...message })) as ModelMessage[];
    session.sourceLabel = conversation.turns
      .slice()
      .reverse()
      .find((turn) => !!turn.sourceLabel)?.sourceLabel;
    session.lastSentSelectionText = undefined;
    session.lastSentSelectionContext = undefined;
    session.lastTurnSnapshot = undefined;
    session.lastAssistantMessageId = undefined;
  }

  private restoreTranscript(session: Session, conversation: PersistedConversation): void {
    this.hydrateSession(session, conversation);
    this.streamStore.hydratePersistedTurns(session.id, conversation.id, session.persistedTurns, true);
    const container = this.getSessionMessageContainer(session.id);
    if (container) container.dataset.conversationId = '';
  }

  private ensureSessionConversation(session: Session): void {
    if (session.kind === 'translation' || session.conversationId) return;
    const scope = this.getSessionScope(session);
    if (!scope) return;
    const initializedConversationId = this.initializedScopeConversations.get(scope);
    if (initializedConversationId) {
      this.hydrateSession(session, this.historyStore.get(initializedConversationId));
      session.conversationId = initializedConversationId;
      return;
    }
    const startMode = getPref('chat.startConversationMode');
    const conversation = startMode === 'restore-latest' ? this.historyStore.list(scope)[0] : undefined;
    this.hydrateSession(session, conversation);
    this.initializedScopeConversations.set(scope, session.conversationId!);
  }

  listConversations(session: Session): PersistedConversation[] {
    const scope = this.getSessionScope(session);
    return scope ? this.historyStore.list(scope) : [];
  }

  startNewConversation(session: Session): boolean {
    if (session.pending.abortController || session.kind === 'translation') return false;
    const scope = this.getSessionScope(session);
    if (!scope) return false;
    const draftId = this.createConversationId();
    this.initializedScopeConversations.set(scope, draftId);
    for (const candidate of this.sessionsMap.values()) {
      if (this.getSessionScope(candidate) !== scope) continue;
      this.hydrateSession(candidate);
      candidate.conversationId = draftId;
      chatStreamStore.clear(candidate.id, draftId);
      sharedDisplayPayloadStore.deleteByPrefix(`${candidate.id}:`);
      const container = this.getSessionMessageContainer(candidate.id);
      if (container) {
        delete container.dataset.renderToken;
        clearChatMessages(container);
        container.dataset.conversationId = draftId;
      }
    }
    this.notifyHistoryChanged();
    return true;
  }

  activateConversation(session: Session, conversationId: string): boolean {
    if (session.pending.abortController) return false;
    const conversation = this.historyStore.get(conversationId);
    const scope = this.getSessionScope(session);
    if (!conversation || !scope || conversation.scope !== scope) return false;
    for (const candidate of this.sessionsMap.values()) {
      if (this.getSessionScope(candidate) !== scope) continue;
      this.restoreTranscript(candidate, conversation);
    }
    this.initializedScopeConversations.set(scope, conversation.id);
    this.historyStore.setActive(scope, conversation.id);
    this.notifyHistoryChanged();
    return true;
  }

  renameConversation(conversationId: string, title: string): boolean {
    const trimmed = title.trim();
    if (!trimmed) return false;
    this.historyStore.rename(conversationId, trimmed);
    for (const session of this.sessionsMap.values()) {
      if (session.conversationId === conversationId) session.conversationTitle = trimmed;
    }
    this.notifyHistoryChanged();
    return true;
  }

  toggleFavorite(conversationId: string): boolean {
    const conversation = this.historyStore.get(conversationId);
    if (!conversation) return false;
    const favorite = !conversation.favorite;
    this.historyStore.setFavorite(conversationId, favorite);
    this.synchronizePrunedSessions();
    const updated = this.historyStore.get(conversationId);
    for (const session of this.sessionsMap.values()) {
      if (session.conversationId === conversationId) {
        session.favorite = favorite;
        if (updated) session.persistedTurns = updated.turns.map((turn) => ({ ...turn }));
      }
    }
    this.notifyHistoryChanged();
    return favorite;
  }

  deleteConversation(session: Session, conversationId: string): boolean {
    if (session.pending.abortController) return false;
    const conversation = this.historyStore.get(conversationId);
    const scope = this.getSessionScope(session);
    if (!conversation || !scope || conversation.scope !== scope) return false;
    this.historyStore.delete(conversationId);
    const draftId = this.createConversationId();
    if (this.initializedScopeConversations.get(scope) === conversationId) this.initializedScopeConversations.set(scope, draftId);
    for (const candidate of this.sessionsMap.values()) {
      if (candidate.conversationId === conversationId) {
        this.hydrateSession(candidate);
        candidate.conversationId = draftId;
        chatStreamStore.clear(candidate.id, draftId);
        sharedDisplayPayloadStore.deleteByPrefix(`${candidate.id}:`);
        const container = this.getSessionMessageContainer(candidate.id);
        if (container) container.dataset.conversationId = '';
      }
    }
    this.notifyHistoryChanged();
    return true;
  }

  recordCompletedTurn(session: Session, assistantMarkdown: string, aborted?: boolean, usage?: TokenCounts): void {
    if (session.pending.turnRecorded) return;
    if (aborted || !assistantMarkdown.trim() || session.kind === 'translation') {
      if (session.conversationId && this.pendingSyncedConversations.delete(session.conversationId)) {
        const stored = this.historyStore.get(session.conversationId);
        if (stored) this.hydrateSession(session, stored);
      }
      return;
    }
    session.pending.turnRecorded = true;
    const scope = this.getSessionScope(session);
    if (!scope) return;
    this.ensureSessionConversation(session);
    const now = Date.now();
    const turn: PersistedTurn = {
      id: this.createConversationId(),
      createdAt: now,
      userText: session.pending.displayUserText?.trim() || undefined,
      referenceText: session.pending.displayReferenceText?.trim() ? session.pending.displayReferenceText : undefined,
      ...(session.pending.displayReferences && { references: session.pending.displayReferences }),
      ...(session.pending.displayReferenceLocation && { referenceLocation: session.pending.displayReferenceLocation }),
      assistantMarkdown,
      sourceLabel: session.pending.displaySourceLabel,
      ...(usage && { usage }),
    };
    const wasSyncedDuringPending = session.conversationId ? this.pendingSyncedConversations.delete(session.conversationId) : false;
    const preStoreTurnIds = new Set(session.persistedTurns.map((t) => t.id));
    const existingInStore = session.conversationId ? this.historyStore.get(session.conversationId) : undefined;
    const storeHasNewTurns = existingInStore ? existingInStore.turns.some((t) => !preStoreTurnIds.has(t.id)) : false;
    if (existingInStore) {
      session.persistedTurns = this.mergeTurnLists(existingInStore.turns, session.persistedTurns);
      if (existingInStore.title && (!session.conversationTitle || (existingInStore.updatedAt ?? 0) > (session.conversationLastMessageAt ?? 0))) {
        session.conversationTitle = existingInStore.title;
      }
      session.favorite = existingInStore.favorite;
      session.conversationCreatedAt =
        session.conversationCreatedAt !== undefined ? Math.min(session.conversationCreatedAt, existingInStore.createdAt) : existingInStore.createdAt;
    }
    session.persistedTurns.push(turn);
    session.conversationTitle ??= makeConversationTitle(
      turn.userText || turn.references?.[0]?.comment || turn.references?.[0]?.text,
      assistantMarkdown,
      getString('history-default-title' as any)
    );
    session.conversationCreatedAt ??= now;
    session.conversationLastMessageAt = Math.max(now, existingInStore?.lastMessageAt ?? 0);

    if (wasSyncedDuringPending || storeHasNewTurns) {
      const priorTurns = session.persistedTurns.slice(0, -1);
      const priorMessages = turnsToContextMessages(priorTurns, session.contextCheckpoint);
      let lastUserIdx = -1;
      for (let i = session.conversationHistory.length - 1; i >= 0; i--) {
        if (session.conversationHistory[i]?.role === 'user') {
          lastUserIdx = i;
          break;
        }
      }
      const candidateTail = sanitizePersistedContextMessages(lastUserIdx >= 0 ? session.conversationHistory.slice(lastUserIdx) : []);
      const tailHasCompletedTurn = candidateTail.some(
        (m) => m.role === 'assistant' && typeof m.content === 'string' && m.content.trim() === assistantMarkdown.trim()
      );
      const currentTurnMessages = tailHasCompletedTurn ? candidateTail : turnsToContextMessages([turn]);
      const reconciledTail = [...priorMessages, ...currentTurnMessages].map((message) => ({ ...message })) as ModelMessage[];
      if (session.contextCheckpoint) {
        session.contextCheckpoint = {
          ...session.contextCheckpoint,
          recentTail: reconciledTail,
        };
        session.persistedContextMessages = [
          createCheckpointMessage(session.contextCheckpoint.summary),
          ...reconciledTail.map((message) => ({ ...message })),
        ] as ModelMessage[];
      } else {
        session.persistedContextMessages = reconciledTail;
      }
      session.conversationHistory = session.persistedContextMessages.map((message) => ({ ...message })) as ModelMessage[];
      if (session.lastTurnSnapshot) {
        session.lastTurnSnapshot.historyLengthBeforeTurn = session.conversationHistory.length - currentTurnMessages.length;
      }
    } else {
      session.persistedContextMessages = sanitizePersistedContextMessages(session.conversationHistory);
      if (session.contextCheckpoint) {
        const tailSource = isCheckpointMessage(session.conversationHistory[0]) ? session.conversationHistory.slice(1) : session.conversationHistory;
        session.contextCheckpoint = {
          ...session.contextCheckpoint,
          recentTail: sanitizePersistedContextMessages(tailSource),
        };
      }
    }
    const persistedKind: PersistedConversation['kind'] = session.kind === 'global-agent' ? 'global-agent' : 'article';
    const conversation: PersistedConversation = {
      id: session.conversationId!,
      scope,
      kind: persistedKind,
      itemId: session.kind === 'article' ? session.itemId : undefined,
      ...(existingInStore?.itemKey ? { itemKey: existingInStore.itemKey } : {}),
      ...(existingInStore?.libraryType ? { libraryType: existingInStore.libraryType } : {}),
      ...(existingInStore?.groupId !== undefined ? { groupId: existingInStore.groupId } : {}),
      title: session.conversationTitle,
      favorite: session.favorite,
      createdAt: session.conversationCreatedAt,
      lastMessageAt: session.conversationLastMessageAt,
      updatedAt: Math.max(session.conversationLastMessageAt, existingInStore?.updatedAt ?? 0),
      turns: session.favorite ? session.persistedTurns : session.persistedTurns.slice(-100),
      contextMessages: session.persistedContextMessages,
      checkpoint: session.contextCheckpoint,
      codex: session.codex,
      ...(session.replyStyleId ? { replyStyle: session.replyStyleId } : {}),
    };
    session.persistedTurns = conversation.turns.map((entry) => ({ ...entry }));
    this.historyStore.upsert(conversation);
    this.synchronizePrunedSessions();
    const stored = this.historyStore.get(conversation.id);
    if (stored) {
      for (const candidate of this.sessionsMap.values()) {
        if (candidate === session || this.getSessionScope(candidate) !== scope) continue;
        this.restoreTranscript(candidate, stored);
      }
    }
    if (session.lastTurnSnapshot) session.lastTurnSnapshot.persistedTurnId = turn.id;
    this.notifyHistoryChanged();
  }

  /** Persist a model-context checkpoint without changing the durable UI transcript. */
  persistActiveContext(session: Session): void {
    const scope = this.getSessionScope(session);
    if (!scope || !session.conversationId || !session.conversationCreatedAt || !session.persistedTurns.length) return;
    session.persistedContextMessages = sanitizePersistedContextMessages(session.conversationHistory);
    const existing = this.historyStore.get(session.conversationId);
    if (!existing) return;
    this.historyStore.upsert({
      ...existing,
      ...(session.replyStyleId ? { replyStyle: session.replyStyleId } : { replyStyle: undefined }),
      contextMessages: session.persistedContextMessages,
      checkpoint: session.contextCheckpoint
        ? {
            ...session.contextCheckpoint,
            recentTail: sanitizePersistedContextMessages(session.contextCheckpoint.recentTail),
          }
        : undefined,
      codex: session.codex,
    });
  }

  removePersistedTurnForRetry(session: Session, turnId: string | undefined): void {
    if (!turnId || session.kind === 'translation') return;
    session.persistedTurns = session.persistedTurns.filter((turn) => turn.id !== turnId);
    // regenerateLastResponse has already restored the exact pre-turn boundary.
    session.persistedContextMessages = sanitizePersistedContextMessages(session.conversationHistory);
    if (session.contextCheckpoint) {
      const tailSource = isCheckpointMessage(session.conversationHistory[0]) ? session.conversationHistory.slice(1) : session.conversationHistory;
      session.contextCheckpoint = {
        ...session.contextCheckpoint,
        recentTail: sanitizePersistedContextMessages(tailSource),
      };
    }
    if (!session.persistedTurns.length) {
      if (session.conversationId) this.historyStore.delete(session.conversationId);
      session.conversationTitle = undefined;
      session.conversationLastMessageAt = undefined;
      return;
    }
    const scope = this.getSessionScope(session);
    if (!scope || !session.conversationId || !session.conversationCreatedAt) return;
    const lastMessageAt = session.persistedTurns.at(-1)!.createdAt;
    session.conversationLastMessageAt = lastMessageAt;
    const persistedKind: PersistedConversation['kind'] = session.kind === 'global-agent' ? 'global-agent' : 'article';
    this.historyStore.upsert({
      id: session.conversationId,
      scope,
      kind: persistedKind,
      itemId: session.kind === 'article' ? session.itemId : undefined,
      title: session.conversationTitle || getString('history-default-title' as any),
      favorite: session.favorite,
      createdAt: session.conversationCreatedAt,
      lastMessageAt,
      turns: session.persistedTurns,
      contextMessages: session.persistedContextMessages,
      checkpoint: session.contextCheckpoint,
      codex: session.codex,
      ...(session.replyStyleId ? { replyStyle: session.replyStyleId } : {}),
    });
  }

  /** Change the reply style of the session's conversation, for this and every later question. */
  setReplyStyle(session: Session, replyStyleId: string): void {
    if (session.kind === 'translation') return;
    const id = findReplyStyle(replyStyleId) ? replyStyleId : '';
    for (const candidate of this.sessionsMap.values()) {
      if (candidate === session || (session.conversationId && candidate.conversationId === session.conversationId)) candidate.replyStyleId = id;
    }
    const existing = session.conversationId ? this.historyStore.get(session.conversationId) : undefined;
    if (existing && (existing.replyStyle ?? '') !== id) {
      const { replyStyle: _previous, ...rest } = existing;
      this.historyStore.upsert({ ...rest, ...(id ? { replyStyle: id } : {}), updatedAt: Math.max(Date.now(), existing.updatedAt ?? 0) });
    }
    this.notifyHistoryChanged();
  }

  private getSessionMessageContainer(sessionId: string): HTMLElement | null {
    return sessionMessageContainer(sessionId);
  }

  private makeRoomForReader(sourceTabId: string): void {
    const sources = new Map<string, Session[]>();
    for (const session of this.sessionsMap.values()) {
      const id = session.sourceTabId;
      if (!id) continue;
      const sessions = sources.get(id) ?? [];
      sessions.push(session);
      sources.set(id, sessions);
    }
    if (sources.has(sourceTabId)) return;
    // Keep a reader's article and translation together. A background request
    // may still be awaiting a tool or host, so temporarily allow extra readers.
    for (const [id, sessions] of sources) {
      if (sources.size < MAX_READER_SOURCES) break;
      if (sessions.some((session) => session.activeRequestPromise || session.pending.abortController)) continue;
      for (const session of sessions) this.disposeReaderSession(session);
      removeWorkspaceSource(id, false);
      sources.delete(id);
    }
  }

  private disposeReaderSession(session: Session): void {
    const { id } = session;
    this.sessionsMap.delete(id);
    sharedAskUserRegistry.cancelForSession(id);
    sharedDisplayPayloadStore.deleteByPrefix(`${id}:`);
    const body = addon.data.sidePaneBodyMap?.get(id);
    try {
      if (body) releaseChatView(body);
    } finally {
      addon.data.sidePaneBodyMap?.delete(id);
      this.streamStore.deleteSession(id);
    }
  }

  getOrCreateSession(params: { sessionId: string; kind: ChatSessionKind; sourceTabId?: string; itemId?: number }): Session {
    const existing = this.sessionsMap.get(params.sessionId);
    if (existing) {
      existing.kind = params.kind;
      existing.sourceTabId = params.sourceTabId;
      existing.itemId = params.kind === 'global-agent' ? undefined : (params.itemId ?? existing.itemId);
      existing.lockedChatMode = params.kind === 'global-agent' ? 'agent' : params.kind === 'translation' ? 'normal' : undefined;
      if (existing.lockedChatMode) existing.chatMode = existing.lockedChatMode;
      this.ensureSessionConversation(existing);
      return existing;
    }

    if (params.sourceTabId) this.makeRoomForReader(params.sourceTabId);

    const lockedChatMode = params.kind === 'global-agent' ? 'agent' : params.kind === 'translation' ? 'normal' : undefined;
    const session = new Session(params.sessionId, {
      kind: params.kind,
      sourceTabId: params.sourceTabId,
      lockedChatMode,
    });
    session.itemId = params.kind === 'global-agent' ? undefined : params.itemId;
    this.sessionsMap.set(params.sessionId, session);
    this.ensureSessionConversation(session);
    return session;
  }

  clearSectionHistory(sectionId: string) {
    const session = this.sessionsMap.get(sectionId);
    if (session) {
      session.conversationHistory = [];
      session.usageTracker?.reset();
      session.committedRequestIds?.clear();
      session.lastTurnSnapshot = undefined;
      session.lastAssistantMessageId = undefined;
    }
    chatStreamStore.clear(sectionId);
    sharedDisplayPayloadStore.deleteByPrefix(`${sectionId}:`);
    sharedAskUserRegistry.cancelForSession(sectionId);
  }

  /**
   * Retry the last turn: remove the last assistant reply (UI + history) and
   * re-stream the original user message verbatim. Only the most recent reply
   * is retryable - older Retry buttons are disabled when a newer turn starts.
   */
  async regenerateLastResponse(session: Session) {
    const snap = session.lastTurnSnapshot;
    const messageId = session.lastAssistantMessageId;
    if (!snap || !messageId) return;
    if (session.pending.abortController) {
      session.pending.abortController.abort();
      session.pending.abortController = undefined;
    }
    chatStreamStore.removeEntry(session.id, messageId);
    if (session.conversationHistory.length >= snap.historyLengthBeforeTurn) {
      session.conversationHistory.length = snap.historyLengthBeforeTurn;
    }
    this.removePersistedTurnForRetry(session, snap.persistedTurnId);
    session.lastAssistantMessageId = undefined;
    await this.sendChatRequest({
      sessionId: session.id,
      sessionKind: session.kind,
      sourceTabId: session.sourceTabId,
      itemId: session.itemId,
      messagesOverride: { userMessage: snap.userMessage, systemMessage: snap.systemMessage },
      thinkingEffort: snap.thinkingEffort,
      translationRequest: snap.translationRequest,
      displayUserText: snap.displayUserText,
      displayReferenceText: snap.displayReferenceText,
      displayReferenceLocation: snap.displayReferenceLocation,
      displayReferences: snap.displayReferences,
      displaySourceLabel: snap.displaySourceLabel,
    });
  }

  /**
   * Translate the current selection through a mode-independent structured
   * output path. The normal/full-text/agent session mode is intentionally
   * ignored for this request.
   */
  async sendTranslationRequest(params: TranslationRequestParams) {
    const selectedText = params.selectedText ?? addon.data.selection.text;
    if (!selectedText?.trim()) throw new Error('No selected text available for translation.');
    const separateTab = getPref('translate.separateTab');
    const { sessionId, sessionKind } = getTranslationRoute(params.sourceTabId, separateTab);
    if (separateTab) {
      showTranslationWorkspace(params.sourceTabId);
    } else {
      selectWorkspaceKind('article', params.sourceTabId);
    }
    return this.sendChatRequest({
      ...params,
      sessionId,
      sessionKind,
      userPrompt: buildStructuredTranslationPrompt(params.targetLanguage, selectedText, params.sourceLabel),
      translationRequest: {
        includeHistory: !!params.manual && getPref('reader.keepContext') !== false,
        manual: params.manual,
        selectedText,
        targetLanguage: params.targetLanguage,
        modelKey: getTranslationModelKey({
          selectedText,
          useAlternativeModel: getPref('translate.useAlternativeModel'),
          useModelForWords: getPref('translate.useModelForWords'),
          modelKey: getPref('translate.modelId'),
        }),
      },
    });
  }

  async showArticleChat(tabId: string) {
    selectWorkspaceKind('article', tabId);
    await this.showChatHost();
  }

  private async showChatHost() {
    if (this.getCurrentHostMode() === 'window') {
      await ensureChatWindowReady();
      focusChatWindow();
    } else {
      // Sidebar mode: reveal the independent side pane (mirrors focusing the
      // chat window) so popup actions land in a visible panel.
      openSidePane();
    }
  }

  getCurrentHostMode(): ChatHostMode {
    const location = this.chatHostMode || getPref('chat.location');
    ztoolkit.log('Current chat host mode:', location);
    return location === 'window' ? 'window' : 'sidebar';
  }

  // ────────────────────────────────────────────────────────────────────────

  async buildSystemContent(params: {
    metadata?: ItemMetadata;
    itemId?: number;
    chatMode?: 'normal' | 'full-text' | 'agent';
    imageCapableModel?: boolean;
    session?: Session;
  }): Promise<string> {
    const { metadata, itemId, imageCapableModel, session } = params;
    let chatMode = params.chatMode;
    let systemPrompt = SYSTEM_PROMPT_PREFIX;

    // Append item metadata if enabled (stable → cacheable)
    if (getPref('chat.autoAttachItemData') && metadata) {
      const metadataLines: string[] = ['# Item Metadata'];
      const metadataFieldLabels: Array<[keyof ItemMetadata, string]> = [
        ['itemId', 'Item ID'],
        ['title', 'Title'],
        ['authors', 'Authors'],
        ['abstract', 'Abstract'],
        ['publication', 'Publication'],
        ['itemType', 'Item Type'],
        ['publicationDate', 'Publication Date'],
      ];
      for (const [key, label] of metadataFieldLabels) {
        const value = metadata[key];
        if (!value) {
          continue;
        }
        metadataLines.push(Array.isArray(value) ? `${label}: ${value.join(', ')}` : `${label}: ${value}`);
      }
      systemPrompt += '\n\n' + metadataLines.join('\n');
    }

    // Append full text if enabled (stable → cacheable).
    // Agent mode skips this — the agent discovers content on demand via
    // grep/read (see Tool Orchestration), so we don't bloat the prompt.
    if (chatMode === 'full-text' && itemId !== undefined) {
      const fullText = await getItemFullText(itemId);
      if (fullText) {
        const active = addon.data.userProviderConfigV2?.active;
        const contextLimit = getActiveModelContextLimit();
        const fingerprint = `${itemId}:${active?.providerId ?? ''}:${active?.modelId ?? ''}:${createDocumentFingerprint(fullText)}`;
        const fullDocumentBlock = '\n\n# Full Document Text\n<fulldoc>\n' + fullText + '\n</fulldoc>';
        const unsafe = calculateContextBudget({
          messages: [{ role: 'system', content: systemPrompt + fullDocumentBlock }],
          contextLimit,
          outputAllowance: 4096,
        }).shouldCompact;
        const previousChoice = unsafe ? this.fullTextChoices.get(fingerprint) : undefined;
        let useSnapshot = previousChoice === 'snapshot';
        if (previousChoice === 'agent' && session) {
          session.chatMode = 'agent';
          chatMode = 'agent';
        } else if (previousChoice === 'cancel') {
          const error = new Error('Full-text request cancelled.');
          error.name = 'FullTextRequestCancelledError';
          throw error;
        }
        if (unsafe && !previousChoice) {
          const dialogDoc = (session && this.getSessionMessageContainer(session.id)?.ownerDocument) ?? Zotero.getMainWindow().document;
          const result = await openChatConfirmDialog(
            dialogDoc,
            {
              title: getString('long-document-title'),
              message: getString('long-document-message'),
              actions: [
                { id: 'agent', label: getString('long-document-switch-agent'), variant: 'primary' },
                { id: 'snapshot', label: getString('long-document-use-snapshot'), variant: 'secondary' },
                { id: 'cancel', label: getString('dialog-cancel'), variant: 'cancel' },
              ],
            },
            session?.pending.abortController?.signal
          );
          if (result === 'agent' && session) {
            this.fullTextChoices.set(fingerprint, 'agent');
            session.chatMode = 'agent';
            chatMode = 'agent';
          } else if (result === 'snapshot') {
            useSnapshot = true;
            this.fullTextChoices.set(fingerprint, 'snapshot');
          } else {
            this.fullTextChoices.set(fingerprint, 'cancel');
            const error = new Error('Full-text request cancelled.');
            error.name = 'FullTextRequestCancelledError';
            throw error;
          }
        }
        if (chatMode === 'full-text') {
          if (useSnapshot) {
            const snapshotBudget = Math.max(4096, Math.min(32000, Math.round((contextLimit ?? 64000) * 0.35)));
            const snapshot = buildDocumentSnapshot(fullText, metadata, snapshotBudget);
            systemPrompt +=
              '\n\n# Document Snapshot\nThis is a deterministic partial snapshot, not the complete document. Do not claim that it contains the full text.\n<document-snapshot>\n' +
              snapshot +
              '\n</document-snapshot>';
          } else {
            systemPrompt += fullDocumentBlock;
          }
        }
      }
    }

    // Agent instructions: ask user when intent is unclear, plus tool orchestration
    if (chatMode === 'agent') {
      systemPrompt += getAgentInstructionsPrompt(session?.kind === 'global-agent');
    }

    if (imageCapableModel) {
      systemPrompt += IMAGE_ANALYSIS_PROMPT;
      if (chatMode === 'agent') {
        systemPrompt += IMAGE_ANALYSIS_AGENT_SUFFIX;
      }
    }

    const replyStyle = session && session.kind !== 'translation' ? findReplyStyle(session.replyStyleId) : undefined;
    if (replyStyle) systemPrompt += replyStyleSection(replyStyle);

    return systemPrompt;
  }

  async sendChatRequest(params: ChatRequestParams) {
    const readerContext =
      params.sessionKind === 'global-agent' && !params.messagesOverride
        ? params.globalReaderContext === undefined
          ? snapshotGlobalReaderContext()
          : params.globalReaderContext
        : null;
    // Translation requests carry their own immutable selection snapshot. Do
    // not read the mutable global selection after the button was clicked.
    const selectionSourceTabId = (addon.data.selection.currentReader as any)?.tabID as string | undefined;
    const canUseCurrentSelection = params.sessionKind !== 'global-agent' && !!params.sourceTabId && selectionSourceTabId === params.sourceTabId;
    const currentSelection = params.selectionSnapshot === undefined && canUseCurrentSelection ? getCurrentSelectionSnapshot(params.sourceTabId) : {};
    const selectedText =
      params.translationRequest?.selectedText ?? (params.selectionSnapshot !== undefined ? params.selectionSnapshot.text : currentSelection.text);
    const referenceLocation = params.translationRequest
      ? undefined
      : params.selectionSnapshot !== undefined
        ? params.selectionSnapshot.location
        : currentSelection.location;
    const sessionId = params.sessionId;
    const sourceTabId = params.sourceTabId;
    const itemId = params.itemId ?? (sourceTabId ? getItemIdFromTab(sourceTabId) : undefined);

    if (params.sessionKind !== 'global-agent' && sourceTabId === undefined && itemId === undefined) {
      throw new Error('No article available for chat request.');
    }

    const session = this.getOrCreateSession({
      sessionId,
      kind: params.sessionKind,
      sourceTabId,
      itemId,
    });

    // Popup actions may be triggered while the previous answer is still
    // streaming. Abort first and wait for that stream's end/error handler to
    // finish before touching the shared pending state for the next request.
    if (params.isFromPopup) {
      const supersededSessions = Array.from(this.sessionsMap.values()).filter(
        (candidate) => !!candidate.activeRequestPromise && (candidate === session || (!!sourceTabId && candidate.sourceTabId === sourceTabId))
      );
      for (const candidate of supersededSessions) candidate.pending.abortController?.abort();
      await Promise.all(
        supersededSessions.map(async (candidate) => {
          try {
            await candidate.activeRequestPromise;
          } catch (e) {
            // Stream functions normally consume their own errors. A
            // defensive catch still allows the newly selected action to run.
            ztoolkit.log('[chat] superseded popup request cleanup failed:', e);
          }
        })
      );
    }

    ztoolkit.log('[chat] sendChatRequest', {
      sessionId,
      sourceTabId,
      itemId,
      chatMode: session.effectiveChatMode,
      sourceLabel: params.sourceLabel,
    });

    // Automatic translation can fire on every selection. Only an explicit
    // toolbar action may start a new conversation and reset backend bindings.
    if (params.isFromPopup && (!params.translationRequest || params.translationRequest.manual) && getPref('reader.keepContext') === false) {
      if (session.kind === 'article') this.startNewConversation(session);
    }
    const metadata = itemId !== undefined && getPref('chat.autoAttachItemData') ? getItemMetadata(itemId) : undefined;

    session.pending.isNewSource = !!params.sourceLabel && session.sourceLabel !== params.sourceLabel;

    // A source change also invalidates the previous selection cache.
    if (session.pending.isNewSource && session.sourceLabel) {
      session.conversationHistory = [];
      session.persistedContextMessages = [];
      session.contextCheckpoint = undefined;
      session.usageTracker?.reset();
      session.committedRequestIds?.clear();
      // History reset means the model has no memory of prior turns, so the
      // "last sent selection" tracking must also reset — otherwise a popup
      // action that fires with the same selection as before would suppress
      // the block and leave the new conversation without any selection context.
      session.lastSentSelectionText = undefined;
      session.lastSentSelectionContext = undefined;
    }
    if (session.pending.abortController) {
      session.pending.abortController.abort();
      session.pending.abortController = undefined;
    }
    const AC = (typeof AbortController !== 'undefined' ? AbortController : (Zotero.getMainWindow() as any).AbortController) as typeof AbortController;
    const abortController = new AC();
    session.pending.abortController = abortController;
    session.pending.requestId = ++session.requestSequence;
    session.pending.historyCommitted = false;
    session.pending.turnRecorded = false;
    const messagesPromise: Promise<ModelMessage[]> = (async () => {
      // Retry path: replay the snapshotted messages verbatim. Skip context
      // resolution / selectionBlock / lastSentSelectionText so the retried
      // turn is a faithful replay of the original user message.
      if (params.messagesOverride) {
        const userMsg = params.messagesOverride.userMessage;
        const systemMsg = params.messagesOverride.systemMessage;
        session.pending.userMessage = userMsg;
        session.pending.systemMessage = systemMsg;
        session.lastTurnSnapshot = {
          userMessage: userMsg,
          systemMessage: systemMsg,
          thinkingEffort: params.thinkingEffort,
          translationRequest: params.translationRequest,
          historyLengthBeforeTurn: session.conversationHistory.length,
          displayUserText: params.displayUserText,
          displayReferenceText: params.displayReferenceText,
          displayReferenceLocation: params.displayReferenceLocation,
          displayReferences: params.displayReferences,
          displaySourceLabel: params.displaySourceLabel,
        };
        if (params.translationRequest && !params.translationRequest.includeHistory) return [systemMsg, userMsg];
        return session.conversationHistory.length > 0 ? [systemMsg, ...session.conversationHistory, userMsg] : [systemMsg, userMsg];
      }
      // get selection context
      const contextPromise =
        params.selectionSnapshot !== undefined ? params.selectionSnapshot.contextPromise : (params.contextPromise ?? currentSelection.contextPromise);
      const selectionContext = await waitForSelectionContext(contextPromise, { signal: abortController.signal });

      ztoolkit.log('[chat] sendChatRequest:selection-context', {
        hasSelectionContext: Boolean(selectionContext),
        selectionContextLength: selectionContext?.length ?? 0,
      });

      // Tool captures belong to their tool result. Only explicit attachments belong to a new user turn.
      const images = params.translationRequest ? [] : (params.images ?? addon.data.inputImages.get(sessionId) ?? []);
      const hasImages = images.length > 0;
      const modelSupportsImage = hasImages && checkModelSupportsImage();
      // Model capability is stable per active model — drives the (cacheable)
      // image-instructions section in the system prompt, independent of
      // whether images are attached this turn.
      const imageCapableModel = checkModelSupportsImage();

      const systemContent = params.translationRequest
        ? TRANSLATION_SYSTEM_PROMPT
        : await this.buildSystemContent({
            metadata,
            itemId: itemId,
            chatMode: session.effectiveChatMode,
            imageCapableModel,
            session,
          });
      const systemMsg: SystemModelMessage = {
        role: 'system',
        content: systemContent,
      };

      if (hasImages && !imageCapableModel) {
        ztoolkit.log('[chat] Model does not support image input, sending text only');
      }

      // Build the per-turn document-context block that travels inside the
      // user message (not the system prompt). Keeping it here — instead of in
      // the system prompt — means switching selections no longer invalidates
      // the cacheable system prefix, and each historical turn carries its own
      // selection so multi-round context stays aligned.
      // Note: the displayed user bubble is built from the raw prompt text
      // (see inputArea.ts / messages.ts), so this block never reaches the
      // UI or the copy button.
      const contextLeft = selectionContext?.[0] || '';
      const contextRight = selectionContext?.[2] || '';
      const contextKey = JSON.stringify([contextLeft, contextRight]);
      let selectionBlock = '';
      // Only emit selection tags when the state changed since the last turn:
      //  - first turn with a selection → emit <selection> + <context>
      //  - same selection and surrounding context as last turn → omit (avoid redundant tokens,
      //    and keep multi-round history from repeating the same block)
      //  - transition from "had selection" → "no selection" → emit
      //    <no-selection> only (no <context>), so the model knows the user
      //    cleared the selection and doesn't carry the prior context forward
      //  - no selection now and none was sent last turn → emit nothing
      if (params.references?.length) {
        // Explicitly added passages always travel with their own comments,
        // including repeated quotations with a new comment.
        const contexts = await Promise.all(
          params.references.map((entry) => waitForSelectionContext(entry.contextPromise, { signal: abortController.signal }))
        );
        selectionBlock = params.references.map((entry, i) => formatReference(entry, contexts[i])).join('');
        session.lastSentSelectionText = params.references.at(-1)?.text;
        session.lastSentSelectionContext = undefined;
      } else if (selectedText) {
        if (params.translationRequest || session.lastSentSelectionText !== selectedText || session.lastSentSelectionContext !== contextKey) {
          selectionBlock = formatReference({ text: selectedText }, selectionContext);
        }
        session.lastSentSelectionText = selectedText;
        session.lastSentSelectionContext = contextKey;
      } else {
        const hadSelectionLastTurn = session.lastSentSelectionText !== undefined;
        if (hadSelectionLastTurn) {
          selectionBlock = '<no-selection>The user has cleared the selection.</no-selection>\n\n';
        }
        session.lastSentSelectionText = undefined;
        session.lastSentSelectionContext = undefined;
      }

      const contextPrefix =
        params.sessionKind === 'global-agent' ? globalReaderContextPrefix(readerContext, session.conversationHistory) : selectionBlock;
      let userContent: UserModelMessage['content'];
      if (modelSupportsImage) {
        let promptText = params.userPrompt;
        if (!promptText.trim() && getPref('chat.autoImagePrompt')) {
          const locale = (Zotero as any).locale || 'zh-CN';
          const outputLang = String(locale).startsWith('en') ? 'English' : '中文';
          promptText = getAutoImagePrompt(outputLang);
          ztoolkit.log('[chat] Auto-supplementing image prompt');
        }
        userContent = [{ type: 'text', text: contextPrefix + promptText }, ...imageMessageParts(images)];
        ztoolkit.log(`[chat] Sending with ${images.length} image(s)`);
      } else {
        userContent = contextPrefix + params.userPrompt;
      }

      const userMsg: UserModelMessage = {
        role: 'user',
        content: userContent,
      };

      session.pending.userMessage = userMsg;
      session.pending.systemMessage = systemMsg;
      // Snapshot this turn for the Retry button. historyLengthBeforeTurn is
      // captured after the pre-turn trim above, before the turn's messages
      // get appended at stream end - so Retry can truncate back to here.
      session.lastTurnSnapshot = {
        userMessage: userMsg,
        systemMessage: systemMsg,
        thinkingEffort: params.thinkingEffort,
        translationRequest: params.translationRequest,
        historyLengthBeforeTurn: session.conversationHistory.length,
        displayUserText: params.translationRequest ? undefined : (params.displayUserText ?? params.userPrompt),
        displayReferenceText: selectedText,
        displayReferenceLocation: referenceLocation,
        displayReferences: session.pending.displayReferences,
        displaySourceLabel: session.pending.isNewSource ? params.sourceLabel : undefined,
      };

      // Clear images for this tab after building the message
      if (images.length > 0) {
        addon.data.inputImages.delete(sessionId);
      }

      // Build history slice for sidebar multi-turn
      if ((!params.translationRequest || params.translationRequest.includeHistory) && session.conversationHistory.length > 0) {
        return [systemMsg, ...session.conversationHistory, userMsg];
      }
      return [systemMsg, userMsg];
    })();
    // The host may still be mounting when cancellation rejects the message
    // builder. The backend below remains responsible for displaying errors.
    void messagesPromise.catch(() => undefined);

    session.sourceLabel = params.sourceLabel ?? session.sourceLabel;
    session.pending.thinkingEffortOverride = params.thinkingEffort;
    session.pending.translationRequest = params.translationRequest;
    session.pending.displayUserText = params.messagesOverride
      ? params.displayUserText
      : params.translationRequest
        ? undefined
        : (params.displayUserText ?? params.userPrompt);
    session.pending.displayReferenceText = params.messagesOverride ? params.displayReferenceText : selectedText;
    session.pending.displayReferences = params.messagesOverride
      ? params.displayReferences
      : params.references?.length
        ? displayReferences(params.references)
        : undefined;
    session.pending.displayReferenceLocation = params.messagesOverride ? params.displayReferenceLocation : referenceLocation;
    session.pending.displaySourceLabel = params.messagesOverride
      ? params.displaySourceLabel
      : session.pending.isNewSource
        ? params.sourceLabel
        : undefined;
    session.pending.shouldRenderUserBubble = !!params.isFromPopup && !params.messagesOverride && !!session.pending.displayUserText?.trim();

    if (params.sessionKind === 'translation' && sourceTabId) {
      showTranslationWorkspace(sourceTabId);
    } else if (params.sessionKind === 'article' && sourceTabId) {
      selectWorkspaceKind('article', sourceTabId);
    }

    await this.showChatHost();

    // Popup actions have no InputArea sender to create their user bubble.
    // Append it to the host store immediately so every subscribed window sees it.
    if (session.pending.shouldRenderUserBubble && session.pending.displayUserText?.trim()) {
      chatStreamStore.appendUserEntry(session.id, {
        text: session.pending.displayUserText.trim(),
        reference: session.pending.displayReferenceText,
        referenceLocation: session.pending.displayReferenceLocation,
        references: session.pending.displayReferences,
      });
      session.pending.shouldRenderUserBubble = false;
    }

    session.pending.codexRetry = !!params.messagesOverride;
    this.notifyHistoryChanged();
    ztoolkit.log('[chat] sendChatRequest:stream-start', {
      sectionId: sessionId,
    });
    const requestPromise = this.stream(messagesPromise, session, params.translationRequest);
    session.activeRequestPromise = requestPromise;
    try {
      await requestPromise;
    } finally {
      if (session.activeRequestPromise === requestPromise) {
        session.activeRequestPromise = undefined;
        // Stream cleanup ran while this promise still blocked the host switch.
        this.notifyHistoryChanged();
      }
    }
  }
}
