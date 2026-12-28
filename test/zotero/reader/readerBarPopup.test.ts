import { assert } from 'chai';
import { config } from '../../../package.json';
import { formatPopupActionLabel, registerReaderInitializer, unregisterReaderInitializer } from '../../../src/ui/hosts/chat/readerBarPopup';

describe('readerBarPopup', function () {
  it('formats localized quick actions with locale-appropriate brackets', function () {
    assert.equal(formatPopupActionLabel('解释', 'zh-CN'), '【解释】');
    assert.equal(formatPopupActionLabel('Explain', 'en-US'), '[Explain]');
  });

  describe('auto translation', function () {
    const scope = globalThis as any;
    let originalGlobals: { addon: any; ztoolkit: any };
    let originalHandler: typeof addon.data._readerPopupHandler;
    let originalSelection: typeof addon.data.selection;
    let originalSend: typeof addon.chatManager.sendTranslationRequest;
    let host: HTMLElement;
    let reader: any;
    let position: any;
    let requests: any[];
    const prefs = ['translate.enableAuto', 'extend-selection-context', 'translate.extendContext'];
    let originalPrefs: unknown[];

    before(function () {
      originalGlobals = { addon: scope.addon, ztoolkit: scope.ztoolkit };
      scope.addon = (Zotero as any)[config.addonInstance];
      scope.ztoolkit = scope.addon.data.ztoolkit;
    });

    after(function () {
      scope.addon = originalGlobals.addon;
      scope.ztoolkit = originalGlobals.ztoolkit;
    });

    beforeEach(function () {
      originalHandler = addon.data._readerPopupHandler;
      if (originalHandler) Zotero.Reader.unregisterEventListener('renderTextSelectionPopup', originalHandler);
      originalSelection = addon.data.selection;
      addon.data.selection = {};
      originalSend = addon.chatManager.sendTranslationRequest;
      requests = [];
      addon.chatManager.sendTranslationRequest = async (request) => {
        requests.push(request);
      };
      originalPrefs = prefs.map((pref) => Zotero.Prefs.get(`${config.prefsPrefix}.${pref}`, true));
      for (const [index, value] of [true, false, 'never'].entries()) {
        Zotero.Prefs.set(`${config.prefsPrefix}.${prefs[index]}`, value, true);
      }
      const doc = Zotero.getMainWindow().document;
      host = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div') as HTMLElement;
      doc.documentElement!.appendChild(host);
      position = { pageIndex: 0, rects: [[10, 10, 100, 20]] };
      reader = { tabID: 'auto-translation-test', _internalReader: { _type: 'pdf', getSelectionPosition: () => position } };
      registerReaderInitializer();
    });

    afterEach(function () {
      unregisterReaderInitializer();
      host.remove();
      addon.data.selection = originalSelection;
      addon.chatManager.sendTranslationRequest = originalSend;
      prefs.forEach((pref, index) => {
        const name = `${config.prefsPrefix}.${pref}`;
        const value = originalPrefs[index];
        if (value === undefined) Zotero.Prefs.clear(name, true);
        else Zotero.Prefs.set(name, value as string | boolean, true);
      });
      addon.data._readerPopupHandler = originalHandler;
      if (originalHandler) Zotero.Reader.registerEventListener('renderTextSelectionPopup', originalHandler, config.addonID);
    });

    function render(text = 'Selected text', annotationPosition = position, source = reader) {
      host.replaceChildren();
      addon.data._readerPopupHandler!({
        reader: source,
        doc: host.ownerDocument,
        params: { annotation: { text, position: annotationPosition } },
        append: (fragment: Node) => host.appendChild(fragment),
      } as any);
    }

    const flush = () => Zotero.Promise.delay(60);

    it('mounts the reader controls, opens both menus and cleans up the previous selection', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      const doc = host.ownerDocument;
      const win = doc.defaultView!;
      render();
      const first = host.querySelector<HTMLElement>('.ai-bar-container')!;
      assert.lengthOf(first.querySelectorAll('.ai-btn'), 4);
      const model = first.querySelector<HTMLButtonElement>('.model-info-container')!;
      model.click();
      assert.exists(first.querySelector('.model-dropdown-add-button'));
      model.click();
      const expand = first.querySelector<HTMLButtonElement>('.expand-trigger-btn')!;
      expand.dispatchEvent(new win.MouseEvent('mouseenter'));
      assert.exists(first.querySelector('.expand-container .model-dropdown-item'));
      const input = first.querySelector('textarea')!;
      assert.equal(input.getAttribute('contenteditable'), 'true');
      input.value = 'Question';
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
      assert.isTrue(first.classList.contains('has-input'));
      input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true }));
      assert.isFalse(input.disabled);
      render('Replacement');
      assert.isFalse(addon.data.modelInfoAnchors.has(model));
      assert.isNull(first.querySelector('.expand-trigger-btn'));
      host.querySelectorAll<HTMLButtonElement>('.ai-btn')[1].click();
      await flush();
      assert.lengthOf(requests, 1);
      assert.equal(requests[0].selectedText, 'Replacement');
      assert.isTrue(host.querySelector('textarea')!.disabled);
    });

    it('includes general and tool custom prompts in the expand menu while excluding style prompts and drafts', function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      const originalPrompts = addon.data.userPrompts;
      try {
        addon.data.userPrompts = [
          { id: 'legacy-general', name: 'Legacy General', description: '', prompt: 'Use legacy general' },
          { id: 'explicit-general', name: 'Explicit General', description: '', prompt: 'Use general', type: 'general' },
          { id: 'tool-only', name: 'Tool Only', description: '', prompt: 'Use tool', type: 'tool' },
          { id: 'style-only', name: 'Style Only', description: '', prompt: 'Use style', type: 'style' },
          { id: 'tool-draft', name: 'Tool Draft', description: '', prompt: '   ', type: 'tool' },
        ];
        render();
        const win = host.ownerDocument.defaultView!;
        const bar = host.querySelector<HTMLElement>('.ai-bar-container')!;
        const expand = bar.querySelector<HTMLButtonElement>('.expand-trigger-btn')!;
        expand.dispatchEvent(new win.MouseEvent('mouseenter'));
        const labels = Array.from(bar.querySelectorAll<HTMLElement>('.expand-container .model-dropdown-item')).map((item) =>
          item.textContent?.trim()
        );
        assert.include(labels, 'Legacy General');
        assert.include(labels, 'Explicit General');
        assert.include(labels, 'Tool Only');
        assert.notInclude(labels, 'Style Only');
        assert.notInclude(labels, 'Tool Draft');
      } finally {
        addon.data.userPrompts = originalPrompts;
      }
    });

    it('translates a live selection once across repeated popup renders', async function () {
      render();
      render();
      await flush();
      render();
      await flush();
      assert.lengthOf(requests, 1);
      assert.equal(requests[0].selectedText, 'Selected text');
    });

    it('ignores stale annotation text when cancellation renders the popup', async function () {
      render();
      await flush();
      const oldPosition = position;
      position = null;
      render('Selected text', oldPosition);
      await flush();
      assert.lengthOf(requests, 1);
      assert.isUndefined(addon.data.selection.text);
      assert.isUndefined(addon.data.selection.currentAnnotation);
    });

    it('clears the pending reference after a dismissed popup is followed by selection cancellation', async function () {
      render();
      await flush();
      host.replaceChildren();
      await Zotero.Promise.delay(450);
      assert.equal(addon.data.selection.text, 'Selected text', 'Dismissing only the popup preserves the highlight');
      position = null;
      await Zotero.Promise.delay(450);
      assert.isUndefined(addon.data.selection.text);
      assert.isUndefined(addon.data.selection.contextPromise);
      assert.isUndefined(addon.data.selection.currentAnnotation);
    });

    it('does not translate a selection cleared before the popup commits', async function () {
      render();
      position = null;
      await flush();
      assert.isEmpty(requests);
      assert.isUndefined(addon.data.selection.text);
    });

    it('does not translate a popup removed before the request starts', async function () {
      render();
      host.replaceChildren();
      await flush();
      assert.isEmpty(requests);
    });

    it('translates the same text at a new document position', async function () {
      render();
      await flush();
      position = { pageIndex: 1, rects: [[10, 10, 100, 20]] };
      render();
      await flush();
      assert.lengthOf(requests, 2);
    });

    it('allows selecting the same passage again after clearing it', async function () {
      render();
      await flush();
      const oldPosition = position;
      position = null;
      render('Selected text', oldPosition);
      position = oldPosition;
      render();
      await flush();
      assert.lengthOf(requests, 2);
    });

    it('uses the newest selection when it changes before translation starts', async function () {
      render('First selection');
      render('Second selection');
      await flush();
      assert.lengthOf(requests, 1);
      assert.equal(requests[0].selectedText, 'Second selection');
    });

    it('respects disabled auto translation and empty selections', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      render();
      await flush();
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, true, true);
      render('  ');
      await flush();
      assert.isEmpty(requests);
    });
  });
});
