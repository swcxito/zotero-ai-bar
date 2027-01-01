import type {
  ChatBackendKind,
  ChatMessageMetadata,
  ChatMessageSnapshot,
  SessionTranscriptEntry,
  SessionTranscriptState,
} from '../types/chatUIMessage';
import type { ChatImage } from '../utils/chatImages';
import { savedPresentation } from './chatHistoryActivity';
import { readHistoryImages } from './chatHistoryImages';
import { displayReferences } from './chatReferences';
import type { PersistedTurn } from './chatHistoryStore';

type UserEntryInput = Omit<Extract<SessionTranscriptEntry, { kind: 'user' }>, 'kind' | 'id' | 'createdAt'> & { id?: string };

interface SessionTranscriptRecord {
  sessionId: string;
  conversationId: string;
  entries: SessionTranscriptEntry[];
  streaming: boolean;
  activeMessageId?: string;
  activeRequestId?: number;
  subscribers: Set<(state: SessionTranscriptState) => void>;
}

// Copy only metadata fields. Runner options can contain callbacks and host objects.
export function messageMetadata({
  sessionId,
  requestId,
  messageId,
  backend,
  sourceLabel,
  translationPreview,
}: ChatMessageMetadata): ChatMessageMetadata {
  return { sessionId, requestId, messageId, backend, sourceLabel, translationPreview };
}

export function createInitialSnapshot(params: ChatMessageMetadata): ChatMessageSnapshot {
  return {
    revision: 0,
    message: { id: params.messageId, role: 'assistant', parts: [], metadata: messageMetadata(params) },
    answerMarkdown: '',
    started: false,
    complete: false,
    aborted: false,
  };
}

export function buildSavedAssistantSnapshot(sessionId: string, turn: PersistedTurn, index: number): ChatMessageSnapshot {
  const messageId = `saved:${turn.id || index}`;
  const text = turn.assistantMarkdown || '';
  return {
    revision: 1,
    ...(turn.activity?.length && { presentation: savedPresentation(turn.activity, text) }),
    message: {
      id: messageId,
      role: 'assistant',
      parts: text ? [{ type: 'text', text, state: 'done' }] : [],
      metadata: {
        sessionId,
        requestId: 0,
        messageId,
        backend: 'saved',
        sourceLabel: turn.sourceLabel,
        translationPreview: !turn.userText ? turn.referenceText : undefined,
        completed: true,
      },
    },
    usage: turn.usage,
    answerMarkdown: text,
    previewText: text.replace(/\s+/g, ' ').trim(),
    started: true,
    complete: true,
    aborted: false,
    retryDisabled: true,
  };
}

/**
 * Host-side session transcript store.
 *
 * Holds immutable `ChatMessageSnapshot` entries per session, completely detached
 * from any window or DOM node. Multiple windows (main sidebar, reader sidebar,
 * standalone chat window) subscribe independently and receive the latest state on
 * mount without interrupting background sessions when a window unloads.
 */
export class ChatStreamStore {
  private readonly records = new Map<string, SessionTranscriptRecord>();
  private messageSeq = 0;

  private savedEntries(record: SessionTranscriptRecord, conversationId: string, turns: readonly PersistedTurn[]): SessionTranscriptEntry[] {
    const entries: SessionTranscriptEntry[] = [];
    const attachments = new Map<SessionTranscriptEntry, ChatImage[]>();
    const reads: Promise<void>[] = [];
    turns.forEach((turn, index) => {
      const images = readHistoryImages(conversationId, turn.id);
      if (turn.userText || turn.references?.length || images) {
        const user: SessionTranscriptEntry = {
          kind: 'user',
          id: `saved-user:${turn.id || index}`,
          text: turn.userText,
          references: turn.references && displayReferences(turn.references),
          referenceLocation: turn.referenceLocation,
          reference: turn.referenceText?.trim() ? turn.referenceText : undefined,
          createdAt: turn.createdAt,
        };
        entries.push(user);
        if (images)
          reads.push(
            images.then((loaded) => {
              attachments.set(user, loaded);
            })
          );
      }
      const snap = buildSavedAssistantSnapshot(record.sessionId, turn, index);
      entries.push({ kind: 'assistant', id: snap.message.id, snapshot: snap, saved: true });
    });
    if (reads.length) {
      void Promise.all(reads).then(() => {
        // Apply one batch to the original rows only. A live reply may already
        // follow them, or a different conversation may have replaced them.
        if (this.records.get(record.sessionId) !== record || !record.entries.some((entry) => attachments.has(entry))) return;
        record.entries = record.entries.flatMap((entry): SessionTranscriptEntry[] => {
          const images = attachments.get(entry);
          if (!images || entry.kind !== 'user') return [entry];
          if (images.length) return [{ ...entry, images }];
          return entry.text || entry.references?.length ? [entry] : [];
        });
        this.emit(record);
      });
    }
    return entries;
  }

  private ensure(sessionId: string): SessionTranscriptRecord {
    let record = this.records.get(sessionId);
    if (!record) {
      record = {
        sessionId,
        conversationId: '',
        entries: [],
        streaming: false,
        subscribers: new Set(),
      };
      this.records.set(sessionId, record);
    }
    return record;
  }

  private toState(record: SessionTranscriptRecord): SessionTranscriptState {
    return {
      sessionId: record.sessionId,
      conversationId: record.conversationId,
      entries: record.entries,
      streaming: record.streaming,
    };
  }

  private emit(record: SessionTranscriptRecord): void {
    const state = this.toState(record);
    for (const listener of Array.from(record.subscribers)) {
      try {
        listener(state);
      } catch {
        // Isolate subscriber failures so one closing window never breaks others.
      }
    }
  }

  getState(sessionId: string): SessionTranscriptState {
    // A late view read must not recreate an evicted transcript.
    const record = this.records.get(sessionId);
    return record ? this.toState(record) : { sessionId, conversationId: '', entries: [], streaming: false };
  }

  subscribe(sessionId: string, listener: (state: SessionTranscriptState) => void): () => void {
    const record = this.ensure(sessionId);
    record.subscribers.add(listener);
    listener(this.toState(record));
    return () => {
      record.subscribers.delete(listener);
    };
  }

  subscriberCount(sessionId: string): number {
    return this.records.get(sessionId)?.subscribers.size ?? 0;
  }

  private userEntry(entry: UserEntryInput): SessionTranscriptEntry {
    return {
      kind: 'user',
      id: entry.id ?? `user-${++this.messageSeq}`,
      text: entry.text,
      images: entry.images?.length ? [...entry.images] : undefined,
      references: entry.references,
      referenceLocation: entry.referenceLocation,
      reference: entry.reference?.trim() ? entry.reference : undefined,
      createdAt: Date.now(),
    };
  }

  appendUserEntry(sessionId: string, entry: UserEntryInput): string {
    const record = this.ensure(sessionId);
    const user = this.userEntry(entry);
    record.entries = [...record.entries, user];
    this.emit(record);
    return user.id;
  }

  startAssistantTurn(params: {
    sessionId: string;
    conversationId?: string;
    requestId: number;
    backend: ChatBackendKind;
    sourceLabel?: string;
    translationPreview?: string;
    userBubble?: UserEntryInput;
  }): { messageId: string; snapshot: ChatMessageSnapshot } {
    const record = this.ensure(params.sessionId);
    if (params.conversationId !== undefined) record.conversationId = params.conversationId;

    // Disable retry on all prior assistant entries once a new turn begins.
    const nextEntries: SessionTranscriptEntry[] = record.entries.map((entry) =>
      entry.kind === 'assistant' && !entry.snapshot.retryDisabled ? { ...entry, snapshot: { ...entry.snapshot, retryDisabled: true } } : entry
    );

    if (params.userBubble && (params.userBubble.text?.trim() || params.userBubble.references?.length || params.userBubble.images?.length)) {
      nextEntries.push(this.userEntry({ ...params.userBubble, text: params.userBubble.text?.trim() }));
    }

    const messageId = `msg-${++this.messageSeq}`;
    const snapshot = { ...createInitialSnapshot({ ...params, messageId }), retryDisabled: false };

    nextEntries.push({ kind: 'assistant', id: messageId, snapshot });
    record.entries = nextEntries;
    record.streaming = true;
    record.activeMessageId = messageId;
    record.activeRequestId = params.requestId;
    this.emit(record);
    return { messageId, snapshot };
  }

  updateAssistantSnapshot(sessionId: string, requestId: number, snapshot: ChatMessageSnapshot): boolean {
    const record = this.records.get(sessionId);
    if (!record || record.activeRequestId !== requestId || record.activeMessageId !== snapshot.message.id) return false;
    const index = record.entries.findIndex((entry) => entry.kind === 'assistant' && entry.id === snapshot.message.id);
    const current = record.entries[index];
    if (current?.kind !== 'assistant' || current.snapshot.revision > snapshot.revision) return false;
    if (current.snapshot.revision === snapshot.revision) return true;
    const nextEntries = record.entries.slice();
    nextEntries[index] = { ...current, snapshot: { ...snapshot, retryDisabled: current.snapshot.retryDisabled } };
    record.entries = nextEntries;
    if (snapshot.complete) {
      record.streaming = false;
    }
    this.emit(record);
    return true;
  }

  removeEntry(sessionId: string, entryId: string): boolean {
    const record = this.records.get(sessionId);
    if (!record) return false;
    const filtered = record.entries.filter((entry) => entry.id !== entryId);
    if (filtered.length === record.entries.length) return false;
    record.entries = filtered;
    if (record.activeMessageId === entryId) {
      record.activeMessageId = undefined;
      record.streaming = false;
    }
    this.emit(record);
    return true;
  }

  clear(sessionId: string, conversationId = ''): void {
    this.hydratePersistedTurns(sessionId, conversationId, [], true);
  }

  /**
   * Hydrate persisted turns for a session/conversation. Never clobbers an
   * active live stream or replays identical conversation data unless `force`.
   */
  hydratePersistedTurns(sessionId: string, conversationId: string, turns: readonly PersistedTurn[], force = false): boolean {
    const record = this.ensure(sessionId);
    if (!force && record.streaming) return false;
    if (!force && record.conversationId === conversationId && (record.entries.length > 0 || turns.length === 0)) {
      return false;
    }
    const entries = this.savedEntries(record, conversationId, turns);
    record.conversationId = conversationId;
    record.entries = entries;
    record.streaming = false;
    record.activeMessageId = undefined;
    record.activeRequestId = undefined;
    this.emit(record);
    return true;
  }

  /** Replace only the persisted prefix when WebDAV syncs during a local request. */
  refreshPendingHistory(sessionId: string, conversationId: string, turns: readonly PersistedTurn[], messageId?: string): void {
    const record = this.records.get(sessionId);
    if (!record || record.conversationId !== conversationId) return;
    // The user bubble can be appended before startAssistantTurn registers the reply.
    let start = messageId ? record.entries.findIndex((entry) => entry.id === messageId) : record.entries.length;
    if (start < 0 || (record.streaming && record.activeMessageId !== messageId)) return;
    if (record.entries[start - 1]?.kind === 'user') start--;
    record.entries = [...this.savedEntries(record, conversationId, turns), ...record.entries.slice(start)];
    this.emit(record);
  }

  getLatestAssistantSnapshot(sessionId: string): ChatMessageSnapshot | undefined {
    const record = this.records.get(sessionId);
    if (!record) return undefined;
    for (let i = record.entries.length - 1; i >= 0; i--) {
      const entry = record.entries[i];
      if (entry.kind === 'assistant') return entry.snapshot;
    }
    return undefined;
  }

  deleteSession(sessionId: string): void {
    this.records.delete(sessionId);
  }
}

export const chatStreamStore = new ChatStreamStore();
