import { assert } from 'chai';
import { getPreferencesUI } from '../../../src/runtime/preferencesRuntime';
import { CHAT_SKINS } from '../../../src/utils/chatSkin';
import { getString } from '../../../src/utils/locale';
import { clearPref, getPref, setPref } from '../../../src/utils/prefs';

describe('Svelte preferences custom widgets in isolated Zotero', function () {
  const wait = async (predicate: () => unknown, label: string) => {
    for (let i = 0; i < 100; i++) {
      if (predicate()) return;
      await Zotero.Promise.delay(25);
    }
    assert.fail(label);
  };

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
  });

  it('mounts SkinPicker, PromptPreview, and WebDavSync inside the native preferences pane', async function () {
    const originalSkin = getPref('chat.skin');
    const originalSaveActivity = getPref('chat.saveActivity');
    const originalPrompts = addon.data.userPrompts;
    const originalDefault = getPref('chat.defaultReplyStyle');
    const originalSync = {
      webdavUrl: getPref('sync.webdavUrl' as any),
      username: getPref('sync.username' as any),
      remoteFolder: getPref('sync.remoteFolder' as any),
      autoSync: getPref('sync.autoSync' as any),
      includeActivity: getPref('sync.includeActivity'),
      includeApiKeys: getPref('sync.includeApiKeys' as any),
      lastSyncAt: getPref('sync.lastSyncAt' as any),
    };

    const pane = Zotero.PreferencePanes.pluginPanes.find((entry) => entry.pluginID === addon.data.config.addonID);
    assert.isDefined(pane, 'plugin preference pane should be registered');

    setPref('chat.skin', 'rose');
    setPref('sync.lastSyncAt' as any, '');
    addon.data.userPrompts = [];

    let prefWin: Window | null = null;
    try {
      prefWin = Zotero.Utilities.Internal.openPreferences(pane!.id);
      assert.isNotNull(prefWin, 'preferences window should open');

      await wait(
        () =>
          prefWin!.document.getElementById('zaibar-chat-skin') &&
          prefWin!.document.querySelector('#zaibar-prompt-table-container .zaibar-prompt-preview') &&
          prefWin!.document.getElementById('zaibar-sync-test-btn'),
        'preferences Svelte widgets did not mount'
      );

      const doc = prefWin!.document;
      const computed = (el: Element) => prefWin!.getComputedStyle(el);

      // Untouched native XML controls remain intact
      assert.isNotNull(doc.getElementById('zaibar-model-selector'));
      assert.isNotNull(doc.getElementById('zaibar-model-edit-button'));
      assert.isNotNull(doc.getElementById('zaibar-prompt-edit-button'));
      assert.isNotNull(doc.getElementById('zaibar-translate-target-language'));

      const saveActivity = doc.getElementById('zaibar-chat-save-activity') as HTMLInputElement;
      assert.equal(saveActivity.checked, originalSaveActivity);
      saveActivity.click();
      await wait(() => getPref('chat.saveActivity') === !originalSaveActivity, 'activity checkbox did not change the preference');

      // SkinPicker renders all 10 skins with localized labels and syncs both click and external pref changes
      const skinGrid = doc.getElementById('zaibar-chat-skin')!;
      assert.equal(skinGrid.getAttribute('role'), 'radiogroup');
      assert.equal(skinGrid.getAttribute('aria-labelledby'), 'zaibar-chat-skin-label');
      const choices = Array.from(skinGrid.querySelectorAll<HTMLElement>('.zaibar-skin-choice'));
      assert.lengthOf(choices, CHAT_SKINS.length);
      for (const choice of choices) {
        assert.notInclude(choice.textContent || '', 'zaibar-pref-chat-skin-');
      }
      assert.equal(skinGrid.querySelector<HTMLElement>('[data-zaibar-skin="rose"]')?.dataset.selected, 'true');

      const paperInput = skinGrid.querySelector<HTMLInputElement>('input[value="paper"]')!;
      paperInput.click();
      await Zotero.Promise.delay(20);
      assert.equal(getPref('chat.skin'), 'paper');
      assert.equal(skinGrid.querySelector<HTMLElement>('[data-zaibar-skin="paper"]')?.dataset.selected, 'true');
      assert.equal(skinGrid.querySelector<HTMLElement>('[data-zaibar-skin="rose"]')?.dataset.selected, 'false');

      setPref('chat.skin', 'moss');
      await wait(
        () => skinGrid.querySelector<HTMLElement>('[data-zaibar-skin="moss"]')?.dataset.selected === 'true',
        'external skin change did not sync'
      );

      // PromptPreview shows empty state, then updates when userPrompts changes and window focuses
      const promptBox = doc.querySelector<HTMLElement>('#zaibar-prompt-table-container .zaibar-prompt-preview')!;
      assert.include(promptBox.textContent || '', getString('pref-no-custom-prompts'));
      assert.isNull(promptBox.querySelector('table'));
      assert.notEqual(computed(promptBox).borderTopWidth, '0px', 'ui.css should style PromptPreview');

      addon.data.userPrompts = [
        { id: 'p1', name: '摘要提炼', description: '提炼核心结论', prompt: 'Summarize' },
        { id: 'p2', name: '术语解释', description: '解释专业名词', prompt: 'Explain', type: 'style' },
        { id: 'p3', name: '划词工具', description: '仅用于工具栏', prompt: 'Tool only', type: 'tool' },
      ];
      prefWin!.dispatchEvent(new prefWin!.Event('focus'));
      await wait(() => promptBox.querySelectorAll('tbody tr').length === 3, 'PromptPreview did not update on focus');
      const rows = Array.from(promptBox.querySelectorAll('tbody tr'));
      assert.include(rows[0].textContent || '', '摘要提炼');
      assert.include(rows[0].textContent || '', getString('pref-prompteditor-type-general'));
      assert.include(rows[0].textContent || '', '提炼核心结论');
      assert.include(rows[1].textContent || '', '术语解释');
      assert.include(rows[1].textContent || '', getString('pref-prompteditor-type-style'));
      assert.include(rows[2].textContent || '', '划词工具');
      assert.include(rows[2].textContent || '', getString('pref-prompteditor-type-tool'));

      const defaultStyle = doc.querySelector<HTMLSelectElement>('#zaibar-default-reply-style')!;
      assert.deepEqual(
        Array.from(defaultStyle.options, (option) => option.value),
        ['', 'p1', 'p2'],
        'tool-only prompts stay out of the default style menu'
      );
      defaultStyle.value = 'p1';
      defaultStyle.dispatchEvent(new prefWin!.Event('change'));
      assert.equal(getPref('chat.defaultReplyStyle'), 'p1');
      addon.data.userPrompts[1].prompt = '  ';
      prefWin!.dispatchEvent(new prefWin!.Event('focus'));
      assert.deepEqual(
        Array.from(defaultStyle.options, (option) => option.value),
        ['', 'p1'],
        'drafts and tool-only prompts stay out of the default style menu'
      );
      assert.equal(defaultStyle.value, 'p1');
      addon.data.userPrompts[0].type = 'tool';
      prefWin!.dispatchEvent(new prefWin!.Event('focus'));
      assert.deepEqual(
        Array.from(defaultStyle.options, (option) => option.value),
        [''],
        'changing the default prompt to tool-only removes it from the default style menu'
      );
      assert.equal(defaultStyle.value, '');
      addon.data.userPrompts[0].type = 'general';
      prefWin!.dispatchEvent(new prefWin!.Event('focus'));
      assert.equal(defaultStyle.value, 'p1');

      // WebDavSync uses localized labels (including Fluent .label attributes) and native Zotero styles
      const autoCheckbox = doc.getElementById('zaibar-sync-auto') as HTMLInputElement;
      const keysCheckbox = doc.getElementById('zaibar-sync-include-keys') as HTMLInputElement;
      const activityCheckbox = doc.getElementById('zaibar-sync-include-activity') as HTMLInputElement;
      assert.equal(activityCheckbox.closest('label')!.textContent!.trim(), getString('pref-sync-include-activity', 'label'));
      assert.equal(activityCheckbox.checked, originalSync.includeActivity);
      activityCheckbox.click();
      await wait(() => getPref('sync.includeActivity') === !originalSync.includeActivity, 'activity sync checkbox did not change the preference');
      assert.equal(getPref('chat.saveActivity'), !originalSaveActivity);
      const autoLabel = autoCheckbox.closest('label')!.textContent!.trim();
      const keysLabel = keysCheckbox.closest('label')!.textContent!.trim();
      assert.equal(autoLabel, getString('pref-sync-auto-sync', 'label'));
      assert.equal(keysLabel, getString('pref-sync-include-api-keys', 'label'));
      assert.notInclude(autoLabel, 'zaibar-pref-sync-');
      assert.notInclude(keysLabel, 'zaibar-pref-sync-');

      const syncGroupbox = doc.getElementById('zaibar-sync-groupbox')!;
      assert.isFalse(syncGroupbox.hasAttribute('data-zaibar-skin'));
      assert.equal(computed(syncGroupbox).getPropertyValue('--za-neu-inset').trim(), '');

      // Verify migrated widgets follow Zotero's native preferences theme tokens and control styles
      const nativeEditBtn = doc.getElementById('zaibar-model-edit-button')!;
      const testBtn = doc.getElementById('zaibar-sync-test-btn') as HTMLButtonElement;
      assert.equal(computed(testBtn).fontFamily, computed(nativeEditBtn).fontFamily);
      assert.equal(computed(testBtn).fontSize, computed(nativeEditBtn).fontSize);
      assert.equal(computed(testBtn).appearance, computed(nativeEditBtn).appearance);
      // Gecko reports fractional heights with tiny differences between screen positions.
      const height = (button: Element) => Number(button.getBoundingClientRect().height.toFixed(3));
      assert.closeTo(height(testBtn), height(nativeEditBtn), 2);
      assert.notEqual(computed(promptBox).backgroundColor, 'rgba(0, 0, 0, 0)');
      assert.equal(computed(promptBox).color, computed(syncGroupbox).color);

      const urlInput = doc.getElementById('zaibar-sync-webdav-url') as HTMLInputElement;
      const statusEl = doc.getElementById('zaibar-sync-status') as HTMLElement;
      assert.equal(statusEl.textContent?.trim(), getString('pref-sync-status-idle'));

      // Persist field change and verify validation error status without network access
      urlInput.value = 'not-a-valid-url';
      urlInput.dispatchEvent(new prefWin!.Event('input', { bubbles: true }));
      urlInput.dispatchEvent(new prefWin!.Event('change', { bubbles: true }));
      assert.equal(getPref('sync.webdavUrl' as any), 'not-a-valid-url');

      testBtn.click();
      await wait(() => statusEl.classList.contains('is-error') && !testBtn.disabled, 'invalid WebDAV URL did not display error');
      assert.include(statusEl.textContent || '', 'Invalid WebDAV URL');

      // Close and reopen preferences window to confirm clean unmount and remount
      prefWin!.close();
      await wait(() => prefWin!.closed, 'preferences window did not close');
      prefWin = Zotero.Utilities.Internal.openPreferences(pane!.id);
      assert.isNotNull(prefWin);
      await wait(
        () => prefWin!.document.querySelectorAll('#zaibar-chat-skin .zaibar-skin-choice').length === CHAT_SKINS.length,
        'reopened preferences did not remount'
      );
      assert.equal((prefWin!.document.getElementById('zaibar-sync-include-activity') as HTMLInputElement).checked, !originalSync.includeActivity);
      assert.equal((prefWin!.document.getElementById('zaibar-chat-save-activity') as HTMLInputElement).checked, !originalSaveActivity);
      assert.equal(prefWin!.document.querySelectorAll('#zaibar-prompt-table-container tbody tr').length, 3);
      assert.equal(prefWin!.document.querySelector<HTMLSelectElement>('#zaibar-default-reply-style')!.value, 'p1');
    } finally {
      if (prefWin && !prefWin.closed) prefWin.close();
      addon.data.userPrompts = originalPrompts;
      setPref('chat.defaultReplyStyle', originalDefault || '');
      setPref('chat.skin', originalSkin || 'rose');
      setPref('chat.saveActivity', originalSaveActivity);
      for (const [key, value] of Object.entries(originalSync)) {
        if (value === undefined) clearPref(`sync.${key}`);
        else setPref(`sync.${key}` as any, value);
      }
    }
  });

  it('tracks WebDavSync busy state, password dirty guard, and unmount safety', async function () {
    const doc = Zotero.getMainWindow().document;
    const host = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div') as HTMLElement;
    doc.documentElement.appendChild(host);

    let resolvePassword!: (value: string) => void;
    let resolveAction!: (value: { status: string; form?: { remoteFolder: string } }) => void;
    let rejectAction!: (error: unknown) => void;
    const savedFields: Array<[string, unknown]> = [];
    let callCount = 0;

    const view = getPreferencesUI(doc).webDavSync(host, {
      prefix: 'testpref',
      initial: {
        webdavUrl: 'https://dav.example.com/dav/',
        username: 'alice',
        remoteFolder: 'folder-a',
        password: '',
        autoSync: false,
        includeActivity: true,
        includeApiKeys: false,
      },
      initialStatus: { text: 'Idle', isError: false },
      labels: {
        webdavUrl: 'URL',
        username: 'User',
        remoteFolder: 'Folder',
        password: 'Password',
        autoSync: 'Auto Sync',
        includeActivity: 'Include Activity',
        includeApiKeys: 'Include Keys',
        testConnection: 'Test',
        syncNow: 'Sync',
        push: 'Push',
        pull: 'Pull',
      },
      loadPassword: () => new Promise((resolve) => (resolvePassword = resolve)),
      saveField: (key, value) => savedFields.push([key, value]),
      savePassword: async () => undefined,
      pendingStatus: (action) => `Running ${action}...`,
      runAction: () => {
        callCount += 1;
        return new Promise((resolve, reject) => {
          resolveAction = resolve;
          rejectAction = reject;
        });
      },
    });

    try {
      const passwordInput = host.querySelector<HTMLInputElement>('#testpref-sync-password')!;
      const testBtn = host.querySelector<HTMLButtonElement>('#testpref-sync-test-btn')!;
      const syncBtn = host.querySelector<HTMLButtonElement>('#testpref-sync-now-btn')!;
      const pushBtn = host.querySelector<HTMLButtonElement>('#testpref-sync-push-btn')!;
      const pullBtn = host.querySelector<HTMLButtonElement>('#testpref-sync-pull-btn')!;
      const folderInput = host.querySelector<HTMLInputElement>('#testpref-sync-remote-folder')!;
      const statusEl = host.querySelector<HTMLElement>('#testpref-sync-status')!;

      // Late password resolution must not clobber user input
      passwordInput.value = 'typed-by-user';
      passwordInput.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
      resolvePassword('loaded-from-storage');
      await Zotero.Promise.delay(10);
      assert.equal(passwordInput.value, 'typed-by-user');

      // Busy state disables all 4 buttons and blocks duplicate clicks
      testBtn.click();
      await Zotero.Promise.delay(10);
      assert.isTrue(testBtn.disabled);
      assert.isTrue(syncBtn.disabled);
      assert.isTrue(pushBtn.disabled);
      assert.isTrue(pullBtn.disabled);
      assert.equal(statusEl.textContent?.trim(), 'Running test...');
      syncBtn.click();
      assert.equal(callCount, 1);

      resolveAction({ status: 'Connected', form: { remoteFolder: 'folder-normalized' } });
      await wait(() => !testBtn.disabled, 'buttons did not re-enable after success');
      assert.equal(statusEl.textContent?.trim(), 'Connected');
      assert.isFalse(statusEl.classList.contains('is-error'));
      assert.equal(folderInput.value, 'folder-normalized');

      // Error handling works for plain cross-realm error objects
      pullBtn.click();
      await Zotero.Promise.delay(10);
      rejectAction({ message: 'Auth failed' });
      await wait(() => !pullBtn.disabled, 'buttons did not re-enable after error');
      assert.equal(statusEl.textContent?.trim(), 'Auth failed');
      assert.isTrue(statusEl.classList.contains('is-error'));

      // Unmount while in flight settles cleanly without throwing
      pushBtn.click();
      await Zotero.Promise.delay(10);
      view.destroy();
      resolveAction({ status: 'Late finish' });
      await Zotero.Promise.delay(10);
      assert.equal(savedFields.length, 0);
    } finally {
      view.destroy();
      host.remove();
    }
  });
});
