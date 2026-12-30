import { assert } from 'chai';
import { openDialog, closeModelDialogsForShutdown } from '../../../src/ui/hosts/modelDialog';
import { codexSettingsListeners } from '../../../src/modules/codex/settings';
import { codexRuntime } from '../../../src/modules/codex/runtime';
import { loadV2Config, saveV2Config } from '../../../src/utils/providers';

describe('Svelte model settings in isolated Zotero', function () {
  it('edits and persists provider drafts across close, reopen and plugin shutdown', async function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
    const previous = addon.data.userProviderConfigV2;
    const previousLive = addon.data.liveProviders;
    const previousCommon = addon.data.commonProviders;
    const originalFetch = globalThis.fetch;
    const settingsCount = codexSettingsListeners.size;
    const runtimeCount = codexRuntime.listeners.size;
    const catalog = {
      openai: {
        id: 'openai',
        name: 'OpenAI',
        env: ['OPENAI_API_KEY'],
        models: { old: { id: 'old', name: 'Old model' }, new: { id: 'new', name: 'New model' } },
      },
      google: { id: 'google', name: 'Google', env: ['GOOGLE_GENERATIVE_AI_API_KEY', 'GEMINI_API_KEY'], models: {} },
    };
    let win: Window;
    let closed = 0;
    const wait = async (predicate: () => unknown, label: string) => {
      for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await Zotero.Promise.delay(25);
      }
      assert.fail(label);
    };
    const show = async () => {
      await openDialog(() => closed++);
      await wait(() => {
        for (const candidate of Services.wm.getEnumerator(null)) {
          if ((candidate as Window).document?.getElementById('provider-block')) {
            win = candidate as Window;
            return true;
          }
        }
        return false;
      }, 'missing mounted model dialog');
      assert.equal(codexSettingsListeners.size, settingsCount + 1, 'mounted settings listeners');
      assert.equal(codexRuntime.listeners.size, runtimeCount + 1, 'mounted runtime listeners');
    };
    const get = (selector: string) => {
      const el = win.document.querySelector<HTMLElement>(selector);
      assert.isOk(el, selector);
      return el!;
    };
    const click = async (selector: string, expected?: string) => {
      get(selector).click();
      // Opening a picker or adding a card can await the provider catalog or icon.
      if (expected) await wait(() => win.document.querySelector(expected), `missing ${expected} after clicking ${selector}`);
      else await Zotero.Promise.delay(10);
    };
    const input = async (selector: string, value: string) => {
      const node = get(selector) as HTMLInputElement;
      node.value = value;
      node.dispatchEvent(new win.Event('input', { bubbles: true, composed: true }));
      await Zotero.Promise.delay(5);
    };
    const key = async (selector: string, key: string) => {
      get(selector).dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true }));
      await Zotero.Promise.delay(5);
    };
    const original = '[data-provider-id="openai"]';
    const custom = '[data-provider-id^="custom-"]';
    try {
      globalThis.fetch = (async (url: string, init?: RequestInit) =>
        String(url) === 'https://models.dev/api.json'
          ? new Response(JSON.stringify(catalog), { status: 200 })
          : originalFetch(url, init)) as typeof fetch;
      addon.data.liveProviders = undefined;
      addon.data.commonProviders = catalog as any;
      addon.data.userProviderConfigV2 = {
        addedProviders: { openai: { id: 'openai', name: 'OpenAI', env: ['OPENAI_API_KEY'] } },
        env: { openai: { OPENAI_API_KEY: 'fixture-only' } },
        recentUsed: [],
        addedModels: [{ providerId: 'openai', id: 'old', name: 'Old model', enabled: false }],
      } as any;
      await show();
      assert.isUndefined((win! as any).__zaibarUI);
      assert.isUndefined((Zotero.getMainWindow() as any).__zaibarUI);
      assert.isUndefined((win! as any).mountModelDialog);
      assert.isTrue(get(original) instanceof win!.HTMLElement);
      assert.equal(win!.getComputedStyle(get(original)).minWidth, '0px');
      const name = get(original + ' button.model-row-name');
      assert.equal(name.textContent, 'Old model');
      assert.isNull(win.document.querySelector('.model-card-list input[type="text"]'));
      await click(original + ' button.model-row-name', '#model-search-input');
      await input('#model-search-input', 'new');
      await wait(() => get('#model-select-list').children.length === 1, 'expected one filtered model');
      assert.equal(get('#model-select-list button').textContent?.trim(), 'New model');
      await click('#model-select-list button');
      assert.equal(name.textContent, 'New model');
      const checkbox = get(original + ' input[type=checkbox]') as HTMLInputElement;
      assert.isFalse(checkbox.checked);
      assert.include(checkbox.getAttribute('aria-label'), 'New model');
      await click(original + ' .model-card-list > button', '#model-search-input');
      await input('#model-search-input', 'new MODEL');
      await wait(() => get('#model-select-list').children.length === 1, 'match the existing model by name');
      await key('#model-search-input', 'Enter');
      assert.equal(get(original).querySelectorAll('[data-model-id]').length, 1, 'models after duplicate selection');
      await click('#add-provider-button', '#provider-search-input');
      await input('#provider-search-input', 'google');
      await wait(() => get('#add-provider-list').children.length === 1, 'expected one filtered provider');
      assert.equal(get('#add-provider-list button').textContent?.trim(), 'Google');
      await click('#add-provider-list button', '[data-provider-id=google]');
      assert.equal(get('[data-provider-id=google]').querySelectorAll('.env-input').length, 1, 'Google key fields');
      await click('[data-provider-id=google] button:first-child');
      assert.isNull(win.document.querySelector('[data-provider-id=google]'));
      await click('#add-provider-button', '#provider-search-input');
      await key('#provider-search-input', 'Escape');
      assert.isNull(win.document.getElementById('add-provider-overlay'));
      assert.equal(win.document.body.style.overflow, '');
      await click('#add-provider-button', '#provider-search-input');
      await click('#add-provider-custom button', custom);
      await input(custom + ' .custom-name-input', 'Local fixture');
      await input(custom + ' .url-input', 'https://example.org/v1');
      await input(custom + ' .env-input', 'fixture-only');
      await click(custom + ' .model-card-list > button', '#model-search-input');
      await input('#model-search-input', 'local-model');
      await key('#model-search-input', 'Enter');
      assert.equal(get(custom + ' .model-row-name').textContent, 'local-model');
      // Close in the same turn as the final edit. Saving cannot depend on a later DOM flush.
      const last = get(custom + ' .env-input') as HTMLInputElement;
      last.value = 'last-fixture';
      last.dispatchEvent(new win!.Event('input', { bubbles: true }));
      win!.close();
      await wait(() => closed === 1, 'unload callback');
      assert.equal(codexSettingsListeners.size, settingsCount, 'settings listeners after close');
      assert.equal(codexRuntime.listeners.size, runtimeCount, 'runtime listeners after close');
      const saved = await loadV2Config();
      assert.deepInclude(saved?.addedModels[0], { providerId: 'openai', name: 'New model', id: 'new', enabled: false });
      assert.equal(saved?.addedModels[1].id, 'local-model');
      const id = saved!.addedModels[1].providerId;
      assert.equal(saved?.addedProviders[id].api, 'https://example.org/v1');
      assert.equal(saved?.env[id].API_KEY, 'last-fixture');
      addon.data.userProviderConfigV2 = saved!;
      await show();
      assert.equal((get(custom + ' .custom-name-input') as HTMLInputElement).value, 'Local fixture');
      assert.isFalse((get(original + ' input[type=checkbox]') as HTMLInputElement).checked);
      await click(custom + ' .model-card-list > div > button:last-child');
      assert.isNull(win!.document.querySelector(custom + ' [data-model-id]'));
      await click(original + ' input[type=checkbox]');
      await closeModelDialogsForShutdown(false);
      await wait(() => closed === 2, 'shutdown callback');
      const final = await loadV2Config();
      assert.equal(final?.addedModels.length, 1, 'saved models after removing a custom row');
      assert.isTrue(final?.addedModels[0].enabled);
      assert.equal(codexSettingsListeners.size, settingsCount, 'settings listeners after close');
      assert.equal(codexRuntime.listeners.size, runtimeCount, 'runtime listeners after close');
    } finally {
      await closeModelDialogsForShutdown(false);
      globalThis.fetch = originalFetch;
      addon.data.commonProviders = previousCommon;
      addon.data.liveProviders = previousLive;
      addon.data.userProviderConfigV2 = previous;
      if (previous) await saveV2Config(previous);
    }
  });
});
