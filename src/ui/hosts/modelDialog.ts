/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * modelDialog.ts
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

import { uiContentUrl } from '../../utils/contentUrl';
import { config } from '../../../package.json';
import { registerChatSkinRoot } from '../../utils/chatSkin';
import { getString } from '../../utils/locale';
import { getPref } from '../../utils/prefs';
import {
  createSubscriptionDialogController,
  type SubscriptionDialogAdapter,
  type SubscriptionDialogController,
} from '../../runtime/subscriptionDialogController';
import {
  getModelsDevLogoUrl,
  resolveProviderIcon,
  cacheProviderIcon,
  findModelMetadata,
  ensureCommonProviders,
  fetchLiveProviders,
  saveV2Config,
  filterGoogleEnvKeys,
  migrateGoogleEnvValues,
} from '../../utils/providers';
import { analyzeModelName } from '../../utils/modelAnalyzer';
import { CODEX_PROVIDER_ID } from '../../modules/codex/policy';
import { publishModels, disconnectCodex, codexSettingsListeners } from '../../modules/codex/settings';
import { codexRuntime } from '../../modules/codex/runtime';
import { appsPanelData } from '../../modules/codex/appsPanel';
import { createClaudeCodeDialogAdapter } from '../../modules/claudeCode/settings';
import { CLAUDE_CODE_PROVIDER_ID } from '../../modules/claudeCode/protocol';
import { createAgyDialogAdapter } from '../../modules/agy/settings';
import { AGY_PROVIDER_ID } from '../../modules/agy/protocol';
import { windowServices } from '../../runtime/windowServices';
import { getBrowserUI } from '../../runtime/uiRuntime';
import { maskAccountEmail } from '../../utils/maskAccountEmail';
import { isWindowAlive } from '../../utils/window';
import { ModelDialogLifecycle, type ManagedModelDialog } from '../../utils/modelDialogLifecycle';
import type { SubscriptionConnectKey } from '../../utils/subscriptionConnectState';
import type { DialogProps, DialogView, ProviderDraft, Subscription } from '../modelDialog/contract';
import type { UserProviderConfigV2, CommonProviders, AddedProvider, AddedModel } from '../../utils/providers';

const subscriptionIds: readonly string[] = [CODEX_PROVIDER_ID, CLAUDE_CODE_PROVIDER_ID, AGY_PROVIDER_ID];

const modelDialogLifecycle = new ModelDialogLifecycle<Window>(
  (win) => !!isWindowAlive(win),
  (win) => win.close()
);

function isAddonAlive(): boolean {
  return addon.data.alive !== false;
}

export async function closeModelDialogsForShutdown(permanent = true): Promise<void> {
  await modelDialogLifecycle.closeAllForShutdown(isAddonAlive, permanent);
}

function buildModelRows(v2: UserProviderConfigV2, providerId: string) {
  return (v2.addedModels ?? [])
    .filter((m) => m.providerId === providerId)
    .map((m) => ({
      id: m.id,
      name: m.name,
      enabled: m.enabled,
      family: providerId === AGY_PROVIDER_ID ? analyzeModelName(m.name).family : m.family,
    }));
}

export async function openDialog(onDialogClosed: () => void = () => {}) {
  const existing = modelDialogLifecycle.getAliveWindow();
  if (existing) {
    existing.focus();
    return;
  }

  const windowArgs = {
    onBodyLoaded: onModelDialogLoad,
    onWindowClosed: onDialogClosed,
  };

  const dialogWindow = Zotero.getMainWindow().openDialog(
    `${uiContentUrl}modelDialog.html`,
    `${config.addonRef}-model-dialog`,
    'chrome,centerscreen,resizable,status,dialog=no,width=800,height=600',
    windowArgs
  );
  if (dialogWindow) {
    modelDialogLifecycle.trackWindow(dialogWindow);
  }
}

class ModelDialog implements ManagedModelDialog<Window> {
  private readonly doc: Document;
  private readonly dialogAbort = new AbortController();
  private readonly subscriptions = new Map<SubscriptionConnectKey, SubscriptionDialogController>();
  private view?: DialogView;
  private saved = false;
  private discarded = false;

  constructor(readonly window: Window) {
    this.doc = window.document;
  }

  isReady() {
    return !!this.view;
  }
  hasSaved() {
    return this.saved;
  }
  isDiscarded() {
    return this.discarded;
  }
  markDiscarded() {
    this.discarded = true;
  }
  saveForShutdown() {
    return this.saveSettings();
  }

  private get activeProviders(): CommonProviders {
    return addon.data.liveProviders ?? addon.data.commonProviders!;
  }

  private providerDraft(providerId: string): ProviderDraft {
    const v2 = addon.data.userProviderConfigV2!;
    const common = this.activeProviders[providerId] ?? addon.data.commonProviders?.[providerId];
    const saved = v2.addedProviders[providerId];
    const keys = filterGoogleEnvKeys(providerId, saved?.env ?? common?.env ?? ['API_KEY']);
    const env = migrateGoogleEnvValues(providerId, v2.env[providerId] ?? {});
    return {
      providerId,
      name: saved?.name ?? common?.name ?? getString('model-dialog-custom-provider'),
      iconUrl: resolveProviderIcon(providerId),
      isCustom: !common,
      baseUrl: saved?.api ?? common?.api ?? '',
      envValues: Object.fromEntries(keys.map((key) => [key, env[key] ?? ''])),
      models: buildModelRows(v2, providerId),
    };
  }

  async init() {
    modelDialogLifecycle.register(this);
    this.window.addEventListener('unload', this.unload, { once: true });
    await ensureCommonProviders();
    if (this.discarded || !isAddonAlive() || !isWindowAlive(this.window) || modelDialogLifecycle.isShuttingDown) return;
    const v2 = addon.data.userProviderConfigV2!;
    const mount = getBrowserUI(this.window.document).mountModelDialog;
    const live = fetchLiveProviders()
      .then((providers) => {
        if (isAddonAlive()) addon.data.liveProviders = providers;
      })
      .catch((error) => ztoolkit.log('[modelDialog] Using local catalog', error));
    const props: DialogProps = {
      ...windowServices,
      initial: Object.keys(v2.addedProviders)
        .filter((id) => !subscriptionIds.includes(id))
        .map((id) => this.providerDraft(id)),
      subscriptions: this.createSubscriptions(),
      fallbackIcon: resolveProviderIcon,
      providers: () =>
        Object.entries(this.activeProviders)
          .map(([id, p]) => ({ id, name: p.name, iconUrl: getModelsDevLogoUrl(id) }))
          .sort((a, b) => a.name.localeCompare(b.name)),
      models: async (id) => {
        if (!id.startsWith('custom-')) await live;
        const provider = this.activeProviders[id] ?? addon.data.commonProviders?.[id];
        return Object.entries(provider?.models ?? {})
          .map(([key, m]) => ({ id: key, name: m.name || key, family: m.family }))
          .sort((a, b) => a.name.localeCompare(b.name));
      },
      create: async (id) => {
        if (id) await cacheProviderIcon(id);
        return this.providerDraft(id ?? 'custom-' + this.window.crypto.randomUUID().slice(0, 8));
      },
      connect: (key) => {
        if (key === 'codex') {
          this.subscriptions.get('codex')?.connect();
        } else this.doc.getElementById(key + '-check-login')?.click();
      },
      enableModel: (providerId, id, enabled) => {
        const current = addon.data.userProviderConfigV2!;
        const model = current.addedModels.find((m) => m.providerId === providerId && m.id === id);
        if (model) {
          model.enabled = enabled;
          void saveV2Config(current);
        }
      },
    };
    this.view = mount(props);
    for (const controller of this.subscriptions.values()) {
      controller.attach(this.dialogAbort.signal);
    }
  }

  private readonly unload = () => {
    modelDialogLifecycle.unregister(this);
    this.dialogAbort.abort();
    for (const controller of this.subscriptions.values()) controller.dispose();
    // Capture the draft before unmount. Only the file write may outlive this window.
    const saving = modelDialogLifecycle.canSaveOnUnload(this, isAddonAlive()) ? this.saveSettings() : Promise.resolve();
    this.discarded = true;
    const view = this.view;
    this.view = undefined;
    view?.destroy();
    const onClosed = this.window.arguments?.[0]?.onWindowClosed;
    void saving
      .finally(() => {
        if (isAddonAlive()) onClosed?.();
      })
      .catch((error) => Zotero.logError(error));
  };

  private createCodexDialogAdapter(): SubscriptionDialogAdapter {
    const isPersisted = () => !!addon.data.userProviderConfigV2?.addedProviders[CODEX_PROVIDER_ID];
    let cachedWhileUnverified = isPersisted() && !codexRuntime.accountKey;
    return {
      key: 'codex',
      providerId: CODEX_PROVIDER_ID,
      name: getString('codex-card-title'),
      iconUrl: resolveProviderIcon(CODEX_PROVIDER_ID),
      initialPath: getPref('codex.runtimePath') || '',
      description: getString('subscription-codex-description'),
      help: 'codex-integration',
      isPersisted,
      isConnected: (initialChecking) => !!codexRuntime.accountKey || ((initialChecking || cachedWhileUnverified) && isPersisted()),
      isVisible: (_initialChecking, setupVisible) => !!codexRuntime.accountKey || setupVisible || isPersisted(),
      isPending: () => codexRuntime.loginPending,
      headDetails: (connected) => {
        const account = codexRuntime.accountKey;
        if (account) {
          return {
            email: maskAccountEmail(account),
            plan: codexRuntime.account?.planType || 'unknown',
            runtime: codexRuntime.info?.version || 'Codex',
          };
        }
        if (connected) return { runtime: codexRuntime.info?.version || 'Codex' };
        return { message: getString('codex-status-not-logged-in') };
      },
      apps: () => (codexRuntime.accountKey ? appsPanelData(codexRuntime.accountKey) : undefined),
      models: (connected) => (connected ? buildModelRows(addon.data.userProviderConfigV2!, CODEX_PROVIDER_ID) : []),
      initialStatus: () => [codexRuntime.status, ...codexRuntime.diagnostics].join('\n'),
      formatError: (error) => (error as Error).message || String(error),
      async refreshOnOpen(signal) {
        await codexRuntime.connect();
        if (signal.aborted) return;
        cachedWhileUnverified = false;
        if (codexRuntime.accountKey) await publishModels();
      },
      async connect(signal) {
        cachedWhileUnverified = false;
        await codexRuntime.connectAccount(signal);
        if (!signal.aborted) await publishModels();
      },
      async checkLogin(path, signal) {
        cachedWhileUnverified = false;
        if (path !== getPref('codex.runtimePath')) await codexRuntime.selectPath(path);
        await codexRuntime.connectAccount(signal);
        if (!signal.aborted) await publishModels();
      },
      async refreshModels(_path, signal) {
        cachedWhileUnverified = false;
        await codexRuntime.refreshAccount();
        if (!signal.aborted) await publishModels();
      },
      async install(signal) {
        await codexRuntime.installCli(signal);
        return getString('subscription-cli-installed');
      },
      async disconnect() {
        cachedWhileUnverified = false;
        await disconnectCodex();
      },
      onCancelUserAction: () => codexRuntime.stop(),
      subscribe(onChange) {
        const handler = () => {
          onChange([codexRuntime.status, ...codexRuntime.diagnostics].join('\n'));
          void publishModels().catch(() => undefined);
        };
        codexSettingsListeners.add(handler);
        codexRuntime.listeners.add(handler);
        return () => {
          codexSettingsListeners.delete(handler);
          codexRuntime.listeners.delete(handler);
        };
      },
    };
  }

  private createSubscriptions(): Subscription[] {
    const buttonSlug: Record<SubscriptionConnectKey, string> = {
      codex: 'chatgpt',
      'claude-code': 'claude-code',
      agy: 'agy',
    };
    const adapters: SubscriptionDialogAdapter[] = [
      this.createCodexDialogAdapter(),
      createClaudeCodeDialogAdapter(resolveProviderIcon(CLAUDE_CODE_PROVIDER_ID), () =>
        buildModelRows(addon.data.userProviderConfigV2!, CLAUDE_CODE_PROVIDER_ID)
      ),
      createAgyDialogAdapter(resolveProviderIcon(AGY_PROVIDER_ID), () => buildModelRows(addon.data.userProviderConfigV2!, AGY_PROVIDER_ID)),
    ];
    this.subscriptions.clear();
    return adapters.map((adapter) => {
      const controller = createSubscriptionDialogController(this.window, adapter, {
        update: (patch) => this.view?.updateSubscription(adapter.key, patch),
        onHide: () => this.doc.getElementById('connect-' + buttonSlug[adapter.key] + '-button')?.focus(),
      });
      this.subscriptions.set(adapter.key, controller);
      return controller.initial();
    });
  }

  private async saveSettings() {
    if (this.saved || this.discarded || !isAddonAlive()) return;
    if (!this.view) return;
    const v2 = addon.data.userProviderConfigV2;
    if (!v2) return;
    const newEnv: UserProviderConfigV2['env'] = {};
    const newAddedModels: AddedModel[] = [];
    const newAddedProviders: Record<string, AddedProvider> = {};

    this.view.read().forEach(({ providerId, envValues: cardEnv, baseUrl, name, models: cardModels, isCustom }) => {
      // 过滤空模型行
      const validModels = cardModels.filter((m) => m.id.trim() !== '');
      const hasNonEmptyEnv = Object.values(cardEnv).some((v) => v.trim() !== '');

      // 全空的 card 不保存
      if (!hasNonEmptyEnv && validModels.length === 0) {
        return;
      }

      // Env values
      if (hasNonEmptyEnv) {
        newEnv[providerId] = { ...cardEnv };
      }

      // Models (dedup by providerId + name)
      const seenModels = new Set<string>();
      for (const cm of validModels) {
        const dedupKey = `${providerId}::${cm.name.toLowerCase()}`;
        if (seenModels.has(dedupKey)) continue;
        seenModels.add(dedupKey);

        const existing = v2.addedModels.find((m) => m.providerId === providerId && m.id === cm.id);
        const metadata = findModelMetadata(cm.name, cm.id, providerId, this.activeProviders);
        if (existing) {
          newAddedModels.push({ ...existing, ...metadata, id: existing.id, enabled: cm.enabled });
        } else {
          newAddedModels.push({
            ...(metadata ?? {
              id: cm.name,
              name: cm.name,
              family: 'unknown' as import('../../utils/providers').ModelFamily,
              reasoning: false,
              temperature: true,
              modalities: {
                input: ['text'],
                output: ['text'],
              } as import('../../utils/providers').Modalities,
              open_weights: false,
              cost: { input: 0, output: 0 },
              limit: { context: 0, output: 0 },
            }),
            id: metadata?.id ?? cm.id,
            name: metadata?.name ?? cm.name,
            providerId,
            enabled: cm.enabled,
          });
        }
      }

      // Provider metadata
      const cp = this.activeProviders[providerId] ?? addon.data.commonProviders?.[providerId];
      if (cp && !isCustom) {
        const { models: _, ...rest } = cp;
        rest.env = filterGoogleEnvKeys(providerId, rest.env);
        newAddedProviders[providerId] = rest as AddedProvider;
      } else {
        // Custom provider
        const fallbackName = v2.addedProviders[providerId]?.name ?? providerId;
        newAddedProviders[providerId] = {
          id: providerId,
          name: name.trim() || fallbackName,
          env: Object.keys(cardEnv),
          ...(baseUrl ? { api: baseUrl } : {}),
        };
      }
    });

    // Subscription metadata belongs to its dedicated runtime UI, not API-key cards.
    for (const id of subscriptionIds) {
      if (!v2.addedProviders[id]) continue;
      newAddedProviders[id] = v2.addedProviders[id];
      newAddedModels.push(...v2.addedModels.filter((model) => model.providerId === id));
    }
    v2.env = newEnv;
    v2.addedModels = newAddedModels;
    v2.addedProviders = newAddedProviders;

    this.saved = true;
    await saveV2Config(v2);
  }
}

export async function onModelDialogLoad(window: Window) {
  registerChatSkinRoot(window.document.documentElement);
  const dialog = new ModelDialog(window);
  try {
    await dialog.init();
  } catch (error) {
    dialog.markDiscarded();
    Zotero.logError(error as Error);
    if (isWindowAlive(window)) window.close();
  }
}
