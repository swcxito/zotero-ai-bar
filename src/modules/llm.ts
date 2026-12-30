/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * llm.ts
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

import type { ModelMessage } from 'ai';
import { checkModelSupportsImage } from '../utils/providers';
import type { TranslationRequestMeta } from '../utils/translation';
import { beginTurnDisplay, type TurnDisplayHandle } from '../ui/hosts/chat/chatUI';
import type { Session } from './chatManager';
import { buildTools, createAgentToolsContext } from './agentTools';
import { matchesRequestSession } from './turnHistory';
import { buildErrorMessage, classifyLLMError } from './llm/errors';
import { executeApiTurn } from './llm/execution';
import { preloadLLMRuntime, requireCurrent, logInfo } from './llm/runtime';
import { resolveModelSelection, createModel, buildNativeWebSearchTools, buildRequestSettings } from './llm/provider';
import { executeTranslationTurn } from './llm/translation';

export * from './llm/errors';
export * from './llm/provider';
export * from './llm/translation';
export { compactRequestMessages } from './llm/compaction';
export { preloadLLMRuntime } from './llm/runtime';
export { executeAgentTurn, type AgentRunDependencies, type AgentRunOutcome } from './llm/execution';

type Prompt = ModelMessage[] | Promise<ModelMessage[]>;

export function streamLLMV2(messages: Prompt, session: Session) {
  return streamApi(messages, session);
}

export function streamTranslationV2(messages: Prompt, session: Session, request: TranslationRequestMeta) {
  return streamApi(messages, session, request);
}

async function streamApi(prompt: Prompt, session: Session, translation?: TranslationRequestMeta) {
  const token = session.ensureRequestToken();
  let display: TurnDisplayHandle | undefined;
  try {
    await preloadLLMRuntime();
    requireCurrent(session, token);
    display = beginTurnDisplay(session, 'api', token);
    const messages = await prompt;
    requireCurrent(session, token);
    const selection = resolveModelSelection(translation?.modelKey);
    const model = await createModel(selection);
    requireCurrent(session, token);
    const turn = { model, messages, session, token, display };
    if (translation) {
      await executeTranslationTurn({ ...turn, modelSelection: selection, request: translation });
      return;
    }
    const agent = session.effectiveChatMode === 'agent';
    const nativeTools = await buildNativeWebSearchTools(selection, agent);
    requireCurrent(session, token);
    const tools = agent ? { ...buildTools(session.kind), ...nativeTools } : nativeTools;
    const toolsContext = agent
      ? createAgentToolsContext(session, { imageSupport: checkModelSupportsImage(selection), turnSignal: token.abortController?.signal })
      : undefined;
    const settings = buildRequestSettings(selection, session.pending.thinkingEffortOverride ?? session.thinkingEffort, session);
    await executeApiTurn({ ...turn, selection, tools, ...settings }, toolsContext);
  } catch (error) {
    const aborted =
      !matchesRequestSession(session, token) ||
      (error as Error)?.name === 'FullTextRequestCancelledError' ||
      classifyLLMError(error, token.abortController?.signal).kind === 'aborted';
    if (aborted && !display) return;
    const target = display ?? beginTurnDisplay(session, 'api', token);
    try {
      await target.finish(aborted ? { aborted: true } : { error: buildErrorMessage(error) });
    } catch (cause) {
      logInfo('display.finish failed:', cause);
    }
  }
}
