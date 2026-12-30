// SPDX-License-Identifier: AGPL-3.0-only
import type { ChatMessageSnapshot } from '../types/chatUIMessage';
import { normalizeUsage } from '../utils/tokenUsage';
import { buildErrorMessage } from './llm/errors';
import type { Session, TokenUsage } from './chatManager';
import type { UnifiedStreamRunner } from './uiMessageStream';
import { commitTurnHistory, isCurrentRequest, matchesRequestSession, type CommitTurnHistoryParams, type RequestToken } from './turnHistory';

export interface FinishTurnOptions {
  usage?: TokenUsage;
  aborted?: boolean;
  error?: string;
  agentHistory?: Pick<CommitTurnHistoryParams, 'resumeMessages' | 'responseMessages'>;
  /** Publish backend state once, after the SDK drains and before recording history. */
  beforeCommit?: (snapshot: ChatMessageSnapshot) => void;
}

/** One completion promise per request, including any final history and UI work. */
export function createTurnFinisher(
  session: Session,
  token: RequestToken,
  runner: UnifiedStreamRunner,
  settled: (snapshot: ChatMessageSnapshot, usage?: TokenUsage) => void
) {
  let completion: Promise<ChatMessageSnapshot> | undefined;

  async function finish({ usage, aborted, error, beforeCommit, agentHistory }: FinishTurnOptions): Promise<ChatMessageSnapshot> {
    const { chunks } = runner;
    if (!chunks.closed) {
      const metadata = usage ? { usage: normalizeUsage(usage) } : undefined;
      if (error !== undefined) chunks.fail(error, metadata);
      else if (aborted || !isCurrentRequest(session, token)) chunks.abort(metadata);
      else chunks.finish(metadata);
    }
    const snapshot = await runner.done;
    const cancelled = !!aborted || snapshot.aborted || !isCurrentRequest(session, token);
    const failure = error ?? snapshot.error;
    let final = cancelled === snapshot.aborted && failure === snapshot.error ? snapshot : { ...snapshot, aborted: cancelled, error: failure };
    if (!matchesRequestSession(session, token)) return final;
    const hasResponse = !agentHistory || agentHistory.responseMessages?.length || final.answerMarkdown;
    if (!cancelled && failure === undefined && hasResponse) {
      try {
        beforeCommit?.(final);
        if (!matchesRequestSession(session, token)) return { ...final, aborted: true };
        if (!isCurrentRequest(session, token)) final = { ...final, aborted: true };
        else if (agentHistory || !session.pending.isAgentMode) {
          commitTurnHistory(session, {
            token,
            ...agentHistory,
            assistantText: agentHistory ? final.answerMarkdown : (final.historyMarkdown ?? final.answerMarkdown),
          });
        }
      } catch (cause) {
        // Release the current display even if a backend cannot publish its checkpoint.
        if (matchesRequestSession(session, token)) settled({ ...final, error: buildErrorMessage(cause) }, usage);
        throw cause;
      }
    }
    settled(final, usage);
    return final;
  }
  return (options: FinishTurnOptions = {}) => (completion ??= finish(options));
}
