import { assert } from 'chai';
import { closePromptEditorForShutdown, openPromptEditor } from '../../../src/ui/hosts/promptEditor';
import { clearPref, getPref, setPref } from '../../../src/utils/prefs';
import { getString } from '../../../src/utils/locale';

describe('Svelte prompt editor in isolated Zotero', function () {
  it('keeps form edits separate from list changes across reorder, close, reopen and shutdown', async function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
    const previous = addon.data.userPrompts;
    const pref = getPref('prompt.userPrompts');
    let win: Window;
    const closed: string[] = [];
    const wait = async (predicate: () => unknown, label: string) => {
      for (let i = 0; i < 100; i++) {
        if (predicate()) return;
        await Zotero.Promise.delay(25);
      }
      assert.fail(label);
    };
    const show = async () => {
      await openPromptEditor(() => closed.push(JSON.stringify(addon.data.userPrompts)));
      await wait(() => {
        for (const candidate of Services.wm.getEnumerator(null)) {
          if ((candidate as Window).document?.getElementById('prompt-list')) {
            win = candidate as Window;
            return true;
          }
        }
        return false;
      }, 'missing mounted prompt editor');
    };
    const get = (selector: string) => {
      const el = win.document.querySelector<HTMLElement>(selector);
      assert.isOk(el, selector);
      return el!;
    };
    const click = async (selector: string) => {
      get(selector).click();
      await Zotero.Promise.delay(10);
    };
    const input = async (selector: string, value: string) => {
      const el = get(selector) as HTMLInputElement;
      el.value = value;
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
      await Zotero.Promise.delay(5);
    };
    const add = '#prompt-add-button-host button';
    const first = '.prompt-row:first-child';
    const second = '.prompt-row:nth-child(2)';
    const name = '#prompt-name-input';
    const body = '#prompt-content-input';
    const template = '  请用三句话概括以下内容，保留文中的引用。\n\n{{text}}  ';
    try {
      addon.data.userPrompts = [];
      await show();
      assert.isUndefined((win! as any).__zaibarUI);
      assert.isUndefined((win! as any).mountPromptEditor);
      assert.isTrue(get(name) instanceof win!.HTMLElement);
      assert.isTrue(get(name).matches(':disabled'));
      assert.isOk(get(add + ' svg'));
      assert.include(get('#prompt-list').textContent, getString('pref-prompteditor-empty-state'));
      assert.notInclude(get(add).textContent, 'pref-prompteditor-');
      await click(add);
      await input(name, '  文献摘要  ');
      await input('#prompt-desc-input', '  提炼研究要点和主要结论  ');
      await input(body, template);
      await click('#prompt-save-btn');
      const id = get(first).dataset.promptId;
      assert.isOk(id);
      assert.include(get(first).textContent, '文献摘要');
      assert.isNull(get(first).querySelector('.prompt-draft-badge'));
      await input(name, 'Cancelled draft');
      await click('#prompt-cancel-btn');
      assert.isTrue(get(body).matches(':disabled'));
      await click(first + ' button');
      assert.equal((get(name) as HTMLInputElement).value, '文献摘要');
      await click(add);
      await input(name, '   ');
      await click('#prompt-save-btn');
      assert.include(get(second).textContent, getString('pref-prompteditor-untitled'));
      assert.equal(get(second).querySelector('.prompt-draft-badge')?.textContent, getString('pref-prompteditor-draft'));
      await input(name, '术语翻译');
      await input('#prompt-desc-input', '翻译并解释选中的专业术语');
      await click('#prompt-save-btn');
      await click(first + ' button');
      await input(body, 'Unsaved draft');
      await openPromptEditor();
      assert.equal((get(body) as HTMLTextAreaElement).value, 'Unsaved draft');
      const dataTransfer = new win!.DataTransfer();
      for (const [selector, type] of [
        [first, 'dragstart'],
        [second, 'dragover'],
        [second, 'drop'],
      ]) {
        get(selector).dispatchEvent(new win!.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      }
      await Zotero.Promise.delay(10);
      assert.equal(dataTransfer.getData('text/plain'), id);
      assert.equal(get(second).dataset.promptId, id);
      assert.equal(get(second + ' button').getAttribute('aria-pressed'), 'true');
      assert.equal((get(body) as HTMLTextAreaElement).value, 'Unsaved draft');
      assert.isEmpty(addon.data.userPrompts);
      win!.close();
      await wait(() => closed.length === 1, 'missing prompt close callback');
      assert.equal(closed[0], getPref('prompt.userPrompts'));
      const saved = JSON.parse(closed[0]);
      assert.lengthOf(saved, 2);
      assert.equal(saved[0].name, '术语翻译');
      assert.deepEqual(saved[1], { id, name: '文献摘要', description: '提炼研究要点和主要结论', prompt: template });

      await show();
      await click(second + ' button');
      assert.equal((get(body) as HTMLTextAreaElement).value, template);
      await click(first + ' button[aria-label]');
      assert.equal(get(first).dataset.promptId, id);
      assert.equal((get(body) as HTMLTextAreaElement).value, template);
      await click(first + ' button[aria-label]');
      assert.isTrue(get(name).matches(':disabled'));
      await click(add);
      await click('#prompt-cancel-btn');
      closePromptEditorForShutdown();
      await wait(() => win.closed, 'prompt editor still open at shutdown');
      assert.lengthOf(closed, 1);
      assert.lengthOf(addon.data.userPrompts, 1);
      assert.equal(JSON.parse(getPref('prompt.userPrompts'))[0].name, getString('pref-prompteditor-new'));
      // An unchanged editor must leave a newer list from sync intact.
      await show();
      const synced = [{ id: 'synced', name: 'Updated', description: '', prompt: 'Synced text' }];
      addon.data.userPrompts = synced;
      setPref('prompt.userPrompts', JSON.stringify(synced));
      win!.close();
      await wait(() => closed.length === 2, 'missing callback after sync');
      assert.equal(closed[1], JSON.stringify(synced));
      assert.equal(getPref('prompt.userPrompts'), closed[1]);
    } finally {
      closePromptEditorForShutdown();
      addon.data.userPrompts = previous;
      if (pref === undefined) clearPref('prompt.userPrompts');
      else setPref('prompt.userPrompts', pref);
    }
  });
});
