import type { AccountDetails, ModelRow } from '../../ui/modelDialog/contract';
import type { SubscriptionDialogAdapter } from '../../runtime/subscriptionDialogController';
import { saveV2Config, type AddedModel } from '../../utils/providers';
import { getPref, setPref } from '../../utils/prefs';
import { getString } from '../../utils/locale';
import { maskAccountEmail } from '../../utils/maskAccountEmail';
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
export function refreshAgyModels(version: string, force = false, signal?: AbortSignal): Promise<void> {
  if (!addon.data.userProviderConfigV2?.addedProviders[AGY_PROVIDER_ID]) return Promise.resolve();
  if (!force && getPref('agy.modelsVersion') === version) return Promise.resolve();
  if (signal?.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  if (refreshing) return refreshing;
  const task = (async () => {
    const info = await checkAgy(undefined, signal);
    if (signal?.aborted || !addon.data.userProviderConfigV2?.addedProviders[AGY_PROVIDER_ID]) return;
    lastAgyInfo = { version: info.version, plan: info.plan, email: info.email };
    await publishAgyModels(info.models, info.contextWindow, info.contextModelId);
    if (signal?.aborted) return;
    setPref('agy.modelsVersion', info.version);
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

export function agyHeadDetails(connected: boolean): AccountDetails {
  if (!connected) return { message: getString('subscription-agy-not-logged-in') };
  const version = lastAgyInfo.version || getPref('agy.modelsVersion')?.trim();
  const { plan, email } = lastAgyInfo;
  return {
    email: email ? maskAccountEmail(email) : undefined,
    plan,
    runtime: version ? `agy ${version}` : 'Antigravity CLI',
  };
}

export function createAgyDialogAdapter(iconUrl: string, buildModels: () => ModelRow[]): SubscriptionDialogAdapter {
  const isPersisted = () => !!addon.data.userProviderConfigV2?.addedProviders[AGY_PROVIDER_ID];
  return {
    key: 'agy',
    providerId: AGY_PROVIDER_ID,
    name: getString('subscription-agy-card-title'),
    iconUrl,
    initialPath: getPref('agy.runtimePath') || '',
    description: getString('subscription-agy-description'),
    helpUrl: AGY_HELP_URL,
    isPersisted,
    isConnected: isPersisted,
    isVisible: (_initialChecking, setupVisible) => isPersisted() || setupVisible,
    headDetails: (connected) => agyHeadDetails(connected),
    models: (connected) => (connected ? buildModels() : []),
    formatError: (error) => redactAgyError(String((error as Error).message || error)),
    refreshOnOpen: (signal) => refreshAgyModels(getPref('agy.modelsVersion') || '', true, signal),
    async checkLogin(path, signal) {
      setPref('agy.runtimePath', path);
      const info = await checkAgy(undefined, signal);
      signal.throwIfAborted();
      lastAgyInfo = { version: info.version, plan: info.plan, email: info.email };
      await publishAgyModels(info.models, info.contextWindow, info.contextModelId);
      setPref('agy.modelsVersion', info.version);
      return { status: `agy ${info.version} · ${info.plan}`, panelOpen: false };
    },
    disconnect: disconnectAgy,
  };
}
