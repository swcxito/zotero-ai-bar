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

/**
 * Verify that an asynchronous callback still belongs to the active,
 * non-aborted request on the intended session.
 */
export function isCurrentRequest(session: RequestGuardTarget, token: RequestToken): boolean {
  if (session.id !== token.sessionId) return false;
  if (session.pending !== token.pending) return false;
  if (session.pending.requestId !== token.requestId) return false;
  if (token.abortController?.signal.aborted) return false;
  if (session.pending.abortController && session.pending.abortController !== token.abortController) return false;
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

function collectPartIdentities(message: ModelMessage): {
  toolCallIds: string[];
  toolResultIds: string[];
  approvalRequestIds: string[];
  approvalResponseIds: string[];
} {
  const toolCallIds: string[] = [];
  const toolResultIds: string[] = [];
  const approvalRequestIds: string[] = [];
  const approvalResponseIds: string[] = [];
  const content = (message as any)?.content;
  if (!Array.isArray(content)) return { toolCallIds, toolResultIds, approvalRequestIds, approvalResponseIds };
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'tool-call' && typeof part.toolCallId === 'string' && part.toolCallId) {
      toolCallIds.push(part.toolCallId);
    } else if (part.type === 'tool-result' && typeof part.toolCallId === 'string' && part.toolCallId) {
      toolResultIds.push(part.toolCallId);
    } else if (part.type === 'tool-approval-request' && typeof part.approvalId === 'string' && part.approvalId) {
      approvalRequestIds.push(part.approvalId);
    } else if (part.type === 'tool-approval-response' && typeof part.approvalId === 'string' && part.approvalId) {
      approvalResponseIds.push(part.approvalId);
    }
  }
  return { toolCallIds, toolResultIds, approvalRequestIds, approvalResponseIds };
}

function filterOverlappingParts(
  message: ModelMessage,
  seen: {
    refs: Set<object>;
    toolCallIds: Set<string>;
    toolResultIds: Set<string>;
    approvalRequestIds: Set<string>;
    approvalResponseIds: Set<string>;
  }
): ModelMessage | undefined {
  if (seen.refs.has(message)) return undefined;
  const content = (message as any)?.content;
  if (!Array.isArray(content)) {
    seen.refs.add(message);
    return message;
  }

  let hadIdentityPart = false;
  let removedAny = false;
  const keptParts: any[] = [];

  for (const part of content) {
    if (!part || typeof part !== 'object') {
      keptParts.push(part);
      continue;
    }
    if (part.type === 'tool-call' && typeof part.toolCallId === 'string' && part.toolCallId) {
      hadIdentityPart = true;
      if (seen.toolCallIds.has(part.toolCallId)) {
        removedAny = true;
        continue;
      }
      seen.toolCallIds.add(part.toolCallId);
      keptParts.push(part);
      continue;
    }
    if (part.type === 'tool-result' && typeof part.toolCallId === 'string' && part.toolCallId) {
      hadIdentityPart = true;
      if (seen.toolResultIds.has(part.toolCallId)) {
        removedAny = true;
        continue;
      }
      seen.toolResultIds.add(part.toolCallId);
      keptParts.push(part);
      continue;
    }
    if (part.type === 'tool-approval-request' && typeof part.approvalId === 'string' && part.approvalId) {
      hadIdentityPart = true;
      if (seen.approvalRequestIds.has(part.approvalId)) {
        removedAny = true;
        continue;
      }
      seen.approvalRequestIds.add(part.approvalId);
      keptParts.push(part);
      continue;
    }
    if (part.type === 'tool-approval-response' && typeof part.approvalId === 'string' && part.approvalId) {
      hadIdentityPart = true;
      if (seen.approvalResponseIds.has(part.approvalId)) {
        removedAny = true;
        continue;
      }
      seen.approvalResponseIds.add(part.approvalId);
      keptParts.push(part);
      continue;
    }
    keptParts.push(part);
  }

  seen.refs.add(message);
  if (keptParts.length === 0) return undefined;
  // If an assistant message was ONLY a duplicate tool-call/approval shell whose
  // identity parts were already committed, skip re-adding any empty/duplicate shell.
  if (hadIdentityPart && removedAny) {
    const hasRemainingSubstantivePart = keptParts.some((part) => {
      if (!part || typeof part !== 'object') return false;
      if (part.type === 'text') return typeof part.text === 'string' && part.text.trim().length > 0;
      return part.type !== 'reasoning' && part.type !== 'reasoning-file';
    });
    if (!hasRemainingSubstantivePart) return undefined;
    return { ...message, content: keptParts } as ModelMessage;
  }
  return message;
}

function seedSeenIdentitiesFromCurrentTurn(history: readonly ModelMessage[], userMessage: UserModelMessage | undefined) {
  const seen = {
    refs: new Set<object>(),
    toolCallIds: new Set<string>(),
    toolResultIds: new Set<string>(),
    approvalRequestIds: new Set<string>(),
    approvalResponseIds: new Set<string>(),
  };
  const userIdx = userMessage ? history.lastIndexOf(userMessage) : -1;
  const start = userIdx >= 0 ? userIdx : history.length;
  for (let i = start; i < history.length; i++) {
    const msg = history[i];
    seen.refs.add(msg);
    const ids = collectPartIdentities(msg);
    for (const id of ids.toolCallIds) seen.toolCallIds.add(id);
    for (const id of ids.toolResultIds) seen.toolResultIds.add(id);
    for (const id of ids.approvalRequestIds) seen.approvalRequestIds.add(id);
    for (const id of ids.approvalResponseIds) seen.approvalResponseIds.add(id);
  }
  return { seen, userAlreadyInHistory: userIdx >= 0 };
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
  const { seen, userAlreadyInHistory } = seedSeenIdentitiesFromCurrentTurn(session.conversationHistory, userMessage);

  const appended: ModelMessage[] = [];
  if (userMessage && !userAlreadyInHistory) {
    seen.refs.add(userMessage);
    appended.push(userMessage);
  }

  if (params.responseMessages !== undefined) {
    const combined = [...(resumeMessages ?? []), ...params.responseMessages];
    for (const raw of combined) {
      if (!raw || (raw.role !== 'assistant' && raw.role !== 'tool')) continue;
      const cleaned = stripToolAnswerMarkersFromMessage(raw);
      const deduped = filterOverlappingParts(cleaned, seen);
      if (deduped) appended.push(deduped);
    }
  } else {
    if (resumeMessages?.length) {
      for (const raw of resumeMessages) {
        if (!raw || (raw.role !== 'assistant' && raw.role !== 'tool')) continue;
        const cleaned = stripToolAnswerMarkersFromMessage(raw);
        const deduped = filterOverlappingParts(cleaned, seen);
        if (deduped) appended.push(deduped);
      }
    }
    const text = params.assistantText ? stripToolAnswerMarker(params.assistantText) : '';
    if (text) {
      appended.push({ role: 'assistant', content: text });
    }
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
