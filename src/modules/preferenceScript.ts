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

import { config } from '../../package.json';
import { getPref, setPref } from '../utils/prefs';
import { defaultReplyStyleId, findReplyStyle } from '../utils/replyStyle';
import type { ProviderId } from '../utils/providers';
import { saveV2Config } from '../utils/providers';
import { openDialog } from './modelDialog';
import { openPromptEditor } from './promptEditor';
import { getLocaleID, getString } from '../utils/locale';
import { setSeparateTranslationEnabled } from './chatWorkspace';
import { CHAT_FONT_SIZE_LEVELS, getChatFontSizeValue, normalizeChatFontSizeIndex, refreshChatFontSize } from '../utils/chatFontSize';
import { normalizeChatSkin } from '../utils/chatSkin';
import { getWebDavPassword, setWebDavPassword } from './webdavCredentials';
import { startWebDavAutoSync, syncWithWebDav, testWebDavConnection } from './webdavSync';

export async function registerPrefsScripts(_window: Window) {
  if (!addon.data.prefs) {
    addon.data.prefs = {
      window: _window,
      columns: [],
      rows: [],
    };
  } else {
    addon.data.prefs.window = _window;
  }
  await updatePrefsUI();
  const passwordInput = _window.document.querySelector(makeId('sync-password')) as HTMLInputElement | null;
  if (passwordInput) {
    try {
      passwordInput.value = await getWebDavPassword();
    } catch (error) {
      ztoolkit.log('[webdavSync] Could not load saved password:', error);
    }
  }
  bindPrefEvents();
}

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

function setInitialSelectorValue(selector: HTMLSelectElement, doc: Document) {
  const active = addon.data.userProviderConfigV2?.active;
  if (active) {
    selector.value = `${active.providerId}::${active.modelId}`;
  }
}

const THINKING_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh'] as const;

async function updatePrefsUI() {
  const doc = addon.data.prefs?.window.document;
  if (!doc) return;
  let refreshTranslationModelState: (() => void) | undefined;

  // Model selector
  const modelSelector = doc.querySelector(makeId('model-selector')) as HTMLSelectElement;
  populateSelectorFromV2(modelSelector, doc);
  setInitialSelectorValue(modelSelector, doc);
  modelSelector.addEventListener('change', () => {
    setActiveFromCompositeKey(modelSelector.value);
  });

  const modelEditButton = doc.querySelector(makeId('model-edit-button')) as HTMLButtonElement;
  if (modelEditButton) {
    modelEditButton.addEventListener('click', () => {
      openDialog(() => {
        // Dialog has already updated addon.data.userProviderConfigV2 in memory
        populateSelectorFromV2(modelSelector, doc);
        setInitialSelectorValue(modelSelector, doc);
        if (translateModelSelector) {
          populateSelectorFromV2(translateModelSelector, doc, true);
          translateModelSelector.value = getPref('translate.modelId');
          refreshTranslationModelState?.();
        }
      });
    });
  }

  const temperatureInput = doc.querySelector(makeId('temperature-input')) as HTMLInputElement;
  const temperatureLabel = doc.querySelector(makeId('temperature-value')) as HTMLElement;
  if (temperatureInput && temperatureLabel) {
    bindInputToLabel(temperatureInput, temperatureLabel, getPref('llm.temperature100'), 0.01);
  }

  const temperatureCheckbox = doc.querySelector(makeId('temperature-enabled')) as HTMLInputElement;
  if (temperatureCheckbox && temperatureInput) {
    const syncTemperatureDisabled = () => {
      temperatureInput.disabled = !temperatureCheckbox.checked;
      if (temperatureLabel) {
        temperatureLabel.style.opacity = temperatureCheckbox.checked ? '1' : '0.5';
      }
    };
    temperatureCheckbox.addEventListener('change', syncTemperatureDisabled);
    syncTemperatureDisabled();
  }

  const maxTokensCheckbox = doc.querySelector(makeId('max-tokens-enabled')) as HTMLInputElement;
  const maxTokensInput = doc.querySelector(makeId('max-tokens-input')) as HTMLInputElement;
  if (maxTokensCheckbox && maxTokensInput) {
    maxTokensCheckbox.checked = !!getPref('llm.maxTokensEnabled');
    maxTokensInput.value = String(getPref('llm.maxTokens'));
    const syncMaxTokensDisabled = () => {
      maxTokensInput.disabled = !maxTokensCheckbox.checked;
      setPref('llm.maxTokensEnabled', maxTokensCheckbox.checked);
    };
    maxTokensCheckbox.addEventListener('change', syncMaxTokensDisabled);
    maxTokensInput.addEventListener('change', () => {
      const value = Number(maxTokensInput.value);
      if (Number.isFinite(value)) setPref('llm.maxTokens', value);
    });
    syncMaxTokensDisabled();
  }

  const thinkingInput = doc.querySelector(makeId('default-thinking-effort')) as HTMLInputElement;
  const thinkingValue = doc.querySelector(makeId('default-thinking-effort-value')) as HTMLElement;
  if (thinkingInput && thinkingValue) {
    const storedEffort = getPref('chat.thinkingEffort');
    const storedIndex = THINKING_EFFORTS.indexOf(storedEffort as (typeof THINKING_EFFORTS)[number]);
    thinkingInput.value = String(storedIndex >= 0 ? storedIndex : 0);
    const syncThinkingEffort = (persist: boolean) => {
      const effort = THINKING_EFFORTS[Number(thinkingInput.value)] ?? 'none';
      thinkingValue.textContent = getString(`thinking-effort-${effort}`);
      if (persist) setPref('chat.thinkingEffort', effort);
    };
    thinkingInput.addEventListener('input', () => syncThinkingEffort(true));
    syncThinkingEffort(false);
  }

  const chatFontSizeInput = doc.querySelector(makeId('chat-font-size')) as HTMLInputElement;
  const chatFontSizeValue = doc.querySelector(makeId('chat-font-size-value')) as HTMLElement;
  if (chatFontSizeInput && chatFontSizeValue) {
    const syncChatFontSize = (persist: boolean) => {
      const index = normalizeChatFontSizeIndex(chatFontSizeInput.value);
      chatFontSizeInput.value = String(index);
      chatFontSizeValue.textContent = getChatFontSizeValue(index);
      if (persist) {
        setPref('chat.fontSize', index);
        refreshChatFontSize();
      }
    };
    chatFontSizeInput.min = '0';
    chatFontSizeInput.max = String(CHAT_FONT_SIZE_LEVELS.length - 1);
    chatFontSizeInput.step = '1';
    chatFontSizeInput.value = String(normalizeChatFontSizeIndex(getPref('chat.fontSize')));
    chatFontSizeInput.addEventListener('input', () => syncChatFontSize(true));
    syncChatFontSize(false);
  }

  const chatSkinInputs = Array.from(doc.querySelectorAll<HTMLInputElement>(`${makeId('chat-skin')} input[type="radio"]`));
  if (chatSkinInputs.length) {
    const syncChatSkinOptions = () => {
      const selected = normalizeChatSkin(getPref('chat.skin'));
      for (const input of chatSkinInputs) {
        const active = input.value === selected;
        input.checked = active;
        (input.closest('.zaibar-skin-choice') as HTMLElement).dataset.selected = String(active);
      }
    };
    for (const input of chatSkinInputs) {
      input.addEventListener('change', () => {
        if (!input.checked) return;
        setPref('chat.skin', normalizeChatSkin(input.value));
        syncChatSkinOptions();
      });
    }
    syncChatSkinOptions();
  }

  const translateModelSelector = doc.querySelector(makeId('translate-model-selector')) as HTMLSelectElement;
  if (translateModelSelector) {
    populateSelectorFromV2(translateModelSelector, doc, true);
    translateModelSelector.value = getPref('translate.modelId');
    translateModelSelector.addEventListener('change', () => {
      setPref('translate.modelId', translateModelSelector.value);
    });
  }

  const useTranslateModelCheckbox = doc.querySelector(makeId('use-translate-model')) as XUL.Checkbox;
  const useTranslateModelForWordsCheckbox = doc.querySelector(makeId('use-translate-model-for-words')) as XUL.Checkbox;
  doc.defaultView?.addEventListener('focus', () => {
    populateSelectorFromV2(modelSelector, doc);
    setInitialSelectorValue(modelSelector, doc);
    if (translateModelSelector) {
      populateSelectorFromV2(translateModelSelector, doc, true);
      translateModelSelector.value = getPref('translate.modelId');
    }
  });
  if (useTranslateModelCheckbox && translateModelSelector) {
    const syncTranslationModelState = (persist: boolean) => {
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
    refreshTranslationModelState = () => {
      useTranslateModelCheckbox.checked = !!getPref('translate.useAlternativeModel');
      syncTranslationModelState(false);
    };
    useTranslateModelCheckbox.addEventListener('command', () => syncTranslationModelState(true));
    useTranslateModelCheckbox.addEventListener('change', () => syncTranslationModelState(true));
    refreshTranslationModelState();
  }

  // Populate target language selector from Zotero.Styles.locales
  const targetLangSelector = doc.querySelector(makeId('translate-target-language')) as HTMLSelectElement;
  if (targetLangSelector) {
    const currentValue = targetLangSelector.value;
    // Remove all dynamically-added options except the first ("Follow Zotero Language")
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
      // Move current Zotero locale to second position (right after "Follow Zotero Language")
      const zoteroOpt =
        Array.from(targetLangSelector.options).find((opt) => opt.value === zoteroLocale) ??
        Array.from(targetLangSelector.options).find((opt) => opt.value === zoteroLocale.split('-')[0]);
      if (zoteroOpt && zoteroOpt.index > 1) {
        targetLangSelector.insertBefore(zoteroOpt, targetLangSelector.options[1]);
      }
    } catch (e) {
      ztoolkit.log('[updatePrefsUI] Failed to populate target languages:', e);
    }
    targetLangSelector.value = currentValue;
  }

  renderPromptPreview();
  renderDefaultReplyStyle(doc);
  const promptEditButton = doc.querySelector(makeId('prompt-edit-button'));
  if (promptEditButton) {
    promptEditButton.addEventListener('click', () => {
      openPromptEditor(() => {
        renderPromptPreview();
        renderDefaultReplyStyle(doc);
      });
    });
  }
}

/** Fill the default reply style menu with the custom prompts that have text. */
function renderDefaultReplyStyle(doc: Document) {
  const select = doc.querySelector(makeId('default-reply-style')) as HTMLSelectElement | null;
  if (!select) return;
  while (select.options.length > 1) select.remove(1);
  for (const prompt of addon.data.userPrompts ?? []) {
    if (!findReplyStyle(prompt.id)) continue;
    const option = doc.createElement('option');
    option.value = prompt.id;
    option.textContent = prompt.name;
    select.appendChild(option);
  }
  select.value = defaultReplyStyleId();
  if (!select.dataset.bound) {
    select.dataset.bound = 'true';
    select.addEventListener('change', () => setPref('chat.defaultReplyStyle', select.value));
  }
}

function bindPrefEvents() {
  const doc = addon.data.prefs?.window.document;
  if (!doc) return;
  const separateTranslation = doc.querySelector(makeId('separate-translation-tab')) as HTMLInputElement | null;
  if (separateTranslation) {
    const syncSeparateTranslation = () => {
      setSeparateTranslationEnabled(!!separateTranslation.checked);
    };
    separateTranslation.addEventListener('change', syncSeparateTranslation);
    separateTranslation.addEventListener('command', syncSeparateTranslation);
  }

  const webdavUrlInput = doc.querySelector(makeId('sync-webdav-url')) as HTMLInputElement | null;
  const usernameInput = doc.querySelector(makeId('sync-username')) as HTMLInputElement | null;
  const passwordInput = doc.querySelector(makeId('sync-password')) as HTMLInputElement | null;
  const remoteFolderInput = doc.querySelector(makeId('sync-remote-folder')) as HTMLInputElement | null;
  const autoSyncCheckbox = doc.querySelector(makeId('sync-auto')) as HTMLInputElement | null;
  const includeKeysCheckbox = doc.querySelector(makeId('sync-include-keys')) as HTMLInputElement | null;
  const statusEl = doc.querySelector(makeId('sync-status')) as HTMLElement | null;
  const testBtn = doc.querySelector(makeId('sync-test-btn')) as HTMLButtonElement | null;
  const syncNowBtn = doc.querySelector(makeId('sync-now-btn')) as HTMLButtonElement | null;
  const pushBtn = doc.querySelector(makeId('sync-push-btn')) as HTMLButtonElement | null;
  const pullBtn = doc.querySelector(makeId('sync-pull-btn')) as HTMLButtonElement | null;

  const setStatusText = (text: string, isError = false) => {
    if (!statusEl) return;
    statusEl.removeAttribute('data-l10n-id');
    statusEl.textContent = text;
    statusEl.style.color = isError ? '#dc2626' : '';
  };

  passwordInput?.addEventListener('change', async () => {
    try {
      await setWebDavPassword(passwordInput.value);
      startWebDavAutoSync();
    } catch (error: any) {
      setStatusText(error?.message || String(error), true);
    }
  });

  const lastSyncRaw = String(getPref('sync.lastSyncAt' as any) || '');
  const lastSyncTs = Number(lastSyncRaw);
  if (statusEl && Number.isFinite(lastSyncTs) && lastSyncTs > 0) {
    setStatusText(
      getString('pref-sync-status-last' as any, {
        args: { time: new Date(lastSyncTs).toLocaleString() },
      })
    );
  }

  const readCurrentSyncOverrides = async () => {
    const webdavUrl = webdavUrlInput?.value.trim() || (getPref('sync.webdavUrl' as any) as string) || 'https://dav.jianguoyun.com/dav/';
    const username = usernameInput?.value.trim() ?? (getPref('sync.username' as any) as string) ?? '';
    const password = passwordInput?.value ?? (getPref('sync.password' as any) as string) ?? '';
    const remoteFolder = remoteFolderInput?.value.trim() || (getPref('sync.remoteFolder' as any) as string) || 'zotero-ai-bar';
    const includeApiKeys = includeKeysCheckbox ? !!includeKeysCheckbox.checked : Boolean(getPref('sync.includeApiKeys' as any) ?? false);
    setPref('sync.webdavUrl' as any, webdavUrl);
    setPref('sync.username' as any, username);
    await setWebDavPassword(password);
    setPref('sync.remoteFolder' as any, remoteFolder);
    setPref('sync.includeApiKeys' as any, includeApiKeys);
    return { webdavUrl, username, password, remoteFolder, includeApiKeys };
  };

  if (autoSyncCheckbox) {
    const onAutoSyncChange = () => {
      setPref('sync.autoSync' as any, !!autoSyncCheckbox.checked);
      startWebDavAutoSync();
    };
    autoSyncCheckbox.addEventListener('change', onAutoSyncChange);
    autoSyncCheckbox.addEventListener('command', onAutoSyncChange);
  }

  const setButtonsDisabled = (disabled: boolean) => {
    for (const btn of [testBtn, syncNowBtn, pushBtn, pullBtn]) {
      if (btn) btn.disabled = disabled;
    }
  };

  if (testBtn) {
    testBtn.addEventListener('click', async () => {
      setButtonsDisabled(true);
      setStatusText(getString('pref-sync-status-testing' as any));
      try {
        await testWebDavConnection(await readCurrentSyncOverrides());
        setStatusText(getString('pref-sync-status-test-ok' as any));
        startWebDavAutoSync();
      } catch (err: any) {
        setStatusText(err?.message || String(err), true);
      } finally {
        setButtonsDisabled(false);
      }
    });
  }

  const bindSyncButton = (btn: HTMLButtonElement | null, mode: 'sync' | 'push' | 'pull') => {
    if (!btn) return;
    btn.addEventListener('click', async () => {
      setButtonsDisabled(true);
      setStatusText(getString('pref-sync-status-syncing' as any));
      try {
        const result = await syncWithWebDav(mode, await readCurrentSyncOverrides());
        if (mode === 'push') {
          setStatusText(getString('pref-sync-status-pushed' as any));
        } else {
          setStatusText(
            getString('pref-sync-status-ok' as any, {
              args: {
                imported: result.imported,
                updated: result.updated,
                deleted: result.deleted,
              },
            })
          );
        }
        await updatePrefsUI();
        startWebDavAutoSync();
      } catch (err: any) {
        setStatusText(err?.message || String(err), true);
      } finally {
        setButtonsDisabled(false);
      }
    });
  };

  bindSyncButton(syncNowBtn, 'sync');
  bindSyncButton(pushBtn, 'push');
  bindSyncButton(pullBtn, 'pull');
}

function bindInputToLabel(input: HTMLInputElement, label: HTMLElement, initValue: number, scale: number = 1) {
  input.addEventListener('input', () => {
    label.textContent = (Number(input.value) * scale).toFixed(2);
  });
  label.textContent = (initValue * scale).toFixed(2);
}

async function renderPromptPreview() {
  const renderLock = ztoolkit.getGlobal('Zotero').Promise.defer();
  const prefsWindow = addon.data.prefs?.window;
  if (!prefsWindow) return;
  const doc = prefsWindow.document;
  ztoolkit.log('Rendering prompt preview...');

  const orderLabel = (await (doc as any).l10n?.formatValue?.(getLocaleID('pref-order'))) || getString('pref-order');
  const nameLabel =
    (await (doc as any).l10n?.formatValue?.(getLocaleID('pref-prompteditor-name-label'))) || getString('pref-prompteditor-name-label');
  const descriptionLabel =
    (await (doc as any).l10n?.formatValue?.(getLocaleID('pref-prompteditor-description-label'))) || getString('pref-prompteditor-description-label');

  const columns = [
    {
      dataKey: 'name',
      label: nameLabel,
    },
    {
      dataKey: 'description',
      label: descriptionLabel,
    },
  ];
  const tableHelper = new ztoolkit.VirtualizedTable(prefsWindow)
    .setContainerId(`${config.addonRef}-prompt-table-container`)
    .setProp({
      id: `${config.addonRef}-prompt-table`,
      columns: columns,
      showHeader: true,
      multiSelect: true,
      staticColumns: true,
      disableFontSizeScaling: true,
    })
    .setProp('getRowCount', () => addon.data.userPrompts?.length || 0)
    .setProp('getRowData', (index) => {
      const prompt = addon.data.userPrompts?.at(index);
      return prompt
        ? {
            name: prompt.name,
            description: prompt.description || '',
          }
        : {
            name: 'no data',
            description: 'no data',
          };
    })
    // Render the table.
    .render(-1, () => {
      renderLock.resolve();
    });
  await renderLock.promise;
}
