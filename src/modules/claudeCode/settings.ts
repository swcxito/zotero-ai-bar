import { saveV2Config, type AddedModel, type UserProviderConfigV2 } from '../../utils/providers';
import { getPref, setPref } from '../../utils/prefs';
import { getString } from '../../utils/locale';
import { getModelIconPath } from '../../utils/modelAnalyzer';
import { installSubscriptionCli } from '../../utils/installSubscriptionCli';
import { createSubscriptionRuntimeSettings } from '../../components/subscriptionRuntimeSettings';
import { CardModelRow, setCardModelName } from '../../components/modelRow';
import { InlineButton } from '../../components/buttons/inlineButton';
import { Icons } from '../../components/common';
import { CLAUDE_CODE_PROVIDER_ID, CLAUDE_FALLBACK_MODELS, redactClaudeError, type ClaudeCodeModel } from './protocol';
import { checkClaudeCode, listClaudeCodeModels, stopClaudeCode } from './runtime';

const CLAUDE_CODE_MODEL_LIST_ID = 'claude-code-model-list';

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

function createClaudeCodeModelRow(doc: Document, model: AddedModel, v2: UserProviderConfigV2): HTMLElement {
  return CardModelRow({
    doc,
    data: model,
    iconMarkup: getModelIconPath(model.family || 'claude'),
    removable: false,
    onEnabledChange: (enabled) => {
      const current = addon.data.userProviderConfigV2 ?? v2;
      const target = current.addedModels.find((item) => item.providerId === CLAUDE_CODE_PROVIDER_ID && item.id === model.id);
      if (target) target.enabled = enabled;
      else model.enabled = enabled;
      void saveV2Config(current);
    },
  }) as HTMLElement;
}

/** Controls and model list for the Claude Code card in the model dialog, matching Codex and Antigravity. */
export function createClaudeCodeSettings(
  doc: Document,
  win: Window,
  hide: () => void,
  onStateChange?: (state: { connected: boolean; busy: boolean }) => void
): HTMLElement {
  const root = doc.createElement('div');
  root.id = 'claude-code-settings';
  root.className = 'flex flex-col gap-3 px-4 py-3 text-sm';
  const connected = () => !!addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID];
  let operation: AbortController | undefined;

  const allowCustomLabel = doc.createElement('label');
  allowCustomLabel.className = 'my-2 flex cursor-pointer items-start gap-2 text-zinc-700 dark:text-zinc-200';
  const allowCustom = doc.createElement('input');
  allowCustom.type = 'checkbox';
  allowCustom.id = 'claude-code-allow-custom-settings';
  allowCustom.className = 'mt-0.5 shrink-0';
  allowCustom.checked = getPref('claudeCode.allowCustomSettings') === true;
  allowCustom.addEventListener('change', () => {
    setPref('claudeCode.allowCustomSettings', allowCustom.checked);
    setPref('claudeCode.modelsVersion', '');
    void stopClaudeCode().catch(() => undefined);
    if (connected()) void checkAndPublish(settings.path.value.trim());
  });
  const allowCustomText = doc.createElement('span');
  allowCustomText.textContent = getString('subscription-claude-allow-custom-settings');
  allowCustomLabel.append(allowCustom, allowCustomText);

  const settings = createSubscriptionRuntimeSettings(doc, win, {
    provider: 'claude-code',
    path: getPref('claudeCode.runtimePath') || '',
    description: getString('subscription-claude-description'),
    help: 'claude-code-integration',
    extra: [allowCustomLabel],
    extraBusyControls: [allowCustom],
    checkLogin: (path) => void checkAndPublish(path),
    install: () =>
      void run(async (signal) => {
        await installSubscriptionCli('claude-code', PathUtils.join(PathUtils.profileDir, 'zaibar', 'claude-code', 'workspace'), signal);
        settings.status.textContent = getString('subscription-cli-installed');
      }),
    disconnectOrCancel: () => {
      if (connected()) {
        void run(async () => {
          await disconnectClaudeCode();
          settings.panel.open = false;
          settings.status.textContent = '';
          syncState(false);
          hide();
        });
        return;
      }
      operation?.abort();
      settings.panel.open = false;
      settings.status.textContent = '';
      hide();
    },
  });

  const modelsSection = doc.createElement('section');
  modelsSection.id = 'claude-code-connected-settings';
  modelsSection.className = 'flex flex-col gap-2';
  const modelsTitle = doc.createElement('h3');
  modelsTitle.className = 'text-xs font-semibold text-zinc-600 dark:text-zinc-300';
  modelsTitle.textContent = getString('codex-models-label');
  const modelList = doc.createElement('div');
  modelList.id = CLAUDE_CODE_MODEL_LIST_ID;
  modelList.className = 'model-card-list flex flex-col gap-2';
  const refreshButton = ztoolkit.UI.createElement(
    doc,
    'button',
    InlineButton({
      label: getString('codex-refresh-models'),
      iconMarkup: Icons.Redo,
      onClicked: () => void checkAndPublish(settings.path.value.trim()),
    })
  ) as HTMLButtonElement;
  refreshButton.id = 'claude-code-refresh-models';
  modelList.append(refreshButton);
  modelsSection.append(modelsTitle, modelList);

  function syncModels(isConnected: boolean, busy: boolean) {
    modelsSection.hidden = !isConnected;
    refreshButton.disabled = busy;
    const v2 = addon.data.userProviderConfigV2;
    const models = isConnected && v2 ? v2.addedModels.filter((m) => m.providerId === CLAUDE_CODE_PROVIDER_ID) : [];
    const rows = new Map<string, HTMLElement>();
    modelList.querySelectorAll<HTMLElement>(':scope > [data-model-id]').forEach((row) => rows.set(row.dataset.modelId ?? '', row));
    const wanted = new Set(models.map((m) => m.id));
    for (const [id, row] of rows) {
      if (wanted.has(id)) continue;
      row.remove();
      rows.delete(id);
    }
    if (v2) {
      for (const model of models) {
        const row = rows.get(model.id);
        if (!row) {
          rows.set(model.id, createClaudeCodeModelRow(doc, model, v2));
          continue;
        }
        setCardModelName(row, model.name);
      }
    }
    let anchor: Node | null = refreshButton;
    for (let i = models.length - 1; i >= 0; i--) {
      const row = rows.get(models[i].id);
      if (!row) continue;
      if (row.parentElement !== modelList || row.nextElementSibling !== anchor) modelList.insertBefore(row, anchor);
      anchor = row;
    }
  }

  function syncState(busy: boolean) {
    if (win.closed) return;
    const isConnected = connected();
    settings.setState(isConnected, busy);
    syncModels(isConnected, busy);
    onStateChange?.({ connected: isConnected, busy });
  }

  async function checkAndPublish(path: string) {
    await run(async (signal) => {
      setPref('claudeCode.runtimePath', path);
      setPref('claudeCode.allowCustomSettings', allowCustom.checked);
      const info = await checkClaudeCode(undefined, signal);
      const models = await discoverModels(info.path, signal);
      signal.throwIfAborted();
      if (win.closed) return;
      await publishClaudeCodeModels(models);
      setPref('claudeCode.modelsVersion', info.version);
      settings.status.textContent = `${info.version} · ${info.plan}`;
      settings.panel.open = false;
    });
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (operation) return;
    operation = new AbortController();
    const { signal } = operation;
    settings.status.textContent = '';
    syncState(true);
    try {
      await action(signal);
    } catch (error) {
      if (!signal.aborted && !win.closed) {
        settings.status.textContent = redactClaudeError(String((error as Error).message || error));
        settings.panel.open = true;
      }
    } finally {
      operation = undefined;
      syncState(false);
    }
  }

  root.append(modelsSection, settings.root);
  syncState(false);
  if (connected()) {
    void checkClaudeCode()
      .then((info) => refreshClaudeCodeModels(info.path, info.version, true))
      .then(() => syncState(!!operation))
      .catch(() => undefined);
  }
  return root;
}
