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
import { ProviderLogoButton } from '../components/buttons/providerLogoButton';
import { ProviderCard, type ProviderCardV2Props } from '../components/providerCard';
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
import { getModelIconPath } from '../utils/modelAnalyzer';
import { cardDataMap, ModelIcons } from '../components/common';
import { CODEX_PROVIDER_ID } from './codex/policy';
import { publishModels, disconnectCodex, codexSettingsListeners } from './codex/settings';
import { codexRuntime } from './codex/runtime';
import { renderAppsPanel } from './codex/appsPanel';
import { createClaudeCodeSettings, claudeCodeHeadDetailsBlock, CLAUDE_CODE_HEAD_DETAILS_CLASS } from './claudeCode/settings';
import { CLAUDE_CODE_PROVIDER_ID } from './claudeCode/protocol';
import { createAgySettings, agyHeadDetailsBlock, AGY_HEAD_DETAILS_CLASS } from './agy/settings';
import { AGY_PROVIDER_ID } from './agy/protocol';
import { IconView } from '../components/iconView';
import { CardModelRow, setCardModelName } from '../components/modelRow';
import { InlineButton } from '../components/buttons/inlineButton';
import { codexHeadDetailsBlock, CODEX_HEAD_DETAILS_CLASS } from '../components/codexCardHeader';
import { Icons } from '../components/common';
import { isWindowAlive } from '../utils/window';
import { ModelDialogLifecycle, type ManagedModelDialog } from '../utils/modelDialogLifecycle';
import {
  SUBSCRIPTION_CONNECT_ORDER,
  resolveInitialExpandedSubscription,
  shouldIgnoreLayoutShiftHover,
  type HoverExpandSnapshot,
  type SubscriptionConnectKey,
  type SubscriptionConnectStatus,
} from '../utils/subscriptionConnectState';
import type { UserProviderConfigV2, CommonProviders, AddedProvider, AddedModel, ProviderId, Provider } from '../utils/providers';

/** Stable hook for the ChatGPT card's model list so refreshes can diff rows in place. */
const CODEX_MODEL_LIST_ID = 'codex-model-list';

const SUBSCRIPTION_BUTTON_META: Record<
  SubscriptionConnectKey,
  {
    buttonId: string;
    iconId: string;
    labelId: string;
    connectL10nId: 'model-dialog-connect-chatgpt' | 'model-dialog-connect-agy' | 'model-dialog-connect-claude-code';
    displayName: string;
  }
> = {
  codex: {
    buttonId: 'connect-chatgpt-button',
    iconId: 'connect-chatgpt-icon',
    labelId: 'connect-chatgpt-label',
    connectL10nId: 'model-dialog-connect-chatgpt',
    displayName: 'ChatGPT',
  },
  agy: {
    buttonId: 'connect-agy-button',
    iconId: 'connect-agy-icon',
    labelId: 'connect-agy-label',
    connectL10nId: 'model-dialog-connect-agy',
    displayName: 'Antigravity',
  },
  'claude-code': {
    buttonId: 'connect-claude-code-button',
    iconId: 'connect-claude-code-icon',
    labelId: 'connect-claude-code-label',
    connectL10nId: 'model-dialog-connect-claude-code',
    displayName: 'Claude Code',
  },
};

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

function buildModelRows(v2: UserProviderConfigV2, providerId: string): { id: string; name: string; enabled: boolean }[] {
  return (v2.addedModels ?? []).filter((m) => m.providerId === providerId).map((m) => ({ id: m.id, name: m.name, enabled: m.enabled }));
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

class ModelDialogV2 implements ManagedModelDialog<Window> {
  private readonly doc: Document;
  private readonly root: HTMLElement | null;
  private readonly overlay: HTMLElement | null;
  private readonly addProviderButton: HTMLElement | null;
  private readonly toggleProviderCardsButton: HTMLButtonElement | null;
  private readonly searchInput: HTMLInputElement | null;
  private readonly providerList: HTMLElement | null;
  private readonly customButtonContainer: HTMLElement | null;
  private readonly modelOverlay: HTMLElement | null;
  private readonly modelSearchInput: HTMLInputElement | null;
  private readonly modelList: HTMLElement | null;
  private liveFetchPromise: Promise<void> | null = null;
  private interacting = false;
  private ready = false;
  private saved = false;
  private discarded = false;
  private codexOperation?: AbortController;
  private codexSettings?: ReturnType<typeof createSubscriptionRuntimeSettings>;
  private showCodexSetup = false;
  private subscriptionStates: Record<SubscriptionConnectKey, SubscriptionConnectStatus> = {
    codex: { connected: false, busy: false },
    agy: { connected: false, busy: false },
    'claude-code': { connected: false, busy: false },
  };
  private expandedSubscription: SubscriptionConnectKey = 'codex';
  private subscriptionExpandedByUser = false;
  private lastHoverExpand?: HoverExpandSnapshot;

  // Pinned to top when search is empty (order = display order)
  private static readonly PINNED_ORDER = ['openai', 'google', 'anthropic', 'alibaba-cn', 'deepseek', 'moonshotai-cn', 'xai', 'zhipuai'];
  private static readonly PINNED_SET = new Set(ModelDialogV2.PINNED_ORDER);

  private static readonly SELECT_ITEM_CLASS =
    'flex w-full items-center gap-3 px-4 py-1.5 text-left text-sm text-zinc-700 transition-colors duration-300 hover:duration-150 ease-in hover:ease-out motion-reduce:duration-0 hover:bg-rose-400 hover:text-white dark:text-zinc-200';

  constructor(private readonly win: Window) {
    this.doc = win.document;
    this.root = this.doc.querySelector('#root');
    this.overlay = this.doc.querySelector('#add-provider-overlay');
    this.addProviderButton = this.doc.querySelector('#add-provider-button');
    this.toggleProviderCardsButton = this.doc.querySelector('#toggle-provider-cards');
    this.searchInput = this.doc.querySelector('#provider-search-input');
    this.providerList = this.doc.querySelector('#add-provider-list');
    this.customButtonContainer = this.doc.querySelector('#add-provider-custom');
    this.modelOverlay = this.doc.querySelector('#model-select-overlay');
    this.modelSearchInput = this.doc.querySelector('#model-search-input');
    this.modelList = this.doc.querySelector('#model-select-list');
  }

  get window(): Window {
    return this.win;
  }

  isReady(): boolean {
    return this.ready;
  }

  hasSaved(): boolean {
    return this.saved;
  }

  isDiscarded(): boolean {
    return this.discarded;
  }

  markDiscarded(): void {
    this.discarded = true;
  }

  async saveForShutdown(): Promise<void> {
    await this.saveSettings();
  }

  private setBodyScrollLock(lock: boolean) {
    this.doc.body.style.overflow = lock ? 'hidden' : '';
  }

  async init() {
    modelDialogLifecycle.register(this);
    if (!isAddonAlive() || !isWindowAlive(this.win) || modelDialogLifecycle.isShuttingDown) {
      this.discarded = true;
      modelDialogLifecycle.unregister(this);
      return;
    }

    await ensureCommonProviders();

    if (!isAddonAlive() || !isWindowAlive(this.win) || this.discarded || modelDialogLifecycle.isShuttingDown) {
      this.discarded = true;
      modelDialogLifecycle.unregister(this);
      return;
    }

    if (!(this.root && this.addProviderButton && this.overlay && this.searchInput && this.providerList)) {
      this.discarded = true;
      modelDialogLifecycle.unregister(this);
      return;
    }

    if (this.searchInput) {
      this.searchInput.placeholder = getString('model-dialog-search-providers');
    }
    if (this.modelSearchInput) {
      this.modelSearchInput.placeholder = getString('model-dialog-search-models');
    }

    const v2 = addon.data.userProviderConfigV2!;
    ztoolkit.log('[ModelDialogV2.init] v2 state:', {
      providers: Object.keys(v2.addedProviders),
      models: v2.addedModels.length,
      envKeys: Object.keys(v2.env),
    });

    // 先渲染 UI（使用本地数据）
    this.bindPopupShowHide();
    this.renderProviders();
    this.addCards();
    this.bindSubscriptionConnect();
    this.toggleProviderCardsButton?.addEventListener('click', () => this.toggleProviderCards());
    this.updateProviderCardsToggle();
    const refreshCodex = () => {
      this.renderCodexCard();
      if (this.codexSettings) this.codexSettings.status.textContent = [codexRuntime.status, ...codexRuntime.diagnostics].join('\n');
      void publishModels().catch(() => undefined);
    };
    codexSettingsListeners.add(refreshCodex);
    codexRuntime.listeners.add(refreshCodex);
    this.win.addEventListener('unload', () => {
      codexSettingsListeners.delete(refreshCodex);
      codexRuntime.listeners.delete(refreshCodex);
    });

    if (v2.addedProviders[CODEX_PROVIDER_ID]) void this.runCodexConnection(() => codexRuntime.connect(), false);

    // 后台获取在线数据，完成后刷新 provider 列表
    this.liveFetchPromise = fetchLiveProviders()
      .then((live) => {
        addon.data.liveProviders = live;
        ztoolkit.log('[ModelDialogV2] Live providers loaded:', Object.keys(live).length);
      })
      .catch((e) => {
        ztoolkit.log('[ModelDialogV2] Live fetch failed, using local:', e);
        addon.data.liveProviders = undefined;
      });

    this.ready = true;

    this.win.addEventListener('unload', async () => {
      modelDialogLifecycle.unregister(this);
      if (modelDialogLifecycle.canSaveOnUnload(this, isAddonAlive())) {
        await this.saveSettings();
      }
      try {
        this.win.arguments?.[0]?.onWindowClosed?.();
      } catch {
        /* ignore during shutdown */
      }
    });
  }

  /** 确保在线数据加载完成（用户交互前调用） */
  private async ensureLiveData(): Promise<void> {
    if (this.liveFetchPromise) {
      await this.liveFetchPromise;
      this.liveFetchPromise = null;
    }
  }

  // ---- Card rendering ----

  private getProviderCards(): HTMLElement[] {
    return Array.from(this.root?.querySelectorAll<HTMLElement>('#provider-block > .provider-card:not([hidden])') ?? []);
  }

  private updateProviderCardsToggle() {
    const button = this.toggleProviderCardsButton;
    if (!button) return;

    const cards = this.getProviderCards();
    const allCollapsed = cards.length > 0 && cards.every((card) => card.dataset.collapsed === 'true');
    const label = getString(allCollapsed ? 'model-dialog-expand-cards' : 'model-dialog-collapse-cards');
    button.textContent = label;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.disabled = cards.length === 0;
  }

  private toggleProviderCards() {
    const cards = this.getProviderCards();
    if (cards.length === 0) return;

    const allCollapsed = cards.every((card) => card.dataset.collapsed === 'true');
    const shouldCollapse = !allCollapsed;
    cards.forEach((card) => {
      const collapsed = card.dataset.collapsed === 'true';
      if (collapsed !== shouldCollapse) {
        (card.querySelector('.provider-card-collapse') as HTMLButtonElement | null)?.click();
      }
    });
    this.updateProviderCardsToggle();
  }

  private addCards() {
    const container = this.root?.querySelector('#provider-block');
    if (!container) return;

    const v2 = addon.data.userProviderConfigV2!;
    const updateClaudeHeader = () => {
      const card = this.doc.getElementById('claude-code-provider-card');
      const details = card?.querySelector(`.${CLAUDE_CODE_HEAD_DETAILS_CLASS}`);
      if (!details) return;
      const next = ztoolkit.UI.createElement(
        this.doc,
        'div',
        claudeCodeHeadDetailsBlock(!!addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID])
      );
      if (next.textContent !== details.textContent) details.replaceWith(next);
    };
    const claude = this.createSubscriptionCard(
      CLAUDE_CODE_PROVIDER_ID,
      'Claude Code',
      createClaudeCodeSettings(
        this.doc,
        this.win,
        () => {
          const card = this.doc.getElementById('claude-code-provider-card');
          if (card) card.hidden = true;
          this.updateProviderCardsToggle();
          this.doc.getElementById('connect-claude-code-button')?.focus();
        },
        updateClaudeHeader,
        (state) => this.updateSubscriptionConnectButton('claude-code', state.connected, state.busy)
      ),
      [claudeCodeHeadDetailsBlock(!!v2.addedProviders[CLAUDE_CODE_PROVIDER_ID])]
    );
    claude.id = 'claude-code-provider-card';
    claude.hidden = !v2.addedProviders[CLAUDE_CODE_PROVIDER_ID];
    const updateAgyHeader = () => {
      const card = this.doc.getElementById('agy-provider-card');
      const details = card?.querySelector(`.${AGY_HEAD_DETAILS_CLASS}`);
      if (!details) return;
      const next = ztoolkit.UI.createElement(
        this.doc,
        'div',
        agyHeadDetailsBlock(!!addon.data.userProviderConfigV2?.addedProviders[AGY_PROVIDER_ID])
      );
      if (next.textContent !== details.textContent) details.replaceWith(next);
    };
    const agy = this.createSubscriptionCard(
      AGY_PROVIDER_ID,
      getString('subscription-agy-card-title'),
      createAgySettings(
        this.doc,
        this.win,
        () => {
          const card = this.doc.getElementById('agy-provider-card');
          if (card) card.hidden = true;
          this.updateProviderCardsToggle();
          this.doc.getElementById('connect-agy-button')?.focus();
        },
        updateAgyHeader,
        (state) => this.updateSubscriptionConnectButton('agy', state.connected, state.busy)
      ),
      [agyHeadDetailsBlock(!!v2.addedProviders[AGY_PROVIDER_ID])]
    );
    agy.id = 'agy-provider-card';
    agy.hidden = !v2.addedProviders[AGY_PROVIDER_ID];
    container.append(this.createCodexCard(), claude, agy);
    for (const providerId of Object.keys(v2.addedProviders)) {
      if (providerId === CODEX_PROVIDER_ID || providerId === CLAUDE_CODE_PROVIDER_ID || providerId === AGY_PROVIDER_ID) continue;
      this.createAndAppendCard(providerId, container as HTMLElement);
    }
    this.renderCodexCard();
  }

  private syncSubscriptionLabelWidth(key: SubscriptionConnectKey) {
    const label = this.doc.getElementById(SUBSCRIPTION_BUTTON_META[key].labelId);
    if (!label) return;
    const connected = this.subscriptionStates[key].connected;
    const activeLabel = label.querySelector<HTMLElement>(`[data-connect-label="${connected ? 'connected' : 'disconnected'}"]`);
    if (!activeLabel) return;
    const labelWidth = activeLabel.getBoundingClientRect().width;
    if (labelWidth > 0) label.style.width = `${Math.ceil(labelWidth)}px`;
  }

  private setExpandedSubscription(target: SubscriptionConnectKey, byUser: boolean) {
    if (byUser) this.subscriptionExpandedByUser = true;
    this.expandedSubscription = target;
    this.syncSubscriptionLabelWidth(target);
    for (const key of SUBSCRIPTION_CONNECT_ORDER) {
      const button = this.doc.getElementById(SUBSCRIPTION_BUTTON_META[key].buttonId);
      if (button) button.dataset.expanded = String(key === target);
    }
  }

  private bindSubscriptionConnect() {
    const iconMarkups: Record<SubscriptionConnectKey, string> = {
      codex: getModelIconPath('gpt'),
      agy: getModelIconPath('antigravity'),
      'claude-code': getModelIconPath('claude'),
    };

    for (const key of SUBSCRIPTION_CONNECT_ORDER) {
      const meta = SUBSCRIPTION_BUTTON_META[key];
      const button = this.doc.getElementById(meta.buttonId) as HTMLButtonElement | null;
      const iconHost = this.doc.getElementById(meta.iconId);
      if (iconHost && iconHost.childElementCount === 0) {
        ztoolkit.UI.appendElement(IconView({ iconMarkup: iconMarkups[key], sizeRem: 1 }), iconHost);
      }
      if (!button) continue;
      button.addEventListener('mouseenter', (event) => {
        if (this.expandedSubscription === key) return;
        const now = this.win.performance?.now?.() ?? Date.now();
        if (shouldIgnoreLayoutShiftHover(this.lastHoverExpand, event, now)) return;
        this.lastHoverExpand = { expandedAt: now, x: event.clientX, y: event.clientY };
        this.setExpandedSubscription(key, true);
      });
      button.addEventListener('focus', () => {
        this.setExpandedSubscription(key, true);
      });
    }

    const connectChatgpt = this.doc.getElementById('connect-chatgpt-button')!;
    connectChatgpt.addEventListener('click', () => {
      if (this.subscriptionStates.codex.connected || this.subscriptionStates.codex.busy) return;
      this.setExpandedSubscription('codex', true);
      this.showCodexSetup = true;
      this.renderCodexCard();
      const card = this.doc.getElementById('codex-provider-card')!;
      if (card.dataset.collapsed === 'true') card.querySelector<HTMLButtonElement>('.provider-card-collapse')?.click();
      void this.runCodexConnection((signal) => codexRuntime.connectAccount(signal));
    });

    const connectAgy = this.doc.getElementById('connect-agy-button')!;
    connectAgy.addEventListener('click', () => {
      if (this.subscriptionStates.agy.connected || this.subscriptionStates.agy.busy) return;
      this.setExpandedSubscription('agy', true);
      const card = this.doc.getElementById('agy-provider-card')!;
      card.hidden = false;
      if (card.dataset.collapsed === 'true') card.querySelector<HTMLButtonElement>('.provider-card-collapse')?.click();
      this.updateProviderCardsToggle();
      if (!addon.data.userProviderConfigV2?.addedProviders[AGY_PROVIDER_ID]) card.querySelector<HTMLButtonElement>('#agy-check-login')?.click();
    });

    const connectClaude = this.doc.getElementById('connect-claude-code-button')!;
    connectClaude.addEventListener('click', () => {
      if (this.subscriptionStates['claude-code'].connected || this.subscriptionStates['claude-code'].busy) return;
      this.setExpandedSubscription('claude-code', true);
      const card = this.doc.getElementById('claude-code-provider-card')!;
      card.hidden = false;
      if (card.dataset.collapsed === 'true') card.querySelector<HTMLButtonElement>('.provider-card-collapse')?.click();
      this.updateProviderCardsToggle();
      if (!addon.data.userProviderConfigV2?.addedProviders[CLAUDE_CODE_PROVIDER_ID])
        card.querySelector<HTMLButtonElement>('#claude-code-check-login')?.click();
    });

    const v2 = addon.data.userProviderConfigV2;
    this.updateSubscriptionConnectButton('codex', !!codexRuntime.accountKey, !!this.codexOperation || codexRuntime.loginPending);
    this.updateSubscriptionConnectButton('agy', !!v2?.addedProviders[AGY_PROVIDER_ID], this.subscriptionStates.agy.busy);
    this.updateSubscriptionConnectButton('claude-code', !!v2?.addedProviders[CLAUDE_CODE_PROVIDER_ID], this.subscriptionStates['claude-code'].busy);
    this.setExpandedSubscription(resolveInitialExpandedSubscription(this.subscriptionStates), false);
    const l10nReady = (this.doc as Document & { l10n?: { ready?: Promise<unknown> } }).l10n?.ready;
    if (l10nReady) {
      void l10nReady.then(() => {
        if (!isWindowAlive(this.win)) return;
        for (const key of SUBSCRIPTION_CONNECT_ORDER) this.syncSubscriptionLabelWidth(key);
      });
    }
  }

  private createCodexConnectionPanel(): HTMLElement {
    const settings = createSubscriptionRuntimeSettings(this.doc, this.win, {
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
      if (!signal.aborted) {
        failed = true;
        if (this.codexSettings) this.codexSettings.status.textContent = (error as Error).message;
      }
    } finally {
      await stopping;
      this.codexOperation = undefined;
      this.renderCodexCard();
      if (failed && revealOnError) {
        if (this.codexSettings) this.codexSettings.panel.open = true;
        const card = this.doc.getElementById('codex-provider-card');
        if (card?.dataset.collapsed === 'true') card.querySelector<HTMLButtonElement>('.provider-card-collapse')?.click();
      }
    }
  }

  private createSubscriptionCard(providerId: string, providerName: string, content: Node, headerDetails?: ProviderCardV2Props['headerDetails']) {
    const card = ProviderCard({
      providerId,
      providerName,
      titleClassList: ['text-sm', 'font-semibold', 'text-zinc-700', 'dark:text-zinc-200'],
      headerDetails,
      iconUrl: resolveProviderIcon(providerId),
      envKeys: [],
      envValues: {},
      isCustom: false,
      models: [],
      doc: this.doc,
      content,
      defaultCollapsed: true,
      onCollapseChange: () => this.updateProviderCardsToggle(),
    }) as HTMLElement;
    card.dataset.subscription = providerId;
    return card;
  }

  private createCodexCard(): HTMLElement {
    const content = this.doc.createElement('div');
    content.className = 'flex flex-col gap-3 px-4 py-3 text-sm';

    const loginStatus = this.doc.createElement('div');
    loginStatus.id = 'codex-login-wait';
    loginStatus.className = 'flex flex-wrap items-center gap-2 text-zinc-600 dark:text-zinc-300';
    const waiting = this.doc.createElement('span');
    waiting.setAttribute('role', 'status');
    waiting.textContent = getString('codex-login-waiting');
    loginStatus.append(waiting);

    const models = this.doc.createElement('section');
    models.id = 'codex-connected-settings';
    models.className = 'flex flex-col gap-2';
    const title = this.doc.createElement('h3');
    title.className = 'text-xs font-semibold text-zinc-600 dark:text-zinc-300';
    title.textContent = getString('codex-models-label');
    const list = this.doc.createElement('div');
    list.id = CODEX_MODEL_LIST_ID;
    list.className = 'model-card-list flex flex-col gap-2';
    const refresh = ztoolkit.UI.createElement(
      this.doc,
      'button',
      InlineButton({
        label: getString('codex-refresh-models'),
        iconMarkup: Icons.Redo,
        onClicked: () => void this.runCodexConnection(() => codexRuntime.refreshAccount()),
      })
    );
    refresh.id = 'codex-refresh-models';
    list.append(refresh);
    models.append(title, list);

    content.append(loginStatus, models, this.createCodexConnectionPanel());
    const card = this.createSubscriptionCard(CODEX_PROVIDER_ID, getString('codex-card-title'), content, [this.codexHeadDetails()]);
    card.id = 'codex-provider-card';
    return card;
  }

  private codexHeadDetails(accountKey?: string) {
    if (accountKey) return codexHeadDetailsBlock(accountKey, codexRuntime.account?.planType, codexRuntime.info?.version || 'Codex');
    return {
      tag: 'div',
      classList: [CODEX_HEAD_DETAILS_CLASS, 'text-xs', 'text-zinc-600', 'dark:text-zinc-300'],
      properties: { textContent: getString('codex-status-not-logged-in') },
    };
  }

  private updateSubscriptionConnectButton(key: SubscriptionConnectKey, connected: boolean, busy: boolean) {
    this.subscriptionStates[key] = { connected, busy };
    const meta = SUBSCRIPTION_BUTTON_META[key];
    const button = this.doc.getElementById(meta.buttonId) as HTMLButtonElement | null;
    const label = this.doc.getElementById(meta.labelId);
    const disconnectedLabel = label?.querySelector('[data-connect-label="disconnected"]');
    const connectedLabel = label?.querySelector('[data-connect-label="connected"]');
    label?.setAttribute('data-state', connected ? 'connected' : 'disconnected');
    disconnectedLabel?.setAttribute('aria-hidden', String(connected));
    connectedLabel?.setAttribute('aria-hidden', String(!connected));
    this.syncSubscriptionLabelWidth(key);
    if (button) {
      button.dataset.connected = String(connected);
      button.setAttribute(
        'aria-label',
        connected ? `${meta.displayName} - ${getString('model-dialog-chatgpt-connected')}` : getString(meta.connectL10nId)
      );
      button.setAttribute('aria-disabled', String(busy || connected));
      button.setAttribute('aria-busy', String(busy));
    }
    if (!this.subscriptionExpandedByUser) {
      this.setExpandedSubscription(resolveInitialExpandedSubscription(this.subscriptionStates), false);
    }
  }

  private renderCodexCard() {
    const card = this.doc.getElementById('codex-provider-card');
    if (!card) return;
    const accountKey = codexRuntime.accountKey;
    const busy = !!this.codexOperation || codexRuntime.loginPending;
    card.hidden = !accountKey && !this.showCodexSetup;
    this.updateSubscriptionConnectButton('codex', !!accountKey, busy);
    this.updateProviderCardsToggle();
    this.codexSettings?.setState(!!accountKey, busy);
    card.querySelector<HTMLElement>('#codex-login-wait')!.hidden = !codexRuntime.loginPending;
    card.querySelector<HTMLElement>('#codex-connected-settings')!.hidden = !accountKey;
    const details = card.querySelector(`.${CODEX_HEAD_DETAILS_CLASS}`)!;
    const next = ztoolkit.UI.createElement(this.doc, 'div', this.codexHeadDetails(accountKey));
    if (next.textContent !== details.textContent) details.replaceWith(next);
    const v2 = addon.data.userProviderConfigV2;
    if (v2) this.syncCodexCard(card, v2, !!accountKey, busy);
  }

  private createCodexModelRow(model: AddedModel, v2: UserProviderConfigV2) {
    return CardModelRow({
      doc: this.doc,
      data: model,
      iconMarkup: getModelIconPath('gpt'),
      removable: false,
      onEnabledChange: (enabled) => {
        // publishModels() replaces addedModels, so resolve the live entry instead of the captured object.
        const current = addon.data.userProviderConfigV2 ?? v2;
        const target = current.addedModels.find((item) => item.providerId === CODEX_PROVIDER_ID && item.id === model.id);
        if (target) target.enabled = enabled;
        else model.enabled = enabled;
        void saveV2Config(current);
      },
    });
  }

  /** Diff the mounted rows against the published models: only added, removed or renamed models touch the DOM. */
  private syncCodexCard(card: HTMLElement, v2: UserProviderConfigV2, connected: boolean, busy: boolean) {
    const refresh = card.querySelector<HTMLButtonElement>('#codex-refresh-models')!;
    refresh.disabled = busy;
    const list = card.querySelector<HTMLElement>(`#${CODEX_MODEL_LIST_ID}`)!;
    if (connected) renderAppsPanel(list);
    else list.querySelector('[data-codex-apps]')?.remove();
    const models = connected ? v2.addedModels.filter((model) => model.providerId === CODEX_PROVIDER_ID) : [];
    const rows = new Map<string, HTMLElement>();
    list.querySelectorAll<HTMLElement>(':scope > [data-model-id]').forEach((row) => rows.set(row.dataset.modelId ?? '', row));
    const wanted = new Set(models.map((model) => model.id));
    for (const [id, row] of rows) {
      if (wanted.has(id)) continue;
      row.remove();
      rows.delete(id);
    }
    for (const model of models) {
      const row = rows.get(model.id);
      if (!row) {
        rows.set(model.id, this.createCodexModelRow(model, v2) as HTMLElement);
        continue;
      }
      // Keep the mounted row (and its checkbox state); only the displayed name can change.
      setCardModelName(row, model.name);
    }
    // Reapply the published order, moving only the rows that are actually out of place.
    let anchor: Node | null = refresh;
    for (let i = models.length - 1; i >= 0; i--) {
      const row = rows.get(models[i].id);
      if (!row) continue;
      if (row.parentElement !== list || row.nextElementSibling !== anchor) list.insertBefore(row, anchor);
      anchor = row;
    }
  }

  private createAndAppendCard(providerId: string, container?: HTMLElement) {
    const target = container ?? this.root?.querySelector('#provider-block');
    if (!target) return;

    const v2 = addon.data.userProviderConfigV2!;
    const cp = this.getActiveProviders();
    const commonProvider = cp?.[providerId];
    const addedProvider = v2.addedProviders[providerId];
    const envKeys = filterGoogleEnvKeys(providerId, addedProvider?.env ?? commonProvider?.env ?? []);
    const envValues = migrateGoogleEnvValues(providerId, v2.env[providerId] ?? {});
    const isCustom = !commonProvider;

    ztoolkit.log('[ModelDialogV2] createAndAppendCard:', {
      providerId,
      isCustom,
      envKeys,
      models: buildModelRows(v2, providerId).length,
    });

    const card = ProviderCard({
      providerId,
      providerName: addedProvider?.name ?? commonProvider?.name ?? providerId,
      iconUrl: resolveProviderIcon(providerId),
      baseUrl: addedProvider?.api ?? commonProvider?.api,
      envKeys,
      envValues,
      isCustom,
      models: buildModelRows(v2, providerId),
      doc: this.doc,
      onAddModel: (cb: (id: string, name: string) => void) => {
        this.openModelSelect(providerId, cb);
      },
      onCollapseChange: () => this.updateProviderCardsToggle(),
      onDelete: () => {
        this.renderProviders();
        this.updateProviderCardsToggle();
      },
    });

    target.appendChild(card);
    this.updateProviderCardsToggle();
  }

  // ---- Add Provider popup ----

  private getExistingProviderIds(): Set<string> {
    const ids = new Set<string>();
    this.root?.querySelectorAll('.provider-card').forEach((card) => ids.add(cardDataMap.get(card)!().providerId ?? ''));
    return ids;
  }

  private getActiveProviders(): CommonProviders {
    return addon.data.liveProviders ?? addon.data.commonProviders!;
  }

  private getAvailableProviders(): Array<[string, Provider]> {
    const providers = this.getActiveProviders();
    if (!providers) return [];
    const existingIds = this.getExistingProviderIds();
    return (Object.entries(providers) as [string, Provider][])
      .filter(([id]) => !existingIds.has(id))
      .sort(([, a], [, b]) => a.name.localeCompare(b.name));
  }

  private refreshProviderList(query: string = '') {
    if (!this.providerList || !this.customButtonContainer) return;

    const available = this.getAvailableProviders();

    this.providerList.replaceChildren();

    const q = query.toLowerCase().trim();
    let filtered = available;
    if (q) {
      filtered = available.filter(([, p]) => p.name.toLowerCase().includes(q));
    }

    // Split into pinned and rest; pinned only when no search
    const pinned: typeof filtered = [];
    const rest: typeof filtered = [];
    if (!q) {
      for (const entry of filtered) {
        if (ModelDialogV2.PINNED_SET.has(entry[0])) {
          pinned.push(entry);
        } else {
          rest.push(entry);
        }
      }
      pinned.sort((a, b) => ModelDialogV2.PINNED_ORDER.indexOf(a[0]) - ModelDialogV2.PINNED_ORDER.indexOf(b[0]));
      ztoolkit.log(
        '[ModelDialogV2.refreshProviderList] pinned:',
        pinned.map(([id]) => id),
        'rest:',
        rest.map(([id]) => id)
      );
    } else {
      rest.push(...filtered);
    }

    const appendButton = (providerId: string, name: string) => {
      const btn = this.doc.createElement('button');
      btn.className = ModelDialogV2.SELECT_ITEM_CLASS;
      const img = this.doc.createElement('img');
      img.src = getModelsDevLogoUrl(providerId);
      img.onerror = () => {
        const fallback = resolveProviderIcon(providerId);
        img.src = fallback;
        if (fallback.startsWith('chrome://')) {
          img.classList.remove('provider-icon-img');
        }
      };
      img.className = 'w-4 h-4 shrink-0 provider-icon-img';
      btn.appendChild(img);
      const span = this.doc.createElement('span');
      span.textContent = name;
      btn.appendChild(span);
      btn.addEventListener('click', () => {
        this.hidePopup();
        this.addProviderCard(providerId as ProviderId);
        btn.remove();
      });
      this.providerList!.appendChild(btn);
    };

    for (const [id, p] of pinned) {
      appendButton(id, p.name);
    }
    if (pinned.length > 0 && rest.length > 0) {
      const sep = this.doc.createElement('div');
      sep.className = 'mx-3 my-1 border-t border-gray-100 dark:border-zinc-700';
      this.providerList.appendChild(sep);
    }
    for (const [id, p] of rest) {
      appendButton(id, p.name);
    }
    ztoolkit.log('[ModelDialogV2.refreshProviderList] DOM children:', this.providerList.children.length);

    // Custom provider button at bottom
    this.customButtonContainer.replaceChildren();
    ztoolkit.UI.appendElement(
      ProviderLogoButton({
        text: getString('model-dialog-custom-provider'),
        iconUrl: `chrome://${config.addonRef}/content/icons/favicon.svg`,
        onClick: () => {
          this.hidePopup();
          this.addCustomProviderCard();
        },
      }),
      this.customButtonContainer
    );
  }

  private renderProviders() {
    if (!this.searchInput) return;

    this.refreshProviderList();

    this.searchInput.addEventListener('input', () => {
      this.refreshProviderList(this.searchInput!.value);
    });
  }

  private async addProviderCard(providerId: string) {
    if (this.interacting) return;
    this.interacting = true;
    try {
      await this.ensureLiveData();
      ztoolkit.log('[ModelDialogV2] addProviderCard:', providerId);
      const v2 = addon.data.userProviderConfigV2!;
      const cp = this.getActiveProviders()?.[providerId];
      if (!v2.addedProviders[providerId] && cp) {
        const { models: _, ...rest } = cp;
        rest.env = filterGoogleEnvKeys(providerId, rest.env);
        v2.addedProviders[providerId] = rest as AddedProvider;
      }
      await cacheProviderIcon(providerId);
      this.createAndAppendCard(providerId);
    } finally {
      this.interacting = false;
    }
  }

  private async addCustomProviderCard() {
    if (this.interacting) return;
    this.interacting = true;
    try {
      await this.ensureLiveData();
      const customId = `custom-${crypto.randomUUID().slice(0, 8)}`;
      ztoolkit.log('[ModelDialogV2] addCustomProviderCard:', customId);
      const v2 = addon.data.userProviderConfigV2!;
      v2.addedProviders[customId] = {
        id: customId as ProviderId,
        name: 'Custom Provider',
        env: ['API_KEY'],
      };
      this.createAndAppendCard(customId);
    } finally {
      this.interacting = false;
    }
  }

  // ---- Save ----

  private async saveSettings() {
    if (!this.ready || this.saved || this.discarded || !isAddonAlive()) return;
    const container = this.root?.querySelector('#provider-block');
    if (!container || !container.isConnected) return;

    const v2 = addon.data.userProviderConfigV2;
    if (!v2) return;
    this.saved = true;
    const newEnv: UserProviderConfigV2['env'] = {};
    const newAddedModels: AddedModel[] = [];
    const newAddedProviders: Record<string, AddedProvider> = {};

    const cards = container.querySelectorAll('.provider-card:not([data-subscription])');
    cards.forEach((cardElement) => {
      const getData = cardDataMap.get(cardElement);
      if (!getData) return;
      const cardData = getData();
      const { providerId, envValues: cardEnv, baseUrl, customName, models: cardModels } = cardData;

      // 过滤掉名为空的模型行（getData已做，此处兜底）
      const validModels = cardModels.filter((m) => m.id.trim() !== '');
      const hasNonEmptyEnv = Object.values(cardEnv).some((v) => v.trim() !== '');

      // 全空的 card 不保存
      if (!hasNonEmptyEnv && validModels.length === 0) {
        ztoolkit.log('[ModelDialogV2.saveSettings] Skipping empty card:', providerId);
        return;
      }

      ztoolkit.log('[ModelDialogV2.saveSettings] card:', {
        providerId,
        envKeys: Object.keys(cardEnv),
        models: validModels.map((m) => ({
          id: m.id,
          name: m.name,
          enabled: m.enabled,
        })),
      });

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
        if (existing) {
          const refreshed = findModelMetadata(cm.name, undefined, providerId as ProviderId, this.getActiveProviders());
          const { id: _refreshedId, ...refreshedRest } = refreshed ?? {};
          newAddedModels.push({ ...existing, ...refreshedRest, enabled: cm.enabled });
        } else {
          // New model — search commonProviders for metadata
          const metadata = findModelMetadata(cm.name, undefined, providerId as ProviderId, this.getActiveProviders());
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
            id: metadata?.id ?? cm.name,
            name: metadata?.name ?? cm.name,
            providerId: providerId as ProviderId,
            enabled: cm.enabled,
          });
        }
      }

      // Provider metadata
      const cp = this.getActiveProviders()?.[providerId];
      if (cp) {
        const { models: _, ...rest } = cp;
        rest.env = filterGoogleEnvKeys(providerId, rest.env);
        newAddedProviders[providerId] = rest as AddedProvider;
      } else {
        // Custom provider
        const fallbackName = v2.addedProviders[providerId]?.name ?? providerId;
        newAddedProviders[providerId] = {
          id: providerId as ProviderId,
          name: customName || fallbackName,
          env: ['API_KEY'],
          ...(baseUrl ? { api: baseUrl } : {}),
        };
      }
    });

    // Subscription metadata belongs to its dedicated runtime UI, not API-key cards.
    if (v2.addedProviders[CLAUDE_CODE_PROVIDER_ID]) {
      newAddedProviders[CLAUDE_CODE_PROVIDER_ID] = v2.addedProviders[CLAUDE_CODE_PROVIDER_ID];
      newAddedModels.push(...v2.addedModels.filter((model) => model.providerId === CLAUDE_CODE_PROVIDER_ID));
    }
    if (v2.addedProviders[AGY_PROVIDER_ID]) {
      newAddedProviders[AGY_PROVIDER_ID] = v2.addedProviders[AGY_PROVIDER_ID];
      newAddedModels.push(...v2.addedModels.filter((model) => model.providerId === AGY_PROVIDER_ID));
    }
    if (v2.addedProviders[CODEX_PROVIDER_ID]) {
      newAddedProviders[CODEX_PROVIDER_ID] = v2.addedProviders[CODEX_PROVIDER_ID];
      newAddedModels.push(...v2.addedModels.filter((model) => model.providerId === CODEX_PROVIDER_ID));
    }
    v2.env = newEnv;
    v2.addedModels = newAddedModels;
    v2.addedProviders = newAddedProviders;

    ztoolkit.log('[ModelDialogV2.saveSettings] new addon.data.userProviderConfigV2:', v2);
    await saveV2Config(v2);
  }

  // ---- Popup show/hide ----

  private bindPopupShowHide() {
    // Open on button click
    this.addProviderButton?.addEventListener('click', () => {
      this.showPopup();
    });

    // Close on overlay click (click outside the popup panel)
    this.overlay?.addEventListener('click', (event: Event) => {
      if (event.target === this.overlay) {
        this.hidePopup();
      }
    });

    // Close on Escape key
    this.doc.addEventListener('keydown', (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (this.modelOverlay?.classList.contains('opacity-100')) {
          this.closeModelSelect();
        } else if (this.overlay?.classList.contains('opacity-100')) {
          this.hidePopup();
        }
      }
    });
  }

  private hidePopup() {
    if (this.searchInput) this.searchInput.value = '';
    this.overlay?.classList.remove('opacity-100');
    this.overlay?.classList.add('opacity-0', 'invisible', 'pointer-events-none');
    this.setBodyScrollLock(false);
  }

  private showPopup() {
    this.refreshProviderList();
    this.setBodyScrollLock(true);
    this.overlay?.classList.remove('opacity-0', 'invisible', 'pointer-events-none');
    this.overlay?.classList.add('opacity-100');
    this.searchInput?.focus();
  }

  // ---- Model selection popup ----

  async openModelSelect(providerId: string, onSelect: (modelId: string, modelName: string) => void) {
    if (!this.modelOverlay || !this.modelList || !this.modelSearchInput) return;
    if (this.interacting) return;
    this.interacting = true;
    await this.ensureLiveData();

    const models = this.getActiveProviders()?.[providerId]?.models ?? {};
    const entries = Object.entries(models).sort(([, a], [, b]) => a.name.localeCompare(b.name));

    const renderList = (query: string) => {
      this.modelList!.replaceChildren();
      const q = query.toLowerCase().trim();
      const filtered = q ? entries.filter(([, m]) => m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)) : entries;

      for (const [id, m] of filtered) {
        const btn = this.doc.createElement('button');
        btn.className = ModelDialogV2.SELECT_ITEM_CLASS;

        const iconSlot = this.doc.createElement('span');
        iconSlot.className = 'w-4 h-4 shrink-0 inline-flex items-center justify-center';
        const iconMarkup = getModelIconPath(m.family);
        if (iconMarkup !== ModelIcons.custom) {
          ztoolkit.UI.appendElement(IconView({ iconMarkup }), iconSlot);
        }
        btn.appendChild(iconSlot);

        const span = this.doc.createElement('span');
        span.textContent = m.name;
        btn.appendChild(span);

        btn.addEventListener('click', () => {
          this.closeModelSelect();
          onSelect(id, m.name);
        });
        this.modelList!.appendChild(btn);
      }
    };

    // Replace old event listeners (previous handlers cleared)
    const prevKeyHandler = (this.modelSearchInput as any)._modelSelectKeyHandler;
    const prevInputHandler = (this.modelSearchInput as any)._modelSelectInputHandler;
    if (prevKeyHandler) this.modelSearchInput.removeEventListener('keydown', prevKeyHandler);
    if (prevInputHandler) this.modelSearchInput.removeEventListener('input', prevInputHandler);

    renderList('');

    const inputHandler = () => renderList(this.modelSearchInput!.value);

    const searchHandler = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        const val = this.modelSearchInput!.value.trim();
        if (val) {
          this.closeModelSelect();
          const foundById = models[val];
          if (foundById) {
            onSelect(val, foundById.name);
            return;
          }
          const foundByName = Object.entries(models).find(([, m]) => m.name.toLowerCase() === val.toLowerCase());
          if (foundByName) {
            onSelect(foundByName[0], foundByName[1].name);
            return;
          }
          onSelect(val, val);
        }
        return;
      }
      renderList(this.modelSearchInput!.value);
    };

    this.modelSearchInput.addEventListener('input', inputHandler);
    this.modelSearchInput.addEventListener('keydown', searchHandler);
    (this.modelSearchInput as any)._modelSelectInputHandler = inputHandler;
    (this.modelSearchInput as any)._modelSelectKeyHandler = searchHandler;

    this.modelSearchInput.value = '';

    // Close on overlay click
    this.modelOverlay.onclick = (e: Event) => {
      if (e.target === this.modelOverlay) this.closeModelSelect();
    };

    this.modelOverlay.classList.remove('opacity-0', 'invisible', 'pointer-events-none');
    this.modelOverlay.classList.add('opacity-100');
    this.setBodyScrollLock(true);
    this.modelSearchInput.focus();
  }

  closeModelSelect() {
    this.interacting = false;
    this.modelOverlay?.classList.remove('opacity-100');
    this.modelOverlay?.classList.add('opacity-0', 'invisible', 'pointer-events-none');
    this.setBodyScrollLock(false);
  }
}

export async function onModelDialogLoad(window: Window) {
  registerChatSkinRoot(window.document.documentElement);
  await new ModelDialogV2(window).init();
}
