import type { AccountDetails, SubscriptionState } from '../../ui/modelDialog/contract';
import { saveV2Config, type AddedModel } from '../../utils/providers';
import { getPref, setPref } from '../../utils/prefs';
import { getString } from '../../utils/locale';
import { createSubscriptionRuntimeSettings } from '../../components/subscriptionRuntimeSettings';
import { maskAccountEmail } from '../../components/codexCardHeader';
import { AGY_PROVIDER_ID, agyModelFamily, redactAgyError, type AgyModel } from './protocol';
import { checkAgy, stopAgy } from './runtime';

const AGY_HELP_URL = 'https://antigravity.google/docs/cli/reference';

let lastAgyInfo: { version?: string; plan?: string; email?: string } = {};

/** Effort levels reported for an Antigravity model (the active one by default); [] when it has none. */
export function agyEfforts(modelId?: string): string[] {
  const v2 = addon.data.userProviderConfigV2;
  const id = modelId || (v2?.active?.providerId === AGY_PROVIDER_ID ? v2.active.modelId : undefined);
  if (!id) return [];
  return v2?.addedModels.find((m) => m.providerId === AGY_PROVIDER_ID && m.id === id)?.reasoningEfforts ?? [];
}

/** Publish exactly the models the official Antigravity CLI offers this account. */
export async function publishAgyModels(list: AgyModel[], contextWindow = 0, contextModelId?: string): Promise<void> {
  const v2 = addon.data.userProviderConfigV2;
  if (!v2) throw new Error('Model settings have not loaded.');
  v2.addedProviders[AGY_PROVIDER_ID] = {
    id: AGY_PROVIDER_ID,
    name: 'Antigravity (local)',
    env: [],
    doc: AGY_HELP_URL,
  };
  const models: AddedModel[] = list.map(({ id, name, efforts }) => {
    const existing = v2.addedModels.find((m) => m.providerId === AGY_PROVIDER_ID && m.id === id);
    const modelContext = !contextModelId || id === contextModelId ? contextWindow : 0;
    return {
      id,
      providerId: AGY_PROVIDER_ID,
      name,
      enabled: existing?.enabled ?? true,
      family: agyModelFamily(id) as AddedModel['family'],
      reasoning: efforts.length > 0,
      reasoningEfforts: efforts,
      temperature: false,
      structured_output: false,
      modalities: { input: ['text', 'image'], output: ['text'] },
      open_weights: false,
      cost: { input: 0, output: 0 },
      limit: { context: modelContext || existing?.limit?.context || 0, output: 0 },
    };
  });
  v2.addedModels = [...v2.addedModels.filter((m) => m.providerId !== AGY_PROVIDER_ID), ...models];
  await saveV2Config(v2);
}

/** Updates a single Antigravity model's context window once a live turn reports it. */
export async function updateAgyModelContextWindow(modelId: string, contextWindow: number): Promise<void> {
  if (!modelId || !(contextWindow > 0)) return;
  const v2 = addon.data.userProviderConfigV2;
  if (!v2) return;
  const target = v2.addedModels.find((m) => m.providerId === AGY_PROVIDER_ID && m.id === modelId);
  if (!target || target.limit?.context === contextWindow) return;
  target.limit = { context: contextWindow, output: target.limit?.output ?? 0 };
  await saveV2Config(v2);
}

let refreshing: Promise<void> | undefined;

/**
 * Re-reads the model list when the Antigravity CLI version changes (or when forced
 * from the model dialog). A failed read keeps the existing list and retries next time.
 */
export function refreshAgyModels(version: string, force = false): Promise<void> {
  if (!addon.data.userProviderConfigV2?.addedProviders[AGY_PROVIDER_ID]) return Promise.resolve();
  if (!force && getPref('agy.modelsVersion') === version) return Promise.resolve();
  refreshing ??= (async () => {
    try {
      const info = await checkAgy();
      if (!addon.data.userProviderConfigV2?.addedProviders[AGY_PROVIDER_ID]) return;
      lastAgyInfo = { version: info.version, plan: info.plan, email: info.email };
      await publishAgyModels(info.models, info.contextWindow, info.contextModelId);
      setPref('agy.modelsVersion', info.version);
    } finally {
      refreshing = undefined;
    }
  })();
  return refreshing;
}

export async function disconnectAgy(): Promise<void> {
  await stopAgy();
  lastAgyInfo = {};
  const v2 = addon.data.userProviderConfigV2;
  if (!v2) return;
  delete v2.addedProviders[AGY_PROVIDER_ID];
  delete v2.env[AGY_PROVIDER_ID];
  v2.addedModels = v2.addedModels.filter((m) => m.providerId !== AGY_PROVIDER_ID);
  if (v2.active?.providerId === AGY_PROVIDER_ID) {
    v2.active = undefined;
    setPref('llm.modelId', '');
  }
  await saveV2Config(v2);
}

function tierBadgeColors(plan: string): string[] {
  const lower = plan.toLowerCase();
  if (lower.includes('ultra') || lower.includes('enterprise')) return ['border-rose-500', 'text-rose-700', 'dark:text-rose-300'];
  if (lower.includes('pro')) return ['border-purple-500', 'text-purple-700', 'dark:text-purple-300'];
  if (lower.includes('business') || lower.includes('team')) return ['border-emerald-500', 'text-emerald-700', 'dark:text-emerald-300'];
  if (lower.includes('plus')) return ['border-blue-500', 'text-blue-700', 'dark:text-blue-300'];
  return ['border-zinc-400', 'text-zinc-600', 'dark:text-zinc-300'];
}

export function agyHeadDetails(connected: boolean): AccountDetails {
  if (!connected) return { message: getString('subscription-agy-not-logged-in') };
  const version = lastAgyInfo.version || getPref('agy.modelsVersion')?.trim();
  const { plan, email } = lastAgyInfo;
  return {
    email: email ? maskAccountEmail(email) : undefined,
    plan,
    colors: plan ? tierBadgeColors(plan) : undefined,
    runtime: version ? `agy ${version}` : 'Antigravity CLI',
  };
}

export function createAgySettings(win: Window, hide: () => void, update: (patch: Partial<SubscriptionState>) => void) {
  const connected = () => !!addon.data.userProviderConfigV2?.addedProviders[AGY_PROVIDER_ID];
  let operation: AbortController | undefined;

  const settings = createSubscriptionRuntimeSettings(win, {
    path: getPref('agy.runtimePath') || '',
    description: getString('subscription-agy-description'),
    helpUrl: AGY_HELP_URL,
    checkLogin: (path) => void checkAndPublish(path),
    disconnectOrCancel: () => {
      if (connected()) {
        void run(async () => {
          await disconnectAgy();
          update({ panelOpen: false });
          update({ status: '' });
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

  function syncUi(busy: boolean) {
    if (win.closed) return;
    const isConnected = connected();
    update({ connected: isConnected, busy, details: agyHeadDetails(isConnected) });
  }

  async function checkAndPublish(path: string) {
    await run(async (signal) => {
      setPref('agy.runtimePath', path);
      const info = await checkAgy(undefined, signal);
      signal.throwIfAborted();
      if (win.closed) return;
      lastAgyInfo = { version: info.version, plan: info.plan, email: info.email };
      await publishAgyModels(info.models, info.contextWindow, info.contextModelId);
      setPref('agy.modelsVersion', info.version);
      update({ status: `agy ${info.version} · ${info.plan}` });
      update({ panelOpen: false });
    });
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (operation) return;
    operation = new AbortController();
    const { signal } = operation;
    update({ status: '' });
    syncUi(true);
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted && !win.closed) {
        update({ status: redactAgyError(String((error as Error).message || error)) });
        update({ panelOpen: true });
      }
    } finally {
      operation = undefined;
      syncUi(false);
    }
  }

  syncUi(false);
  if (connected()) {
    void refreshAgyModels(getPref('agy.modelsVersion') || '', true)
      .then(() => syncUi(!!operation))
      .catch(() => undefined);
  }
  return settings;
}
