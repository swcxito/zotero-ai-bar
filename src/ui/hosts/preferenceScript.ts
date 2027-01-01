/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * preferenceScript.ts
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

import { config } from '../../../package.json';
import type { FluentMessageId } from '../../../typings/i10n';
import { getPreferencesUI } from '../../runtime/preferencesRuntime';
import type {
  PromptPreviewData,
  SkinOption,
  SkinPickerData,
  WebDavSyncAction,
  WebDavSyncForm,
  WebDavSyncStatus,
  WebDavSyncView,
} from '../preferences/contract';
import type { View } from '../shared/contract';
import { CHAT_FONT_SIZE_LEVELS, getChatFontSizeValue, normalizeChatFontSizeIndex, refreshChatFontSize } from '../../utils/chatFontSize';
import { ensureSkinStyles, CHAT_SKINS, type ChatSkin, normalizeChatSkin } from '../../utils/chatSkin';
import { getString } from '../../utils/locale';
import { defaultReplyStyleId } from '../../utils/replyStyle';
import { isReplyStylePrompt, normalizeUserPromptType, USER_PROMPT_TYPE_LABEL_KEYS } from '../../utils/userPrompts';
import { getPref, setPref } from '../../utils/prefs';
import type { ProviderId } from '../../utils/providers';
import { saveV2Config } from '../../utils/providers';
import { isWindowAlive } from '../../utils/window';
import { setSeparateTranslationEnabled } from '../../modules/chatWorkspace';
import { openDialog } from './modelDialog';
import { openPromptEditor } from './promptEditor';
import { getWebDavPassword, setWebDavPassword } from '../../modules/webdavCredentials';
import { startWebDavAutoSync, syncWithWebDav, testWebDavConnection } from '../../modules/webdavSync';

const THINKING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh'] as const;
const DEFAULT_WEBDAV_URL = 'https://dav.jianguoyun.com/dav/';
const DEFAULT_REMOTE_FOLDER = 'zotero-ai-bar';

const activeSessions = new Map<Window, () => void>();

function makeId(id: string): string {
  return `#${config.addonRef}-${id}`;
}

function populateSelectorFromV2(selector: HTMLSelectElement, doc: Document, includeEmptyOption: boolean = false) {
  const currentValue = selector.value;
  selector.innerHTML = '';
  if (includeEmptyOption) {
    const opt = doc.createElement('option');
    opt.value = '';
    opt.textContent = getString('pref-translate-model-default');
    selector.appendChild(opt);
  }

  // v2 models: use AddedModel data directly, only enabled
  const addedModels = addon.data.userProviderConfigV2?.addedModels ?? [];
  const addedProviders = addon.data.userProviderConfigV2?.addedProviders ?? {};
  for (const m of addedModels) {
    if (m.enabled === false) continue;
    const provider = addedProviders[m.providerId];
    const providerName = provider?.name ?? m.providerId;
    const opt = doc.createElement('option');
    opt.value = `${m.providerId}::${m.id}`;
    opt.textContent = `${m.name} (${providerName})`;
    selector.appendChild(opt);
  }

  selector.value = currentValue;
}

function setActiveFromCompositeKey(value: string) {
  if (!value) return;
  const sepIdx = value.indexOf('::');
  if (sepIdx < 0) return;
  const providerId = value.slice(0, sepIdx);
  const modelId = value.slice(sepIdx + 2);
  if (addon.data.userProviderConfigV2) {
    addon.data.userProviderConfigV2.active = {
      providerId: providerId as ProviderId,
      modelId,
    };
    saveV2Config(addon.data.userProviderConfigV2);
  }
}

function setInitialSelectorValue(selector: HTMLSelectElement) {
  const active = addon.data.userProviderConfigV2?.active;
  if (active) {
    selector.value = `${active.providerId}::${active.modelId}`;
  }
}

function skinLabel(skin: ChatSkin): string {
  return getString(`pref-chat-skin-${skin}` as FluentMessageId);
}

function readWebDavForm(): WebDavSyncForm {
  return {
    webdavUrl: String(getPref('sync.webdavUrl' as any) ?? DEFAULT_WEBDAV_URL),
    username: String(getPref('sync.username' as any) ?? ''),
    remoteFolder: String(getPref('sync.remoteFolder' as any) ?? DEFAULT_REMOTE_FOLDER),
    password: '',
    autoSync: Boolean(getPref('sync.autoSync' as any) ?? false),
    includeActivity: getPref('sync.includeActivity') !== false,
    includeApiKeys: Boolean(getPref('sync.includeApiKeys' as any) ?? false),
  };
}

function readInitialSyncStatus(): WebDavSyncStatus {
  const lastSyncRaw = String(getPref('sync.lastSyncAt' as any) || '');
  const lastSyncTs = Number(lastSyncRaw);
  if (Number.isFinite(lastSyncTs) && lastSyncTs > 0) {
    return {
      text: getString('pref-sync-status-last', {
        args: { time: new Date(lastSyncTs).toLocaleString() },
      }),
      isError: false,
    };
  }
  return { text: getString('pref-sync-status-idle'), isError: false };
}

function disposePrefsWindow(win: Window) {
  const dispose = activeSessions.get(win);
  if (!dispose) return;
  activeSessions.delete(win);
  dispose();
}

export function disposePrefsScripts() {
  for (const win of Array.from(activeSessions.keys())) {
    disposePrefsWindow(win);
  }
  addon.data.prefs = undefined;
}

export async function registerPrefsScripts(_window: Window) {
  disposePrefsWindow(_window);
  addon.data.prefs = { window: _window };

  const doc = _window.document;
  ensureSkinStyles(doc);
  let disposed = false;
  const cleanups: Array<() => void> = [];
  const on = (target: EventTarget | null | undefined, type: string, listener: EventListener) => {
    if (!target) return;
    target.addEventListener(type, listener);
    cleanups.push(() => target.removeEventListener(type, listener));
  };

  // Native XML controls
  const modelSelector = doc.querySelector(makeId('model-selector')) as HTMLSelectElement | null;
  const modelEditButton = doc.querySelector(makeId('model-edit-button')) as HTMLButtonElement | null;
  const temperatureInput = doc.querySelector(makeId('temperature-input')) as HTMLInputElement | null;
  const temperatureLabel = doc.querySelector(makeId('temperature-value')) as HTMLElement | null;
  const temperatureCheckbox = doc.querySelector(makeId('temperature-enabled')) as HTMLInputElement | null;
  const maxTokensCheckbox = doc.querySelector(makeId('max-tokens-enabled')) as HTMLInputElement | null;
  const maxTokensInput = doc.querySelector(makeId('max-tokens-input')) as HTMLInputElement | null;
  const thinkingInput = doc.querySelector(makeId('default-thinking-effort')) as HTMLInputElement | null;
  const thinkingValue = doc.querySelector(makeId('default-thinking-effort-value')) as HTMLElement | null;
  const chatFontSizeInput = doc.querySelector(makeId('chat-font-size')) as HTMLInputElement | null;
  const chatFontSizeValue = doc.querySelector(makeId('chat-font-size-value')) as HTMLElement | null;
  const translateModelSelector = doc.querySelector(makeId('translate-model-selector')) as HTMLSelectElement | null;
  const useTranslateModelCheckbox = doc.querySelector(makeId('use-translate-model')) as XUL.Checkbox | null;
  const useTranslateModelForWordsCheckbox = doc.querySelector(makeId('use-translate-model-for-words')) as XUL.Checkbox | null;
  const targetLangSelector = doc.querySelector(makeId('translate-target-language')) as HTMLSelectElement | null;
  const promptEditButton = doc.querySelector(makeId('prompt-edit-button')) as HTMLElement | null;
  const separateTranslation = doc.querySelector(makeId('separate-translation-tab')) as HTMLInputElement | null;

  const syncTranslationModelState = (persist: boolean) => {
    if (!useTranslateModelCheckbox || !translateModelSelector) return;
    let useAlternative = !!useTranslateModelCheckbox.checked;
    const hasAlternativeModels = translateModelSelector.options.length > 1;
    if (useAlternative && !hasAlternativeModels) {
      useAlternative = false;
      useTranslateModelCheckbox.checked = false;
      persist = true;
    }
    useTranslateModelCheckbox.disabled = !hasAlternativeModels;
    translateModelSelector.disabled = !useAlternative;
    if (useTranslateModelForWordsCheckbox) useTranslateModelForWordsCheckbox.disabled = !useAlternative;
    if (useAlternative && !translateModelSelector.value && translateModelSelector.options.length > 1) {
      translateModelSelector.selectedIndex = 1;
      setPref('translate.modelId', translateModelSelector.value);
    }
    if (persist) setPref('translate.useAlternativeModel', useAlternative);
  };

  const refreshModelSelectors = () => {
    if (disposed || !isWindowAlive(_window)) return;
    if (modelSelector) {
      populateSelectorFromV2(modelSelector, doc);
      setInitialSelectorValue(modelSelector);
    }
    if (translateModelSelector) {
      populateSelectorFromV2(translateModelSelector, doc, true);
      translateModelSelector.value = getPref('translate.modelId');
      if (useTranslateModelCheckbox) {
        useTranslateModelCheckbox.checked = !!getPref('translate.useAlternativeModel');
        syncTranslationModelState(false);
      }
    }
  };

  const syncTemperatureControls = () => {
    if (temperatureInput && temperatureLabel) {
      const value = Number(getPref('llm.temperature100'));
      temperatureInput.value = String(value);
      temperatureLabel.textContent = (value * 0.01).toFixed(2);
    }
    if (temperatureCheckbox && temperatureInput) {
      const enabled = !!getPref('llm.temperatureEnabled');
      temperatureCheckbox.checked = enabled;
      temperatureInput.disabled = !enabled;
      if (temperatureLabel) temperatureLabel.style.opacity = enabled ? '1' : '0.5';
    }
  };

  const syncMaxTokensControls = () => {
    if (!maxTokensCheckbox || !maxTokensInput) return;
    const enabled = !!getPref('llm.maxTokensEnabled');
    maxTokensCheckbox.checked = enabled;
    maxTokensInput.value = String(getPref('llm.maxTokens'));
    maxTokensInput.disabled = !enabled;
  };

  const syncThinkingControls = () => {
    if (!thinkingInput || !thinkingValue) return;
    const storedEffort = getPref('chat.thinkingEffort');
    const storedIndex = THINKING_EFFORTS.indexOf(storedEffort as (typeof THINKING_EFFORTS)[number]);
    const index = storedIndex >= 0 ? storedIndex : 0;
    const effort = THINKING_EFFORTS[index] ?? 'none';
    thinkingInput.value = String(index);
    thinkingValue.textContent = getString(`thinking-effort-${effort}`);
  };

  const syncFontSizeControls = () => {
    if (!chatFontSizeInput || !chatFontSizeValue) return;
    chatFontSizeInput.min = '0';
    chatFontSizeInput.max = String(CHAT_FONT_SIZE_LEVELS.length - 1);
    chatFontSizeInput.step = '1';
    const index = normalizeChatFontSizeIndex(getPref('chat.fontSize'));
    chatFontSizeInput.value = String(index);
    chatFontSizeValue.textContent = getChatFontSizeValue(index);
  };

  const populateTargetLanguages = async () => {
    if (!targetLangSelector) return;
    const savedValue = getPref('translate.targetLanguage') || targetLangSelector.value;
    while (targetLangSelector.options.length > 1) {
      targetLangSelector.remove(1);
    }
    try {
      ztoolkit.log('[updatePrefsUI] Zotero.Styles.initialized():', Zotero.Styles.initialized());
      if (!Zotero.Styles.initialized()) {
        ztoolkit.log('[updatePrefsUI] Calling Zotero.Styles.init()...');
        await Zotero.Styles.init();
        ztoolkit.log('[updatePrefsUI] Zotero.Styles.init() completed');
      }
      if (disposed || !isWindowAlive(_window)) return;
      const locales = Zotero.Styles.locales as Record<string, string>;
      ztoolkit.log('[updatePrefsUI] Zotero.Styles.locales keys count:', Object.keys(locales).length);
      const zoteroLocale = Zotero.locale || 'en-US';
      const sortedCodes = Object.keys(locales).sort();
      for (const code of sortedCodes) {
        const opt = doc.createElement('option');
        opt.value = code;
        opt.textContent = locales[code];
        targetLangSelector.appendChild(opt);
      }
      const zoteroOpt =
        Array.from(targetLangSelector.options).find((opt) => opt.value === zoteroLocale) ??
        Array.from(targetLangSelector.options).find((opt) => opt.value === zoteroLocale.split('-')[0]);
      if (zoteroOpt && zoteroOpt.index > 1) {
        targetLangSelector.insertBefore(zoteroOpt, targetLangSelector.options[1]);
      }
    } catch (e) {
      ztoolkit.log('[updatePrefsUI] Failed to populate target languages:', e);
    }
    if (!disposed && isWindowAlive(_window)) {
      targetLangSelector.value = savedValue;
    }
  };

  // Svelte custom widgets
  const ui = getPreferencesUI(doc);
  const skinOptions: SkinOption[] = CHAT_SKINS.map((id) => ({ id, label: skinLabel(id) }));

  let skinPickerView: View<SkinPickerData> | undefined;
  const readSkinData = (): SkinPickerData => ({
    id: `${config.addonRef}-chat-skin`,
    labelledBy: `${config.addonRef}-chat-skin-label`,
    name: `${config.addonRef}-chat-skin`,
    selected: normalizeChatSkin(getPref('chat.skin')),
    options: skinOptions,
    select(skin) {
      setPref('chat.skin', normalizeChatSkin(skin));
      refreshSkinPicker();
    },
  });
  const refreshSkinPicker = () => {
    if (!disposed && isWindowAlive(_window)) skinPickerView?.update(readSkinData());
  };
  const skinHost = doc.querySelector(makeId('chat-skin-host')) as HTMLElement | null;
  if (skinHost) {
    skinHost.replaceChildren();
    skinPickerView = ui.skinPicker(skinHost, readSkinData());
    cleanups.push(() => {
      skinPickerView?.destroy();
      skinPickerView = undefined;
    });
    const skinObserver = Zotero.Prefs.registerObserver(`${config.prefsPrefix}.chat.skin`, refreshSkinPicker, true);
    cleanups.push(() => Zotero.Prefs.unregisterObserver(skinObserver));
  }

  let promptPreviewView: View<PromptPreviewData> | undefined;
  const readPromptPreviewData = (): PromptPreviewData => ({
    items: (addon.data.userPrompts ?? []).map((prompt, index) => ({
      id: prompt.id || String(index),
      name: prompt.name,
      type: getString(USER_PROMPT_TYPE_LABEL_KEYS[normalizeUserPromptType(prompt.type)]),
      description: prompt.description || '',
    })),
    nameLabel: getString('pref-prompteditor-name-label'),
    typeLabel: getString('pref-prompteditor-type-label'),
    descriptionLabel: getString('pref-prompteditor-description-label'),
    emptyText: getString('pref-no-custom-prompts'),
  });
  const defaultStyle = doc.querySelector<HTMLSelectElement>(makeId('default-reply-style'));
  on(defaultStyle, 'change', () => setPref('chat.defaultReplyStyle', defaultStyle!.value));
  const refreshPromptPreview = () => {
    if (disposed || !isWindowAlive(_window)) return;
    promptPreviewView?.update(readPromptPreviewData());
    if (!defaultStyle) return;
    while (defaultStyle.options.length > 1) defaultStyle.remove(1);
    for (const prompt of addon.data.userPrompts ?? []) {
      if (!isReplyStylePrompt(prompt)) continue;
      const option = doc.createElement('option');
      option.value = prompt.id;
      option.textContent = prompt.name;
      defaultStyle.appendChild(option);
    }
    defaultStyle.value = defaultReplyStyleId();
  };
  refreshPromptPreview();
  const promptContainer = doc.querySelector(makeId('prompt-table-container')) as HTMLElement | null;
  if (promptContainer) {
    promptContainer.replaceChildren();
    promptPreviewView = ui.promptPreview(promptContainer, readPromptPreviewData());
    cleanups.push(() => {
      promptPreviewView?.destroy();
      promptPreviewView = undefined;
    });
  }

  const refreshAllControls = async () => {
    if (disposed || !isWindowAlive(_window)) return;
    refreshModelSelectors();
    syncTemperatureControls();
    syncMaxTokensControls();
    syncThinkingControls();
    syncFontSizeControls();
    refreshSkinPicker();
    refreshPromptPreview();
    await populateTargetLanguages();
  };

  let webDavSyncView: WebDavSyncView | undefined;
  const syncHost = doc.querySelector(makeId('sync-panel')) as HTMLElement | null;
  if (syncHost) {
    syncHost.replaceChildren();
    const commitSyncOverrides = async (form: WebDavSyncForm) => {
      const webdavUrl = form.webdavUrl.trim() || (getPref('sync.webdavUrl' as any) as string) || DEFAULT_WEBDAV_URL;
      const username = form.username.trim();
      const password = form.password;
      const remoteFolder = form.remoteFolder.trim() || (getPref('sync.remoteFolder' as any) as string) || DEFAULT_REMOTE_FOLDER;
      const includeApiKeys = Boolean(form.includeApiKeys);
      setPref('sync.webdavUrl' as any, webdavUrl);
      setPref('sync.username' as any, username);
      await setWebDavPassword(password);
      setPref('sync.remoteFolder' as any, remoteFolder);
      setPref('sync.includeApiKeys' as any, includeApiKeys);
      setPref('sync.includeActivity', form.includeActivity);
      return { webdavUrl, username, password, remoteFolder, includeApiKeys, includeActivity: form.includeActivity };
    };
    webDavSyncView = ui.webDavSync(syncHost, {
      prefix: config.addonRef,
      initial: readWebDavForm(),
      initialStatus: readInitialSyncStatus(),
      labels: {
        webdavUrl: getString('pref-sync-webdav-url'),
        username: getString('pref-sync-username'),
        remoteFolder: getString('pref-sync-remote-folder'),
        password: getString('pref-sync-password'),
        autoSync: getString('pref-sync-auto-sync', 'label'),
        includeActivity: getString('pref-sync-include-activity', 'label'),
        includeApiKeys: getString('pref-sync-include-api-keys', 'label'),
        testConnection: getString('pref-sync-test-connection'),
        syncNow: getString('pref-sync-now'),
        push: getString('pref-sync-push'),
        pull: getString('pref-sync-pull'),
      },
      async loadPassword() {
        try {
          return await getWebDavPassword();
        } catch (error) {
          ztoolkit.log('[webdavSync] Could not load saved password:', error);
          return '';
        }
      },
      saveField(key, value) {
        if (key === 'webdavUrl') setPref('sync.webdavUrl' as any, value);
        else if (key === 'username') setPref('sync.username' as any, value);
        else if (key === 'remoteFolder') setPref('sync.remoteFolder' as any, value);
        else if (key === 'includeActivity') setPref('sync.includeActivity', Boolean(value));
        else if (key === 'includeApiKeys') setPref('sync.includeApiKeys' as any, value);
        else if (key === 'autoSync') {
          setPref('sync.autoSync' as any, value);
          startWebDavAutoSync();
        }
      },
      async savePassword(password) {
        await setWebDavPassword(password);
        startWebDavAutoSync();
      },
      pendingStatus(action: WebDavSyncAction) {
        return getString(action === 'test' ? 'pref-sync-status-testing' : 'pref-sync-status-syncing');
      },
      async runAction(action: WebDavSyncAction, form: WebDavSyncForm) {
        const overrides = await commitSyncOverrides(form);
        if (action === 'test') {
          await testWebDavConnection(overrides);
          startWebDavAutoSync();
          return { status: getString('pref-sync-status-test-ok'), form: overrides };
        }
        const result = await syncWithWebDav(action, overrides);
        await refreshAllControls();
        startWebDavAutoSync();
        const status =
          action === 'push'
            ? getString('pref-sync-status-pushed')
            : getString('pref-sync-status-ok', {
                args: {
                  imported: result.imported,
                  updated: result.updated,
                  deleted: result.deleted,
                },
              });
        return { status, form: overrides };
      },
    });
    cleanups.push(() => {
      webDavSyncView?.destroy();
      webDavSyncView = undefined;
    });
  }

  // Bind one-time listeners on untouched native XML controls
  on(modelSelector, 'change', () => {
    if (modelSelector) setActiveFromCompositeKey(modelSelector.value);
  });
  on(modelEditButton, 'click', () => {
    void openDialog(refreshModelSelectors);
  });
  on(temperatureInput, 'input', () => {
    if (temperatureInput && temperatureLabel) {
      temperatureLabel.textContent = (Number(temperatureInput.value) * 0.01).toFixed(2);
    }
  });
  on(temperatureCheckbox, 'change', () => {
    if (!temperatureCheckbox || !temperatureInput) return;
    temperatureInput.disabled = !temperatureCheckbox.checked;
    if (temperatureLabel) temperatureLabel.style.opacity = temperatureCheckbox.checked ? '1' : '0.5';
  });
  on(maxTokensCheckbox, 'change', () => {
    if (!maxTokensCheckbox || !maxTokensInput) return;
    maxTokensInput.disabled = !maxTokensCheckbox.checked;
    setPref('llm.maxTokensEnabled', maxTokensCheckbox.checked);
  });
  on(maxTokensInput, 'change', () => {
    if (!maxTokensInput) return;
    const value = Number(maxTokensInput.value);
    if (Number.isFinite(value)) setPref('llm.maxTokens', value);
  });
  on(thinkingInput, 'input', () => {
    if (!thinkingInput || !thinkingValue) return;
    const effort = THINKING_EFFORTS[Number(thinkingInput.value)] ?? 'none';
    thinkingValue.textContent = getString(`thinking-effort-${effort}`);
    setPref('chat.thinkingEffort', effort);
  });
  on(chatFontSizeInput, 'input', () => {
    if (!chatFontSizeInput || !chatFontSizeValue) return;
    const index = normalizeChatFontSizeIndex(chatFontSizeInput.value);
    chatFontSizeInput.value = String(index);
    chatFontSizeValue.textContent = getChatFontSizeValue(index);
    setPref('chat.fontSize', index);
    refreshChatFontSize();
  });
  on(translateModelSelector, 'change', () => {
    if (translateModelSelector) setPref('translate.modelId', translateModelSelector.value);
  });
  on(useTranslateModelCheckbox, 'command', () => syncTranslationModelState(true));
  on(useTranslateModelCheckbox, 'change', () => syncTranslationModelState(true));
  on(promptEditButton, 'click', () => {
    void openPromptEditor(refreshPromptPreview);
  });
  const syncSeparateTranslation = () => {
    if (separateTranslation) setSeparateTranslationEnabled(!!separateTranslation.checked);
  };
  on(separateTranslation, 'change', syncSeparateTranslation);
  on(separateTranslation, 'command', syncSeparateTranslation);
  on(_window, 'focus', () => {
    refreshModelSelectors();
    refreshSkinPicker();
    refreshPromptPreview();
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    for (const cleanup of cleanups.splice(0).reverse()) {
      try {
        cleanup();
      } catch (error) {
        ztoolkit.log('[preferenceScript] cleanup failed:', error);
      }
    }
    if (addon.data.prefs?.window === _window) addon.data.prefs = undefined;
  };
  const onUnload = () => disposePrefsWindow(_window);
  _window.addEventListener('unload', onUnload, { once: true });
  cleanups.push(() => {
    if (isWindowAlive(_window)) _window.removeEventListener('unload', onUnload);
  });
  activeSessions.set(_window, dispose);

  await refreshAllControls();
}
