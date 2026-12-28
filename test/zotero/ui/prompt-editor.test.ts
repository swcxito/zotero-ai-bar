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
    const chooseType = async (type: 'general' | 'tool' | 'style') => {
      const radio = get(`#prompt-type-group input[value="${type}"]`) as HTMLInputElement;
      radio.click();
      await Zotero.Promise.delay(5);
    };
    const add = '#prompt-add-button-host button';
    const first = '.prompt-row:first-child';
    const second = '.prompt-row:nth-child(2)';
    const name = '#prompt-name-input';
    const body = '#prompt-content-input';
    const typeHint = '#prompt-type-hint';
    const template = '  请用三句话概括以下内容，保留文中的引用。\n\n{{text}}  ';
    try {
      addon.data.userPrompts = [];
      await show();
      assert.isUndefined((win! as any).__zaibarUI);
      assert.isUndefined((win! as any).mountPromptEditor);
      assert.isTrue(get(name) instanceof win!.HTMLElement);
      assert.isTrue(get(name).matches(':disabled'));
      assert.isTrue(get('#prompt-type-group input[value="general"]').matches(':disabled'));
      assert.isOk(get(add + ' svg'));
      assert.include(get('#prompt-list').textContent, getString('pref-prompteditor-empty-state'));
      assert.notInclude(get(add).textContent, 'pref-prompteditor-');
      await click(add);
      const typeGroup = get('#prompt-type-group');
      const indicator = get('#prompt-type-group .zaibar-segmented-indicator');
      await wait(() => typeGroup.dataset.indicatorReady === 'true', 'segmented indicator did not become ready');
      assert.equal(typeGroup.dataset.indicatorVisible, 'true');
      assert.equal(get('#prompt-type-group [data-value="general"]').dataset.selected, 'true');
      const generalX = parseFloat(typeGroup.style.getPropertyValue('--zaibar-segmented-x'));
      const indicatorStyle = win!.getComputedStyle(indicator);
      assert.include(indicatorStyle.transitionProperty, 'transform');
      assert.include(indicatorStyle.transitionTimingFunction, 'cubic-bezier(0.22, 1, 0.36, 1)');
      assert.equal(get(typeHint).textContent?.trim(), getString('pref-prompteditor-type-general-hint'));
      await input(name, '  文献摘要  ');
      await input('#prompt-desc-input', '  提炼研究要点和主要结论  ');
      await input(body, template);
      await click('#prompt-save-btn');
      const id = get(first).dataset.promptId;
      assert.isOk(id);
      assert.include(get(first).textContent, '文献摘要');
      assert.equal(get(first).dataset.promptType, 'general');
      assert.equal(get(first + ' .prompt-type-badge').textContent?.trim(), getString('pref-prompteditor-type-general'));
      assert.isNull(get(first).querySelector('.prompt-draft-badge'));
      await input(name, 'Cancelled draft');
      await chooseType('style');
      const styleX = parseFloat(typeGroup.style.getPropertyValue('--zaibar-segmented-x'));
      assert.isAbove(styleX, generalX, 'sliding indicator moves right for later options');
      assert.equal(get(typeHint).textContent?.trim(), getString('pref-prompteditor-type-style-hint'));
      await click('#prompt-cancel-btn');
      assert.isTrue(get(body).matches(':disabled'));
      await click(first + ' button');
      assert.equal((get(name) as HTMLInputElement).value, '文献摘要');
      assert.equal(get('#prompt-type-group [data-value="general"]').dataset.selected, 'true');
      assert.closeTo(parseFloat(typeGroup.style.getPropertyValue('--zaibar-segmented-x')), generalX, 0.5);
      await click(add);
      await input(name, '   ');
      await click('#prompt-save-btn');
      assert.include(get(second).textContent, getString('pref-prompteditor-untitled'));
      assert.equal(get(second).querySelector('.prompt-draft-badge')?.textContent, getString('pref-prompteditor-draft'));
      await input(name, '术语翻译');
      await input('#prompt-desc-input', '翻译并解释选中的专业术语');
      await chooseType('tool');
      const toolX = parseFloat(typeGroup.style.getPropertyValue('--zaibar-segmented-x'));
      assert.isAbove(toolX, generalX);
      assert.isBelow(toolX, styleX);
      assert.equal(get(typeHint).textContent?.trim(), getString('pref-prompteditor-type-tool-hint'));
      await click('#prompt-save-btn');
      assert.equal(get(second).dataset.promptType, 'tool');
      assert.equal(get(second + ' .prompt-type-badge').textContent?.trim(), getString('pref-prompteditor-type-tool'));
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
      assert.equal(saved[0].type, 'tool');
      assert.deepEqual(saved[1], { id, name: '文献摘要', description: '提炼研究要点和主要结论', prompt: template, type: 'general' });

      await show();
      await click(first + ' button');
      assert.equal(get('#prompt-type-group [data-value="tool"]').dataset.selected, 'true');
      assert.equal(get(typeHint).textContent?.trim(), getString('pref-prompteditor-type-tool-hint'));
      await chooseType('style');
      assert.equal(get(typeHint).textContent?.trim(), getString('pref-prompteditor-type-style-hint'));
      await click('#prompt-save-btn');
      assert.equal(get(first).dataset.promptType, 'style');
      assert.equal(get(first + ' .prompt-type-badge').textContent?.trim(), getString('pref-prompteditor-type-style'));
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
      assert.equal(JSON.parse(getPref('prompt.userPrompts'))[0].type, 'general');
      // An unchanged editor (even after viewing a legacy prompt without `type`) must leave a newer list from sync intact.
      const legacy = [{ id: 'legacy', name: 'Legacy', description: '', prompt: 'Legacy text' }];
      addon.data.userPrompts = legacy;
      setPref('prompt.userPrompts', JSON.stringify(legacy));
      await show();
      await click(first + ' button');
      assert.equal(get('#prompt-type-group [data-value="general"]').dataset.selected, 'true');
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
