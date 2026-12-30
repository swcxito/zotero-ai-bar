/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * turnHistory.ts
 *
 * Pure business-layer request identity, turn history commitment, and
 * persistence sanitization helpers. Keeps live ModelMessage[] context
 * separate from persisted history and UI transcript state.
 */

import type { ModelMessage, UserModelMessage } from 'ai';
import { stripToolAnswerMarker } from '../utils/toolAnswer';
import { createCheckpointMessage, extractCheckpointSummary, isCheckpointMessage } from './contextCompaction';

export interface RequestToken {
  sessionId: string;
  requestId: number;
  pending: object;
  abortController?: InstanceType<typeof AbortController>;
}

export interface RequestGuardTarget {
  id: string;
  pending: {
    requestId?: number;
    abortController?: InstanceType<typeof AbortController>;
    historyCommitted?: boolean;
  };
}

/** Final UI updates still belong to an aborted request until its pending slot changes. */
export function matchesRequestSession(session: RequestGuardTarget, token: RequestToken): boolean {
  return (
    session.id === token.sessionId &&
    session.pending === token.pending &&
    session.pending.requestId === token.requestId &&
    (!session.pending.abortController || session.pending.abortController === token.abortController)
  );
}

export function isCurrentRequest(session: RequestGuardTarget, token: RequestToken): boolean {
  if (!matchesRequestSession(session, token)) return false;
  if (token.abortController?.signal.aborted) return false;
  return true;
}

/**
 * Strip internal tool-answer UI markers from assistant messages before
 * committing them to model context history.
 */
export function stripToolAnswerMarkersFromMessage(message: ModelMessage): ModelMessage {
  if (message.role !== 'assistant') return message;
  const content =
    typeof message.content === 'string'
      ? stripToolAnswerMarker(message.content)
      : Array.isArray(message.content)
        ? message.content.map((part: any) =>
            part?.type === 'text' && typeof part.text === 'string' ? { ...part, text: stripToolAnswerMarker(part.text) } : part
          )
        : message.content;
  return { ...message, content } as ModelMessage;
}

const MAX_COMMITTED_REQUEST_IDS = 128;

export interface TurnHistoryCommitTarget {
  id: string;
  conversationHistory: ModelMessage[];
  committedRequestIds?: Set<number>;
  pending: {
    requestId?: number;
    userMessage?: UserModelMessage;
    agentResumeMessages?: ModelMessage[];
    historyCommitted?: boolean;
    abortController?: InstanceType<typeof AbortController>;
  };
}

export interface CommitTurnHistoryParams {
  /** Guard token for the request. When supplied, stale or mismatched requests are ignored. */
  token?: RequestToken;
  /** Current turn's user message (falls back to session.pending.userMessage). */
  userMessage?: UserModelMessage;
  /** Messages produced before an overflow retry in the same turn. */
  resumeMessages?: readonly ModelMessage[];
  /** Multi-step response messages from `await result.responseMessages`. */
  responseMessages?: readonly ModelMessage[];
  /** Simple assistant text reply for non-agent / subscription backends. */
  assistantText?: string;
}

// A tool call and its result share an ID, as do approval requests and responses.
// Only identical *kinds* of part within this user turn can overlap on resume.
function partKey(part: { type: string; toolCallId?: string; approvalId?: string }): string | undefined {
  if (!part) return;
  const id =
    part.type === 'tool-call' || part.type === 'tool-result'
      ? part.toolCallId
      : part.type === 'tool-approval-request' || part.type === 'tool-approval-response'
        ? part.approvalId
        : undefined;
  return typeof id === 'string' && id ? `${part.type}:${id}` : undefined;
}

function filterOverlappingParts(message: ModelMessage, seen: Set<string>): ModelMessage | undefined {
  if (!Array.isArray(message.content)) return message;
  const content = message.content.filter((part) => {
    const key = partKey(part);
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  if (!content.length) return undefined;
  if (content.length === message.content.length) return message;
  // A duplicated tool shell can leave a reasoning-only assistant message.
  if (!content.some((part) => part && (part.type === 'text' ? part.text?.trim() : part.type !== 'reasoning' && part.type !== 'reasoning-file')))
    return undefined;
  return { ...message, content } as ModelMessage;
}

/**
 * Commit a completed turn's messages to `session.conversationHistory` at most
 * once per request identity. Uses request IDs, object references, and
 * toolCallId/approvalId identities rather than text equality so identical
 * legitimate replies are never dropped while retries, resumes, and approval
 * continuations never duplicate messages.
 */
export function commitTurnHistory(session: TurnHistoryCommitTarget, params: CommitTurnHistoryParams): boolean {
  if (params.token && !isCurrentRequest(session, params.token)) return false;
  if (session.pending.historyCommitted) return false;

  const requestId = params.token?.requestId ?? session.pending.requestId;
  if (requestId !== undefined) {
    session.committedRequestIds ??= new Set();
    if (session.committedRequestIds.has(requestId)) return false;
    session.committedRequestIds.add(requestId);
    if (session.committedRequestIds.size > MAX_COMMITTED_REQUEST_IDS) {
      const oldest = session.committedRequestIds.values().next().value;
      if (oldest !== undefined) session.committedRequestIds.delete(oldest);
    }
  }

  const userMessage = params.userMessage ?? session.pending.userMessage;
  const resumeMessages = params.resumeMessages ?? session.pending.agentResumeMessages;
  const userIndex = userMessage ? session.conversationHistory.lastIndexOf(userMessage) : -1;
  const currentTurn = userIndex < 0 ? [] : session.conversationHistory.slice(userIndex);
  const seenMessages = new Set(currentTurn);
  const seenParts = new Set<string>();
  for (const message of currentTurn) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      const key = partKey(part);
      if (key) seenParts.add(key);
    }
  }

  const appended: ModelMessage[] = [];
  if (userMessage && userIndex < 0) appended.push(userMessage);
  for (const raw of [...(resumeMessages ?? []), ...(params.responseMessages ?? [])]) {
    if (!raw || (raw.role !== 'assistant' && raw.role !== 'tool') || seenMessages.has(raw)) continue;
    seenMessages.add(raw);
    const deduped = filterOverlappingParts(stripToolAnswerMarkersFromMessage(raw), seenParts);
    if (deduped) appended.push(deduped);
  }
  if (params.responseMessages === undefined && params.assistantText) {
    const text = stripToolAnswerMarker(params.assistantText);
    if (text) appended.push({ role: 'assistant', content: text });
  }

  session.conversationHistory.push(...appended);
  session.pending.historyCommitted = true;
  return true;
}

/**
 * Extract only safe text-level model context for disk persistence and WebDAV
 * sync. Never writes raw tool outputs, model reasoning, inline media bytes,
 * provider metadata/credentials, or Session objects into chat history files.
 * Preserves `<context-checkpoint>` summary messages cleanly.
 */
export function sanitizePersistedContextMessages(messages: readonly ModelMessage[]): ModelMessage[] {
  const sanitized: ModelMessage[] = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue;
    if (isCheckpointMessage(message)) {
      const summary = extractCheckpointSummary(message);
      if (summary) sanitized.push(createCheckpointMessage(summary));
      continue;
    }
    if (message.role === 'tool' || message.role === 'system') continue;
    if (message.role !== 'user' && message.role !== 'assistant') continue;

    if (typeof message.content === 'string') {
      const text = message.role === 'assistant' ? stripToolAnswerMarker(message.content) : message.content;
      if (text.trim()) sanitized.push({ role: message.role, content: text } as ModelMessage);
      continue;
    }

    if (Array.isArray(message.content)) {
      const textParts: string[] = [];
      for (const part of message.content as any[]) {
        if (!part || typeof part !== 'object') continue;
        if (part.type === 'text' && typeof part.text === 'string') {
          const text = message.role === 'assistant' ? stripToolAnswerMarker(part.text) : part.text;
          if (text.trim()) textParts.push(text);
        }
      }
      if (textParts.length > 0) {
        sanitized.push({ role: message.role, content: textParts.join('\n') } as ModelMessage);
      }
    }
  }
  return sanitized;
}
