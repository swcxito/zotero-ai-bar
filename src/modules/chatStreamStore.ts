import type { ChatBackendKind, ChatMessageSnapshot, SessionTranscriptEntry, SessionTranscriptState } from '../types/chatUIMessage';
import type { PersistedTurn } from './chatHistoryStore';

interface SessionTranscriptRecord {
  sessionId: string;
  conversationId: string;
  entries: SessionTranscriptEntry[];
  streaming: boolean;
  activeMessageId?: string;
  activeRequestId?: number;
  subscribers: Set<(state: SessionTranscriptState) => void>;
}

function buildSavedAssistantSnapshot(sessionId: string, turn: PersistedTurn, index: number): ChatMessageSnapshot {
  const messageId = `saved:${turn.id || index}`;
  const text = turn.assistantMarkdown || '';
  return {
    revision: 1,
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
    partMeta: text ? [{ key: `saved-text:${messageId}` }] : [],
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
    return this.toState(this.ensure(sessionId));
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

  appendUserEntry(sessionId: string, entry: { text?: string; images?: string[]; reference?: string; id?: string }): string {
    const record = this.ensure(sessionId);
    const id = entry.id ?? `user-${++this.messageSeq}`;
    record.entries = [
      ...record.entries,
      {
        kind: 'user',
        id,
        text: entry.text,
        images: entry.images?.length ? [...entry.images] : undefined,
        reference: entry.reference?.trim() ? entry.reference : undefined,
        createdAt: Date.now(),
      },
    ];
    this.emit(record);
    return id;
  }

  startAssistantTurn(params: {
    sessionId: string;
    conversationId?: string;
    requestId: number;
    backend: ChatBackendKind;
    sourceLabel?: string;
    translationPreview?: string;
    userBubble?: { text: string; reference?: string; images?: string[] };
  }): { messageId: string; snapshot: ChatMessageSnapshot } {
    const record = this.ensure(params.sessionId);
    if (params.conversationId !== undefined) record.conversationId = params.conversationId;

    // Disable retry on all prior assistant entries once a new turn begins.
    const nextEntries: SessionTranscriptEntry[] = record.entries.map((entry) =>
      entry.kind === 'assistant' && !entry.snapshot.retryDisabled ? { ...entry, snapshot: { ...entry.snapshot, retryDisabled: true } } : entry
    );

    if (params.userBubble && (params.userBubble.text.trim() || params.userBubble.images?.length)) {
      nextEntries.push({
        kind: 'user',
        id: `user-${++this.messageSeq}`,
        text: params.userBubble.text.trim(),
        images: params.userBubble.images?.length ? [...params.userBubble.images] : undefined,
        reference: params.userBubble.reference?.trim() ? params.userBubble.reference : undefined,
        createdAt: Date.now(),
      });
    }

    const messageId = `msg-${++this.messageSeq}`;
    const snapshot: ChatMessageSnapshot = {
      revision: 0,
      message: {
        id: messageId,
        role: 'assistant',
        parts: [],
        metadata: {
          sessionId: params.sessionId,
          requestId: params.requestId,
          messageId,
          backend: params.backend,
          sourceLabel: params.sourceLabel,
          translationPreview: params.translationPreview,
        },
      },
      partMeta: [],
      answerMarkdown: '',
      started: false,
      complete: false,
      aborted: false,
      retryDisabled: false,
    };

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
    if (!record) return false;
    if (record.activeRequestId !== undefined && record.activeRequestId !== requestId) {
      // Allow updating an already-registered entry only if it matches requestId.
      const existing = record.entries.find((e) => e.kind === 'assistant' && e.id === snapshot.message.id);
      if (!existing || existing.kind !== 'assistant' || existing.snapshot.message.metadata?.requestId !== requestId) {
        return false;
      }
    }
    const index = record.entries.findIndex((entry) => entry.kind === 'assistant' && entry.id === snapshot.message.id);
    if (index < 0) return false;

    const current = record.entries[index];
    if (current.kind === 'assistant' && current.snapshot.revision === snapshot.revision) return true;

    const nextEntries = record.entries.slice();
    nextEntries[index] = {
      kind: 'assistant',
      id: snapshot.message.id,
      snapshot: { ...snapshot, retryDisabled: current.kind === 'assistant' ? current.snapshot.retryDisabled : false },
    };
    record.entries = nextEntries;
    if (snapshot.complete && record.activeMessageId === snapshot.message.id) {
      record.streaming = false;
    }
    this.emit(record);
    return true;
  }

  setStreaming(sessionId: string, streaming: boolean): void {
    const record = this.ensure(sessionId);
    if (record.streaming === streaming) return;
    record.streaming = streaming;
    this.emit(record);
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
    const record = this.ensure(sessionId);
    record.conversationId = conversationId;
    record.entries = [];
    record.streaming = false;
    record.activeMessageId = undefined;
    record.activeRequestId = undefined;
    this.emit(record);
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
    const entries: SessionTranscriptEntry[] = [];
    turns.forEach((turn, index) => {
      if (turn.userText) {
        entries.push({
          kind: 'user',
          id: `saved-user:${turn.id || index}`,
          text: turn.userText,
          reference: turn.referenceText?.trim() ? turn.referenceText : undefined,
          createdAt: turn.createdAt,
        });
      }
      const snap = buildSavedAssistantSnapshot(sessionId, turn, index);
      entries.push({ kind: 'assistant', id: snap.message.id, snapshot: snap, saved: true });
    });
    record.conversationId = conversationId;
    record.entries = entries;
    record.streaming = false;
    record.activeMessageId = undefined;
    record.activeRequestId = undefined;
    this.emit(record);
    return true;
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
