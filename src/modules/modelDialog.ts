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

import { config } from '../../package.json';
import { registerChatSkinRoot } from '../utils/chatSkin';
import { getString } from '../utils/locale';
import { getPref } from '../utils/prefs';
import { createSubscriptionRuntimeSettings } from '../components/subscriptionRuntimeSettings';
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
} from '../utils/providers';
import { analyzeModelName, getModelIconPath } from '../utils/modelAnalyzer';
import { CODEX_PROVIDER_ID } from './codex/policy';
import { publishModels, disconnectCodex, codexSettingsListeners } from './codex/settings';
import { codexRuntime } from './codex/runtime';
import { renderAppsPanel } from './codex/appsPanel';
import { createClaudeCodeSettings, claudeCodeHeadDetailsBlock } from './claudeCode/settings';
import { CLAUDE_CODE_PROVIDER_ID } from './claudeCode/protocol';
import { createAgySettings, agyHeadDetailsBlock } from './agy/settings';
import { AGY_PROVIDER_ID } from './agy/protocol';
import { IconView } from '../components/iconView';
import { codexHeadDetailsBlock, CODEX_HEAD_DETAILS_CLASS } from '../components/codexCardHeader';
import { Icons, ModelIcons } from '../components/common';
import { isWindowAlive } from '../utils/window';
import { ModelDialogLifecycle, type ManagedModelDialog } from '../utils/modelDialogLifecycle';
import type { SubscriptionConnectKey } from '../utils/subscriptionConnectState';
import type { DialogProps, DialogView, MountDialog, ProviderDraft, Subscription } from '../ui/modelDialog/contract';
import type { UserProviderConfigV2, CommonProviders, AddedProvider, AddedModel } from '../utils/providers';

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
    `chrome://${config.addonRef}/content/modelDialog.html`,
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
  private view?: DialogView;
  private saved = false;
  private discarded = false;
  private codexOperation?: AbortController;
  private codexSettings?: ReturnType<typeof createSubscriptionRuntimeSettings>;
  private showCodexSetup = false;
  private readonly apps: HTMLElement;
  private readonly codexDetails: HTMLElement;

  constructor(readonly window: Window) {
    this.doc = window.document;
    this.apps = this.doc.createElement('div');
    this.codexDetails = this.doc.createElement('div');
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
    const mount = (this.window as Window & { mountModelDialog: MountDialog }).mountModelDialog;
    const live = fetchLiveProviders()
      .then((providers) => {
        if (isAddonAlive()) addon.data.liveProviders = providers;
      })
      .catch((error) => ztoolkit.log('[modelDialog] Using local catalog', error));
    const props: DialogProps = {
      t: getString,
      initial: Object.keys(v2.addedProviders)
        .filter((id) => !subscriptionIds.includes(id))
        .map((id) => this.providerDraft(id)),
      subscriptions: this.createSubscriptions(),
      apps: this.apps,
      fallbackIcon: resolveProviderIcon,
      icon: (target, key) => {
        const markup = Object.hasOwn(Icons, key) ? Icons[key as keyof typeof Icons] : getModelIconPath(key);
        if (markup && markup !== ModelIcons.custom) ztoolkit.UI.appendElement(IconView({ iconMarkup: markup }), target);
      },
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
          this.showCodexSetup = true;
          void this.runCodexConnection((signal) => codexRuntime.connectAccount(signal));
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
    this.renderCodexCard();
    codexSettingsListeners.add(this.refreshCodex);
    codexRuntime.listeners.add(this.refreshCodex);
    if (v2.addedProviders[CODEX_PROVIDER_ID]) void this.runCodexConnection(() => codexRuntime.connect(), false);
  }

  private readonly unload = () => {
    modelDialogLifecycle.unregister(this);
    codexSettingsListeners.delete(this.refreshCodex);
    codexRuntime.listeners.delete(this.refreshCodex);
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

  private readonly refreshCodex = () => {
    this.renderCodexCard();
    if (this.codexSettings) this.codexSettings.status.textContent = [codexRuntime.status, ...codexRuntime.diagnostics].join('\n');
    void publishModels().catch(() => undefined);
  };

  private createSubscriptions(): Subscription[] {
    const providers = addon.data.userProviderConfigV2!.addedProviders;
    const make = (
      key: SubscriptionConnectKey,
      providerId: string,
      name: string,
      details: HTMLElement,
      settings: HTMLElement,
      refresh: () => void
    ): Subscription => ({
      key,
      providerId,
      name,
      details,
      settings,
      refresh,
      iconUrl: resolveProviderIcon(providerId),
      visible: !!providers[providerId],
      connected: !!providers[providerId],
      collapsed: true,
      busy: false,
      pending: false,
      models: buildModelRows(addon.data.userProviderConfigV2!, providerId),
    });
    const external = (key: 'claude-code' | 'agy', providerId: string, name: string) => {
      const details = this.doc.createElement('div');
      const update = () => {
        const connected = !!addon.data.userProviderConfigV2?.addedProviders[providerId];
        const props = key === 'agy' ? agyHeadDetailsBlock(connected) : claudeCodeHeadDetailsBlock(connected);
        const next = ztoolkit.UI.createElement(this.doc, 'div', props);
        if (next.textContent !== details.textContent) details.replaceChildren(next);
      };
      const create = key === 'agy' ? createAgySettings : createClaudeCodeSettings;
      const settings = create(
        this.doc,
        this.window,
        () => {
          this.view?.updateSubscription(key, { visible: false });
          this.doc.getElementById('connect-' + key + '-button')?.focus();
        },
        update,
        (state) =>
          this.view?.updateSubscription(key, {
            ...state,
            models: state.connected ? buildModelRows(addon.data.userProviderConfigV2!, providerId) : [],
          })
      );
      return make(key, providerId, name, details, settings.root, settings.refresh);
    };
    return [
      make(
        'codex',
        CODEX_PROVIDER_ID,
        getString('codex-card-title'),
        this.codexDetails,
        this.createCodexConnectionPanel(),
        () => void this.runCodexConnection(() => codexRuntime.refreshAccount())
      ),
      external('claude-code', CLAUDE_CODE_PROVIDER_ID, 'Claude Code'),
      external('agy', AGY_PROVIDER_ID, getString('subscription-agy-card-title')),
    ];
  }

  private renderCodexCard() {
    if (!this.view || this.discarded) return;
    const account = codexRuntime.accountKey;
    const busy = !!this.codexOperation || codexRuntime.loginPending;
    this.codexSettings?.setState(!!account, busy);
    const next = ztoolkit.UI.createElement(this.doc, 'div', this.codexHeadDetails(account));
    if (next.textContent !== this.codexDetails.textContent) this.codexDetails.replaceChildren(next);
    if (account) renderAppsPanel(this.apps);
    else this.apps.replaceChildren();
    this.view.updateSubscription('codex', {
      visible: !!account || this.showCodexSetup,
      connected: !!account,
      busy,
      pending: codexRuntime.loginPending,
      models: account ? buildModelRows(addon.data.userProviderConfigV2!, CODEX_PROVIDER_ID) : [],
    });
  }

  private createCodexConnectionPanel(): HTMLElement {
    const settings = createSubscriptionRuntimeSettings(this.doc, this.window, {
      provider: 'codex',
      path: getPref('codex.runtimePath') || '',
      description: getString('subscription-codex-description'),
      help: 'codex-integration',
      checkLogin: (path) =>
        void this.runCodexConnection(async (signal) => {
          if (path !== getPref('codex.runtimePath')) await codexRuntime.selectPath(path);
          await codexRuntime.connectAccount(signal);
        }),
      install: () =>
        void this.runCodexConnection(async (signal) => {
          await codexRuntime.installCli(signal);
          settings.status.textContent = getString('subscription-cli-installed');
        }),
      disconnectOrCancel: () => {
        if (codexRuntime.accountKey) {
          void this.runCodexConnection(async () => {
            await disconnectCodex();
            this.showCodexSetup = false;
            settings.panel.open = false;
          });
          return;
        }
        this.showCodexSetup = false;
        settings.panel.open = false;
        this.codexOperation?.abort();
        this.renderCodexCard();
      },
    });
    settings.status.textContent = [codexRuntime.status, ...codexRuntime.diagnostics].join('\n');
    this.codexSettings = settings;
    return settings.root;
  }

  private async runCodexConnection(operation: (signal: AbortSignal) => Promise<unknown>, revealOnError = true) {
    if (this.codexOperation) return;
    const controller = new AbortController();
    const { signal } = controller;
    this.codexOperation = controller;
    let stopping: Promise<void> | undefined;
    signal.addEventListener(
      'abort',
      () => {
        stopping = codexRuntime.stop();
      },
      { once: true }
    );
    this.renderCodexCard();
    let failed = false;
    try {
      await operation(signal);
      if (!signal.aborted) await publishModels();
    } catch (error) {
      if (!signal.aborted && !this.discarded) {
        failed = true;
        if (this.codexSettings) this.codexSettings.status.textContent = (error as Error).message;
      }
    } finally {
      await stopping;
      this.codexOperation = undefined;
      this.renderCodexCard();
      if (failed && revealOnError && !this.discarded) {
        if (this.codexSettings) this.codexSettings.panel.open = true;
        this.view?.updateSubscription('codex', { collapsed: false });
      }
    }
  }

  private codexHeadDetails(accountKey?: string) {
    if (accountKey) return codexHeadDetailsBlock(accountKey, codexRuntime.account?.planType, codexRuntime.info?.version || 'Codex');
    return {
      tag: 'div',
      classList: [CODEX_HEAD_DETAILS_CLASS, 'text-xs', 'text-zinc-600', 'dark:text-zinc-300'],
      properties: { textContent: getString('codex-status-not-logged-in') },
    };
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
              family: 'unknown' as import('../utils/providers').ModelFamily,
              reasoning: false,
              temperature: true,
              modalities: {
                input: ['text'],
                output: ['text'],
              } as import('../utils/providers').Modalities,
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
