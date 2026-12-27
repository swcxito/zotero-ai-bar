import type { AccountDetails, ModelRow } from '../../ui/modelDialog/contract';
import type { SubscriptionDialogAdapter } from '../../runtime/subscriptionDialogController';
import { saveV2Config, type AddedModel } from '../../utils/providers';
import { getPref, setPref } from '../../utils/prefs';
import { getString } from '../../utils/locale';
import { installSubscriptionCli } from '../../utils/installSubscriptionCli';
import { maskAccountEmail } from '../../utils/maskAccountEmail';
import { CLAUDE_CODE_PROVIDER_ID, CLAUDE_FALLBACK_MODELS, formatClaudeCodeVersion, redactClaudeError, type ClaudeCodeModel } from './protocol';
import { checkClaudeCode, listClaudeCodeModels, stopClaudeCode } from './runtime';

let lastClaudeInfo: { version?: string; plan?: string; email?: string } = {};

/** Effort levels the CLI reported for a Claude Code model (the active one by default); [] when it has none. */
export function claudeCodeEfforts(modelId?: string): string[] {
  const v2 = addon.data.userProviderConfigV2;
  const id = modelId || (v2?.active?.providerId === CLAUDE_CODE_PROVIDER_ID ? v2.active.modelId : undefined);
  if (!id) return [];
  return v2?.addedModels.find((m) => m.providerId === CLAUDE_CODE_PROVIDER_ID && m.id === id)?.reasoningEfforts ?? [];
}

/** Like Codex: publish exactly the models the official CLI offers this account. */
export async function publishClaudeCodeModels(list: ClaudeCodeModel[] = CLAUDE_FALLBACK_MODELS): Promise<void> {
  const v2 = addon.data.userProviderConfigV2;
  if (!v2) throw new Error('Model settings have not loaded.');
  v2.addedProviders[CLAUDE_CODE_PROVIDER_ID] = {
    id: CLAUDE_CODE_PROVIDER_ID,
    name: 'Claude Code (local)',
    env: [],
    doc: 'https://code.claude.com/docs/en/overview',
  };
  const models: AddedModel[] = list.map(({ id, name, efforts }) => {
    const existing = v2.addedModels.find((m) => m.providerId === CLAUDE_CODE_PROVIDER_ID && m.id === id);
    return {
      id,
      providerId: CLAUDE_CODE_PROVIDER_ID,
      name,
      enabled: existing?.enabled ?? true,
      family: `claude-${name
        .replace(/^Claude (Code · )?/, '')
        .split(' ')[0]
        .toLowerCase()}` as AddedModel['family'],
      reasoning: efforts.length > 0,
      reasoningEfforts: efforts,
      temperature: false,
      structured_output: false,
      modalities: { input: ['text', 'image'], output: ['text'] },
      open_weights: false,
      cost: { input: 0, output: 0 },
      limit: { context: existing?.limit?.context || 0, output: existing?.limit?.output || 0 },
    };
  });
  v2.addedModels = [...v2.addedModels.filter((m) => m.providerId !== CLAUDE_CODE_PROVIDER_ID), ...models];
  await saveV2Config(v2);
}

/** Older CLIs without a model list keep working with the plain aliases. */
async function discoverModels(command: string, signal: AbortSignal): Promise<ClaudeCodeModel[]> {
  return listClaudeCodeModels(command, signal).catch(() => {
    signal.throwIfAborted();
    return CLAUDE_FALLBACK_MODELS;
  });
}

let refreshing: Promise<void> | undefined;

/**
 * Aliases resolve per CLI version (after an upgrade "opus" is the next Opus), so
 * the saved names are only valid for the CLI version that listed them. Re-read
 * the list when that version changes; a failed read keeps the current list and
 * is retried next time.
 */
export function refreshClaudeCodeModels(
  command: string,
  version: string,
  force = false,
  signal?: AbortSignal,
  preloaded?: Promise<ClaudeCodeModel[]>
): Promise<void> {
  if (!addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID]) return Promise.resolve();
  if (!force && getPref('claudeCode.modelsVersion') === version) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  if (refreshing) return refreshing;
  const task = (async () => {
    const models = await (preloaded ?? listClaudeCodeModels(command, signal));
    if (signal?.aborted || !addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID]) return;
    await publishClaudeCodeModels(models);
    if (signal?.aborted) return;
    setPref('claudeCode.modelsVersion', version);
  })().finally(() => {
    if (refreshing === task) refreshing = undefined;
  });
  refreshing = task;
  signal?.addEventListener(
    'abort',
    () => {
      if (refreshing === task) refreshing = undefined;
    },
    { once: true }
  );
  return task;
}

export async function disconnectClaudeCode(): Promise<void> {
  await stopClaudeCode();
  lastClaudeInfo = {};
  const v2 = addon.data.userProviderConfigV2;
  if (!v2) return;
  delete v2.addedProviders[CLAUDE_CODE_PROVIDER_ID];
  delete v2.env[CLAUDE_CODE_PROVIDER_ID];
  v2.addedModels = v2.addedModels.filter((m) => m.providerId !== CLAUDE_CODE_PROVIDER_ID);
  if (v2.active?.providerId === CLAUDE_CODE_PROVIDER_ID) {
    v2.active = undefined;
    setPref('llm.modelId', '');
  }
  await saveV2Config(v2);
}

export function claudeCodeHeadDetails(connected: boolean): AccountDetails {
  if (!connected) return { message: getString('subscription-claude-not-logged-in') };
  const version = lastClaudeInfo.version || getPref('claudeCode.modelsVersion')?.trim();
  const { plan, email } = lastClaudeInfo;
  return {
    email: email ? maskAccountEmail(email) : undefined,
    plan,
    runtime: formatClaudeCodeVersion(version),
  };
}

export function createClaudeCodeDialogAdapter(iconUrl: string, buildModels: () => ModelRow[]): SubscriptionDialogAdapter {
  const isPersisted = () => !!addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID];
  return {
    key: 'claude-code',
    providerId: CLAUDE_CODE_PROVIDER_ID,
    name: 'Claude Code',
    iconUrl,
    initialPath: getPref('claudeCode.runtimePath') || '',
    description: getString('subscription-claude-description'),
    help: 'claude-code-integration',
    allowCustom: getPref('claudeCode.allowCustomSettings') === true,
    isPersisted,
    isConnected: isPersisted,
    isVisible: (_initialChecking, setupVisible) => isPersisted() || setupVisible,
    headDetails: (connected) => claudeCodeHeadDetails(connected),
    models: (connected) => (connected ? buildModels() : []),
    formatError: (error) => redactClaudeError(String((error as Error).message || error)),
    async refreshOnOpen(signal) {
      const modelAbort = new AbortController();
      const onAbort = () => modelAbort.abort(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      let preloaded: Promise<ClaudeCodeModel[]> | undefined;
      try {
        const info = await checkClaudeCode(undefined, signal, undefined, (command) => {
          if (refreshing) return;
          preloaded = listClaudeCodeModels(command, modelAbort.signal);
          preloaded.catch(() => undefined);
        });
        signal.throwIfAborted();
        lastClaudeInfo = { version: info.version, plan: info.plan, email: info.email };
        await refreshClaudeCodeModels(info.path, info.version, true, modelAbort.signal, preloaded);
      } catch (error) {
        modelAbort.abort(error);
        throw error;
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    },
    async checkLogin(path, signal) {
      setPref('claudeCode.runtimePath', path);
      const modelAbort = new AbortController();
      const onAbort = () => modelAbort.abort(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      let preloaded: Promise<ClaudeCodeModel[]> | undefined;
      try {
        const info = await checkClaudeCode(undefined, signal, undefined, (command) => {
          preloaded = discoverModels(command, modelAbort.signal);
          preloaded.catch(() => undefined);
        });
        const models = await (preloaded ?? discoverModels(info.path, modelAbort.signal));
        signal.throwIfAborted();
        lastClaudeInfo = { version: info.version, plan: info.plan, email: info.email };
        await publishClaudeCodeModels(models);
        setPref('claudeCode.modelsVersion', info.version);
        return { status: `${formatClaudeCodeVersion(info.version)} · ${info.plan}`, panelOpen: false };
      } catch (error) {
        modelAbort.abort(error);
        throw error;
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    },
    async install(signal) {
      await installSubscriptionCli('claude-code', PathUtils.join(PathUtils.profileDir, 'zaibar', 'claude-code', 'workspace'), signal);
      return getString('subscription-cli-installed');
    },
    onAllowCustom(checked) {
      setPref('claudeCode.allowCustomSettings', checked);
      setPref('claudeCode.modelsVersion', '');
      void stopClaudeCode().catch(() => undefined);
      return isPersisted();
    },
    disconnect: disconnectClaudeCode,
  };
}
