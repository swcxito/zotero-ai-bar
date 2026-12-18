import { saveV2Config, type AddedModel } from '../../utils/providers';
import { getString } from '../../utils/locale';
import { setPref } from '../../utils/prefs';
import { CODEX_PROVIDER_ID } from './policy';
import { codexRuntime } from './runtime';

let lastPublished = '';
export const codexSettingsListeners = new Set<() => void>();

export function codexEfforts(modelId?: string): string[] {
  const active = addon.data.userProviderConfigV2?.active;
  const id = modelId || (active?.providerId === CODEX_PROVIDER_ID ? active.modelId : undefined);
  if (!id) return [];
  return (
    codexRuntime.models.find((model) => model.model === id)?.supportedReasoningEfforts.map((e) => e.reasoningEffort) ||
    addon.data.userProviderConfigV2?.addedModels.find((model) => model.providerId === CODEX_PROVIDER_ID && model.id === id)?.reasoningEfforts ||
    []
  );
}

export async function publishModels(): Promise<void> {
  const v2 = addon.data.userProviderConfigV2;
  if (!v2 || !codexRuntime.accountKey || !codexRuntime.models.length) return;
  const key = JSON.stringify(codexRuntime.models);
  if (key === lastPublished && v2.addedProviders[CODEX_PROVIDER_ID]) return;
  v2.addedProviders[CODEX_PROVIDER_ID] = {
    id: CODEX_PROVIDER_ID,
    name: getString('codex-provider-name'),
    env: [],
    doc: 'https://learn.chatgpt.com/docs/app-server',
  };
  const models: AddedModel[] = codexRuntime.models.map((model) => {
    const existing = v2.addedModels.find((entry) => entry.providerId === CODEX_PROVIDER_ID && entry.id === model.model);
    const reportedContext =
      typeof (model as any).contextWindow === 'number' && (model as any).contextWindow > 0
        ? (model as any).contextWindow
        : typeof (model as any).context_window === 'number' && (model as any).context_window > 0
          ? (model as any).context_window
          : 0;
    return {
      providerId: CODEX_PROVIDER_ID,
      id: model.model,
      name: model.displayName || model.model,
      enabled: existing?.enabled ?? true,
      family: 'gpt',
      reasoning: true,
      reasoningEfforts: model.supportedReasoningEfforts.map((e) => e.reasoningEffort),
      structured_output: true,
      temperature: false,
      modalities: { input: model.inputModalities?.includes('image') ? ['text', 'image'] : ['text'], output: ['text'] },
      open_weights: false,
      cost: { input: 0, output: 0 },
      limit: { context: reportedContext || existing?.limit?.context || 0, output: existing?.limit?.output || 0 },
    };
  });
  v2.addedModels = [...v2.addedModels.filter((model) => model.providerId !== CODEX_PROVIDER_ID), ...models];
  await saveV2Config(v2);
  lastPublished = key;
  for (const listener of codexSettingsListeners) listener();
}

export async function disconnectCodex(): Promise<void> {
  await codexRuntime.stop();
  const v2 = addon.data.userProviderConfigV2;
  if (!v2) return;
  delete v2.addedProviders[CODEX_PROVIDER_ID];
  v2.addedModels = v2.addedModels.filter((m) => m.providerId !== CODEX_PROVIDER_ID);
  if (v2.active?.providerId === CODEX_PROVIDER_ID) {
    v2.active = undefined;
    setPref('llm.modelId', '');
  }
  lastPublished = '';
  await saveV2Config(v2);
  for (const listener of codexSettingsListeners) listener();
}
