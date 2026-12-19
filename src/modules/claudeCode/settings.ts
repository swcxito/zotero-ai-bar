import type { AccountDetails, SubscriptionState } from '../../ui/modelDialog/contract';
import { saveV2Config, type AddedModel } from '../../utils/providers';
import { getPref, setPref } from '../../utils/prefs';
import { getString } from '../../utils/locale';
import { installSubscriptionCli } from '../../utils/installSubscriptionCli';
import { createSubscriptionRuntimeSettings } from '../../components/subscriptionRuntimeSettings';
import { maskAccountEmail } from '../../components/codexCardHeader';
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
export function refreshClaudeCodeModels(command: string, version: string, force = false): Promise<void> {
  if (!addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID]) return Promise.resolve();
  if (!force && getPref('claudeCode.modelsVersion') === version) return Promise.resolve();
  refreshing ??= (async () => {
    try {
      const models = await listClaudeCodeModels(command);
      if (!addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID]) return;
      await publishClaudeCodeModels(models);
      setPref('claudeCode.modelsVersion', version);
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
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

function tierBadgeColors(plan: string): string[] {
  const lower = plan.toLowerCase();
  if (lower.includes('max') || lower.includes('ultra') || lower.includes('enterprise'))
    return ['border-rose-500', 'text-rose-700', 'dark:text-rose-300'];
  if (lower.includes('pro')) return ['border-purple-500', 'text-purple-700', 'dark:text-purple-300'];
  if (lower.includes('business') || lower.includes('team')) return ['border-emerald-500', 'text-emerald-700', 'dark:text-emerald-300'];
  return ['border-zinc-400', 'text-zinc-600', 'dark:text-zinc-300'];
}

export function claudeCodeHeadDetails(connected: boolean): AccountDetails {
  if (!connected) return { message: getString('subscription-claude-not-logged-in') };
  const version = lastClaudeInfo.version || getPref('claudeCode.modelsVersion')?.trim();
  const { plan, email } = lastClaudeInfo;
  return {
    email: email ? maskAccountEmail(email) : undefined,
    plan,
    colors: plan ? tierBadgeColors(plan) : undefined,
    runtime: formatClaudeCodeVersion(version),
  };
}

export function createClaudeCodeSettings(win: Window, hide: () => void, update: (patch: Partial<SubscriptionState>) => void) {
  const connected = () => !!addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID];
  let operation: AbortController | undefined;

  const settings = createSubscriptionRuntimeSettings(win, {
    path: getPref('claudeCode.runtimePath') || '',
    description: getString('subscription-claude-description'),
    help: 'claude-code-integration',
    allowCustom: getPref('claudeCode.allowCustomSettings') === true,
    onAllowCustom(checked, path) {
      setPref('claudeCode.allowCustomSettings', checked);
      setPref('claudeCode.modelsVersion', '');
      void stopClaudeCode().catch(() => undefined);
      if (connected()) void checkAndPublish(path);
    },
    checkLogin: (path) => void checkAndPublish(path),
    install: () =>
      void run(async (signal) => {
        await installSubscriptionCli('claude-code', PathUtils.join(PathUtils.profileDir, 'zaibar', 'claude-code', 'workspace'), signal);
        update({ status: getString('subscription-cli-installed') });
      }),
    disconnectOrCancel: () => {
      if (connected()) {
        void run(async () => {
          await disconnectClaudeCode();
          update({ panelOpen: false });
          update({ status: '' });
          syncState(false);
          hide();
        });
        return;
      }
      operation?.abort();
      update({ panelOpen: false });
      update({ status: '' });
      hide();
    },
  });

  function syncState(busy: boolean) {
    if (win.closed) return;
    const isConnected = connected();
    update({ connected: isConnected, busy, details: claudeCodeHeadDetails(isConnected) });
  }

  async function checkAndPublish(path: string) {
    await run(async (signal) => {
      setPref('claudeCode.runtimePath', path);
      const info = await checkClaudeCode(undefined, signal);
      const models = await discoverModels(info.path, signal);
      signal.throwIfAborted();
      if (win.closed) return;
      lastClaudeInfo = { version: info.version, plan: info.plan, email: info.email };
      await publishClaudeCodeModels(models);
      setPref('claudeCode.modelsVersion', info.version);
      update({ status: `${formatClaudeCodeVersion(info.version)} · ${info.plan}` });
      update({ panelOpen: false });
    });
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (operation) return;
    operation = new AbortController();
    const { signal } = operation;
    update({ status: '' });
    syncState(true);
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted && !win.closed) {
        update({ status: redactClaudeError(String((error as Error).message || error)) });
        update({ panelOpen: true });
      }
    } finally {
      operation = undefined;
      syncState(false);
    }
  }

  syncState(false);
  if (connected()) {
    void checkClaudeCode()
      .then((info) => {
        lastClaudeInfo = { version: info.version, plan: info.plan, email: info.email };
        return refreshClaudeCodeModels(info.path, info.version, true);
      })
      .then(() => syncState(!!operation))
      .catch(() => undefined);
  }
  return settings;
}
