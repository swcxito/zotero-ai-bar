// SPDX-License-Identifier: AGPL-3.0-only
import type { LanguageModelUsage } from 'ai';
import type { Session, TokenUsage } from '../chatManager';
import { ensureWebStreamsGlobals } from '../../utils/webStreamsGlobals';
import type { TurnDisplayHandle } from '../../ui/hosts/chat/chatUI';
import type { ChatMessageSnapshot } from '../../types/chatUIMessage';
import { createUnifiedStreamRunner } from '../uiMessageStream';
import { createTurnFinisher } from '../turnLifecycle';
import { isCurrentRequest, type RequestToken } from '../turnHistory';

export function debugLog(message: string): void {
  if (typeof Zotero !== 'undefined') Zotero.debug?.(message);
}

export function logInfo(...args: unknown[]): void {
  if (typeof ztoolkit !== 'undefined') ztoolkit.log(...args);
}

let initialized = false;

export async function preloadLLMRuntime() {
  if (initialized) return;
  ensureWebStreamsGlobals();
  initialized = true;
}

export interface StepUsageSource {
  usage?: PromiseLike<LanguageModelUsage>;
  finalStep?: PromiseLike<{ usage: LanguageModelUsage; text?: string } | undefined>;
}

/** A missing usage report must never discard an otherwise complete reply. */
export async function readStepUsage(result: StepUsageSource) {
  const [total, final] = await Promise.allSettled([result.usage, result.finalStep]);
  const totalUsage = total.status === 'fulfilled' ? total.value : undefined;
  const cacheRead = totalUsage?.inputTokenDetails?.cacheReadTokens;
  if (typeof cacheRead === 'number') debugLog(`[zaibar-cache] cacheReadTokens=${cacheRead}`);
  const step = final.status === 'fulfilled' ? final.value : undefined;
  return { totalUsage, finalStepUsage: step?.usage, finalStepText: step?.text };
}

export function requireCurrent(session: Session, token: RequestToken) {
  if (!isCurrentRequest(session, token)) throw new DOMException('Cancelled', 'AbortError');
}

export interface ApiCallbacks {
  display?: TurnDisplayHandle;
  onSnapshot?: (snapshot: ChatMessageSnapshot) => void;
  onEnd?: (session: Session, usage?: TokenUsage, aborted?: boolean, token?: RequestToken) => void;
  onError?: (data: { session: Session; error: string; token?: RequestToken }) => void;
}

export function apiTurn(session: Session, token: RequestToken, callbacks: ApiCallbacks) {
  if (callbacks.display) return callbacks.display;
  requireCurrent(session, token);
  const runner = (session.pending.streamRunner ??= createUnifiedStreamRunner({
    sessionId: session.id,
    requestId: token.requestId,
    messageId: 'headless-' + token.requestId,
    backend: 'api',
    coalesceMs: 0,
    onSnapshot: callbacks.onSnapshot,
  }));
  const finish = createTurnFinisher(session, token, runner, (snapshot, usage) => {
    if (snapshot.error !== undefined) callbacks.onError?.({ session, error: snapshot.error, token });
    else callbacks.onEnd?.(session, usage, snapshot.aborted, token);
  });
  return { runner, finish };
}
