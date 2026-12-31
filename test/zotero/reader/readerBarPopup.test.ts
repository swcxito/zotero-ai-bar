import { getChatUI } from '../../../src/runtime/chatRuntime';
import { getString } from '../../../src/utils/locale';
import { bindSessionPageToStore } from '../../../src/ui/hosts/chat/messages';
import { chatStreamStore } from '../../../src/modules/chatStreamStore';
import { assert } from 'chai';
import { mountInputArea } from '../../../src/ui/hosts/chat/inputArea';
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
    const prefs = ['translate.enableAuto', 'extend-selection-context', 'translate.extendContext', 'reader.enterAction'];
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

    it('keeps the expanding input and both actions inside the reader pane', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      const doc = host.ownerDocument;
      const win = doc.defaultView!;
      host.style.cssText = 'position:fixed;inset:40px 0 20px 60px;overflow:hidden;';
      render();
      const bar = host.querySelector<HTMLElement>('.ai-bar-container')!;
      const popup = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div') as HTMLElement;
      popup.className = 'selection-popup';
      popup.style.cssText = 'position:absolute;right:12px;top:10px;width:160px;height:32px;';
      host.append(popup);
      popup.append(bar);
      const field = bar.querySelector('textarea')!;
      const checkBounds = (phase: string) => {
        const pane = host.getBoundingClientRect();
        const rect = bar.getBoundingClientRect();
        assert.isAbove(rect.width, 100);
        assert.isAtLeast(rect.left, pane.left + 9, phase + ' left edge');
        assert.isAtMost(rect.right, pane.right - 9, phase + ' right edge');
        assert.isAtMost(rect.bottom, pane.bottom - 9, phase + ' bottom edge');
        for (const button of bar.querySelectorAll('.ai-comment-btn, .ai-send-btn')) {
          const action = button.getBoundingClientRect();
          assert.isAtLeast(action.left, rect.left);
          assert.isAtMost(action.right, rect.right);
        }
      };
      const type = (text: string) => {
        field.value = text;
        field.dispatchEvent(new win.Event('input', { bubbles: true }));
      };
      await Zotero.Promise.delay(360);
      checkBounds('initial');
      const width = field.getBoundingClientRect().width;
      // The isolated main window may be in the background.
      const group = bar.querySelector('.input-group')!;
      win.InspectorUtils.addPseudoClassLock(group, ':focus-within');
      await Zotero.Promise.delay(140);
      checkBounds('expanding');
      await Zotero.Promise.delay(220);
      assert.isAbove(field.getBoundingClientRect().width, width);
      checkBounds('focused');
      type('question');
      await Zotero.Promise.delay(360);
      checkBounds('typing');
      popup.style.right = 'auto';
      popup.style.left = '12px';
      popup.style.top = 'auto';
      popup.style.bottom = '90px';
      type('line\n'.repeat(10));
      await Zotero.Promise.delay(360);
      checkBounds('multiline near the lower left corner');
      host.style.right = 'auto';
      host.style.width = '320px';
      type('');
      win.InspectorUtils.removePseudoClassLock(group, ':focus-within');
      await Zotero.Promise.delay(360);
      checkBounds('narrow pane after clearing');
    });

    it('glows on send hover and transfers emphasis when the pointer moves to comment', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, 'send', true);
      render();
      const win = host.ownerDocument.defaultView!;
      const { InspectorUtils } = win;
      const send = host.querySelector('.ai-send-btn')!;
      const comment = host.querySelector('.ai-comment-btn')!;
      const rotor = host.querySelector('.rotor')!;
      const opacity = (node: Element) => Number(win.getComputedStyle(node).opacity);
      await Zotero.Promise.delay(230);
      assert.isAbove(opacity(send), opacity(comment));
      InspectorUtils.addPseudoClassLock(rotor, ':hover');
      try {
        InspectorUtils.addPseudoClassLock(send, ':hover');
        await Zotero.Promise.delay(230);
        assert.include(win.getComputedStyle(send.querySelector('.action-icon')!).filter, 'drop-shadow');
        assert.equal(win.getComputedStyle(send).filter, 'none');
        assert.equal(win.getComputedStyle(send).boxShadow, 'none');
        assert.equal(win.getComputedStyle(send).backgroundColor, 'rgba(0, 0, 0, 0)');
        InspectorUtils.removePseudoClassLock(send, ':hover');
        InspectorUtils.addPseudoClassLock(comment, ':hover');
        await Zotero.Promise.delay(230);
        assert.isAbove(opacity(comment), opacity(send));
        assert.include(win.getComputedStyle(comment.querySelector('.action-icon')!).filter, 'drop-shadow');
        assert.equal(win.getComputedStyle(comment).filter, 'none');
      } finally {
        for (const node of [send, comment, rotor]) InspectorUtils.removePseudoClassLock(node, ':hover');
      }
    });

    it('animates the first Command swap even before the popup has painted', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      const win = host.ownerDocument.defaultView!;
      if (win.matchMedia('(prefers-reduced-motion: reduce)').matches) return this.skip();
      for (const action of ['send', 'comment']) {
        Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, action, true);
        render();
        // No layout reads between attaching the popup and pressing Command.
        const field = host.querySelector('textarea')!;
        field.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Meta', metaKey: true, bubbles: true }));
        await Zotero.Promise.delay(0);
        const send = host.querySelector('.ai-send-btn')!;
        const comment = host.querySelector('.ai-comment-btn')!;
        const center = (el: Element) => {
          const rect = el.getBoundingClientRect();
          return rect.left + rect.width / 2;
        };
        const distance = () => (center(send) - center(comment)) * (action === 'send' ? 1 : -1);
        const transitions = host
          .querySelector('.rotor')!
          .getAnimations({ subtree: true })
          .filter((a) => (a as CSSTransition).transitionProperty === 'transform');
        assert.lengthOf(transitions, 2, action);
        const seek = (progress: number) => {
          for (const transition of transitions) {
            transition.pause();
            transition.currentTime = Number(transition.effect!.getTiming().duration) * progress;
          }
          return distance();
        };
        const start = seek(0);
        assert.isAbove(start, 0);
        assert.isBelow(Math.abs(seek(0.25)), start * 0.85);
        assert.closeTo(seek(1), -start, 0.5);
      }
    });

    it('continues a completed swap on release and reverses an unfinished swap', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      const win = host.ownerDocument.defaultView!;
      if (win.matchMedia('(prefers-reduced-motion: reduce)').matches) return this.skip();
      for (const action of ['send', 'comment']) {
        Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, action, true);
        render();
        const button = host.querySelector('.ai-comment-btn')!;
        const field = host.querySelector('textarea')!;
        const move = async (down: boolean) => {
          field.dispatchEvent(new win.KeyboardEvent(down ? 'keydown' : 'keyup', { key: 'Meta', metaKey: down, bubbles: true }));
          await Zotero.Promise.delay(0);
          const motion = button.getAnimations().find((a) => (a as CSSTransition).transitionProperty === 'transform')!;
          assert.exists(motion, action);
          motion.pause();
          motion.currentTime = Number(motion.effect!.getTiming().duration) * 0.4;
          return motion;
        };
        // At the same horizontal position the near and far arcs have
        // opposite depths. A full turn must visit both arcs.
        const depth = () => new win.DOMMatrixReadOnly(win.getComputedStyle(button).transform).m43;
        const complete = async (motion: Animation) => {
          motion.finish();
          await new Promise((resolve) => win.requestAnimationFrame(resolve));
          await new Promise((resolve) => win.requestAnimationFrame(resolve));
        };
        const down = await move(true);
        const front = depth();
        assert.isAbove(Math.abs(front), 1);
        await complete(down);
        const up = await move(false);
        assert.isBelow(front * depth(), 0, 'continue along the opposite arc');
        await complete(up);
        await move(true);
        assert.isAbove(front * depth(), 0, 'start the next turn in the original direction');
        const interrupted = await move(false);
        assert.isAbove(front * depth(), 0, 'retrace the same arc when released early');
        await complete(interrupted);
        assert.closeTo(depth(), 0, 0.01);
      }
    });

    it('swaps the primary action on Ctrl or Meta and restores it on release or blur', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      const win = host.ownerDocument.defaultView!;
      const original = addon.chatManager.sendChatRequest;
      const sent: any[] = [];
      addon.chatManager.sendChatRequest = async (request) => {
        sent.push(request);
      };
      try {
        for (const action of ['send', 'comment']) {
          Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, action, true);
          render();
          const input = host.querySelector('textarea')!;
          const primary = () => host.querySelector<HTMLElement>('.actions')!.dataset.primary;
          const key = (type: string, key: string, props: KeyboardEventInit = {}) =>
            input.dispatchEvent(new win.KeyboardEvent(type, { key, ...props, bubbles: true }));
          assert.equal(primary(), action);
          key('keydown', 'Control', { ctrlKey: true });
          await flush();
          assert.notEqual(primary(), action);
          key('keyup', 'Control');
          await flush();
          assert.equal(primary(), action);
          key('keydown', 'Meta', { metaKey: true });
          await flush();
          assert.notEqual(primary(), action);
          win.dispatchEvent(new win.Event('blur'));
          await flush();
          assert.equal(primary(), action);
          input.value = 'Question';
          input.dispatchEvent(new win.Event('input', { bubbles: true }));
          key('keydown', 'Enter', { isComposing: true });
          assert.isFalse(input.disabled);
          key('keydown', 'Enter', { metaKey: action === 'comment' });
          await flush();
          assert.isTrue(input.disabled);
        }
        assert.deepEqual(
          sent.map((request) => request.userPrompt),
          ['Question', 'Question']
        );
      } finally {
        addon.chatManager.sendChatRequest = original;
      }
    });

    it('adds a quote on unfocused Enter only when comment is primary and the selection is live', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      const win = host.ownerDocument.defaultView!;
      const id = 'article:' + reader.tabID;
      const show = addon.chatManager.showArticleChat;
      const opened: string[] = [];
      addon.chatManager.showArticleChat = async (tab) => {
        opened.push(tab);
      };
      const enter = (options: KeyboardEventInit = {}, target: Element = host) =>
        target.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }));
      try {
        for (const [action, options, value] of [
          ['comment', {}, ''],
          ['comment', {}, 'typed before leaving'],
          ['send', { ctrlKey: true }, ''],
          ['send', { metaKey: true }, 'comment with command'],
        ] as const) {
          Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, action, true);
          const quote = 'Passage ' + opened.length;
          render(quote);
          const field = host.querySelector('textarea')!;
          if (value) {
            field.focus();
            field.value = value;
            field.dispatchEvent(new win.Event('input', { bubbles: true }));
            field.blur();
          }
          assert.notEqual(host.ownerDocument.activeElement, field);
          // The macOS host itself cancels Ctrl+Return, even during composition.
          // Check that none of these keys adds a reference.
          const count = opened.length;
          enter({ ...options, shiftKey: true });
          enter({ ...options, isComposing: true });
          enter({ ...options, repeat: true });
          assert.lengthOf(opened, count);
          assert.isFalse(field.disabled);
          assert.isFalse(enter(options), 'consume the reader shortcut for ' + quote);
          await flush();
          const last = addon.chatManager.sessionsMap.get(id)!.draftReferences.at(-1)!;
          assert.equal(last.text, quote);
          assert.equal(last.comment, value || undefined);
          enter(options);
        }
        assert.lengthOf(opened, 4);
        Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, 'send', true);
        render('Send should require focus');
        assert.isTrue(enter(), 'default send');
        Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, 'comment', true);
        render('Ignore other controls');
        const search = host.ownerDocument.createElementNS('http://www.w3.org/1999/xhtml', 'input');
        host.append(search);
        assert.isTrue(enter({}, search), 'other control');
        position = null;
        assert.isTrue(enter(), 'stale selection');
        assert.lengthOf(opened, 4);
      } finally {
        addon.chatManager.showArticleChat = show;
        addon.chatManager.sessionsMap.delete(id);
      }
    });

    it('collects passages without sending, edits comments, removes one and sends the rest after deselection', async function () {
      Zotero.Prefs.set(`${config.prefsPrefix}.translate.enableAuto`, false, true);
      Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, 'comment', true);
      const doc = host.ownerDocument;
      const win = doc.defaultView!;
      const id = 'article:' + reader.tabID;
      const container = doc.createElement('div');
      const pageHost = doc.createElement('div');
      doc.documentElement.append(container, pageHost);
      const page = getChatUI(doc).sessionPage(pageHost, { sidebar: true, t: getString, turnLabel: String, translationLabel: String });
      const messages = page.messageContainer;
      const binding = bindSessionPageToStore(id, page);
      const api = mountInputArea(container, id, { sourceTabId: reader.tabID, resolveMessageContainer: () => messages });
      const original = addon.chatManager.sendChatRequest;
      const show = addon.chatManager.showArticleChat;
      const sent: any[] = [];
      addon.chatManager.showArticleChat = async () => {};
      addon.chatManager.sendChatRequest = async (request) => {
        sent.push(request);
      };
      const click = (selector: string) => api.element.querySelector<HTMLButtonElement>(selector)!.click();
      const enter = (field: HTMLTextAreaElement, value: string, key = 'Enter', metaKey = false) => {
        field.value = value;
        field.dispatchEvent(new win.Event('input', { bubbles: true }));
        field.dispatchEvent(new win.KeyboardEvent('keydown', { key, metaKey, bubbles: true }));
      };
      try {
        render('First quote');
        enter(host.querySelector('textarea')!, 'Initial comment');
        await flush();
        assert.equal(api.element.querySelector('.comment')!.textContent, 'Initial comment');
        render('Second quote');
        host.querySelector<HTMLButtonElement>('.ai-comment-btn')!.click();
        await flush();
        const passages = () => addon.chatManager.sessionsMap.get(id)!.draftReferences.map((entry) => entry.text);
        assert.deepEqual(passages(), ['First quote', 'Second quote']);
        Zotero.Prefs.set(`${config.prefsPrefix}.reader.enterAction`, 'send', true);
        render('Third quote');
        assert.equal(host.querySelector<HTMLElement>('.actions')!.dataset.primary, 'send');
        enter(host.querySelector('textarea')!, '   ', 'Enter', true);
        await flush();
        assert.deepEqual(passages(), ['First quote', 'Second quote', 'Third quote']);
        position = null;
        render('');
        await Zotero.Promise.delay(300);
        assert.isEmpty(sent);
        assert.lengthOf(api.element.querySelectorAll('.selection-hint-bar'), 3);
        assert.lengthOf(api.element.querySelectorAll('.comment'), 1);
        const editor = () => api.element.querySelector<HTMLTextAreaElement>('.editor textarea')!;
        click('.summary');
        await flush();
        assert.equal(editor().value, 'Initial comment');
        enter(editor(), 'Discard', 'Escape');
        await flush();
        assert.equal(api.element.querySelector('.comment')!.textContent, 'Initial comment');
        click('.summary');
        await flush();
        enter(editor(), 'Edited');
        await flush();
        assert.equal(api.element.querySelector('.comment')!.textContent, 'Edited');
        click('.summary');
        await flush();
        editor().value = 'Saved';
        editor().dispatchEvent(new win.Event('input', { bubbles: true }));
        click('.confirm');
        await flush();
        assert.equal(api.element.querySelector('.comment')!.textContent, 'Saved');
        api.element.querySelectorAll<HTMLButtonElement>('.remove')[1].click();
        await Zotero.Promise.delay(300);
        assert.lengthOf(api.element.querySelectorAll('.selection-hint-bar'), 2);
        click('.input-send-btn');
        await flush();
        assert.lengthOf(sent, 1);
        assert.deepEqual(
          sent[0].references.map((entry: any) => [entry.text, entry.comment]),
          [
            ['First quote', 'Saved'],
            ['Third quote', undefined],
          ]
        );
        assert.equal(messages.querySelector('.chat-reference-comment')!.textContent, 'Saved');
        assert.lengthOf(messages.querySelectorAll('.chat-reference-card'), 2);
        assert.equal(api.element.dataset.selectionHintVisible, 'false');
      } finally {
        addon.chatManager.showArticleChat = show;
        addon.chatManager.sendChatRequest = original;
        api.dispose();
        container.remove();
        binding.dispose();
        chatStreamStore.deleteSession(id);
        page.destroy();
        pageHost.remove();
        addon.chatManager.sessionsMap.delete(id);
      }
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
