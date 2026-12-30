// SPDX-License-Identifier: AGPL-3.0-only
import { Session } from '../../../src/modules/chatManager';
import { clearStructuredOutputUnsupportedCache } from '../../../src/modules/llm/translation';

export function v4Usage(
  inputTotal: number | undefined,
  outputTotal: number | undefined,
  details?: { cacheRead?: number; cacheWrite?: number; reasoning?: number }
) {
  return {
    inputTokens: {
      total: inputTotal,
      noCache: inputTotal !== undefined && details?.cacheRead !== undefined ? Math.max(0, inputTotal - details.cacheRead) : undefined,
      cacheRead: details?.cacheRead,
      cacheWrite: details?.cacheWrite,
    },
    outputTokens: {
      total: outputTotal,
      text: outputTotal !== undefined && details?.reasoning !== undefined ? Math.max(0, outputTotal - details.reasoning) : undefined,
      reasoning: details?.reasoning,
    },
  };
}

export function createHeadlessSession(id: string, kind: 'article' | 'global-agent' | 'translation' = 'article'): Session {
  const session = new Session(id, { kind, lockedChatMode: kind === 'global-agent' ? 'agent' : undefined });
  session.chatMode = kind === 'translation' ? 'normal' : 'agent';
  session.itemId = kind === 'article' ? 42 : undefined;
  return session;
}

export function installSdkTestEnvironment() {
  const scope = globalThis as any;
  const { Zotero, addon, ztoolkit } = scope;
  clearStructuredOutputUnsupportedCache();
  scope.Zotero = {
    debug() {},
    Prefs: {
      get() {
        return undefined;
      },
    },
    Utilities: {
      randomString: () => 'fixture123',
    },
  };
  scope.ztoolkit = {
    log() {},
  };
  scope.addon = {
    data: {
      config: { addonRef: 'zaibar', prefsPrefix: 'extensions.zotero.zaibar' },
      userProviderConfigV2: { active: { providerId: 'openai', modelId: 'gpt-5' }, env: {}, recentUsed: [], addedModels: [], addedProviders: {} },
      commonProviders: {},
    },
    chatManager: {
      persistActiveContext() {},
      recordCompletedTurn() {},
      notifyHistoryStateChanged() {},
    },
  };

  return () => {
    Object.assign(scope, { Zotero, addon, ztoolkit });
  };
}
