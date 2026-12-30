import { bindSessionPageToStore } from '../../../src/ui/hosts/chat/messages';
import { chatStreamStore } from '../../../src/modules/chatStreamStore';
import { assert } from 'chai';
import { closeChatDialogsForShutdown, openChatConfirmDialog, openChatSelectDialog } from '../../../src/runtime/chatDialog';
import { promptModelImageUnsupported } from '../../../src/utils/providers';
import { mountInputArea, type InputAreaHandle } from '../../../src/ui/hosts/chat/inputArea';
import { contextTokenInfo } from '../../../src/utils/tokenUsage';
import { getString } from '../../../src/utils/locale';
import { mountChatHeader, updateChatHeaderActions, disposeChatHeader } from '../../../src/ui/hosts/chat/chatHeader';
import { registerModelInfoAnchor, refreshAllModelInfoAnchors, unregisterModelInfoAnchors } from '../../../src/ui/hosts/chat/modelSelection';
import { renderMarkdown } from '../../../src/utils/markdown';
import { openCitation } from '../../../src/modules/citationAction';
import { attachMarkdownHandlers } from '../../../src/ui/hosts/chat/chatUI';
import { mountTestMenu } from './dropdown-fixture';
import { registerChatSkinRoot } from '../../../src/utils/chatSkin';
import { windowServices } from '../../../src/runtime/windowServices';
import { updateMarkdownContent } from '../../../src/utils/markdownContent';
import { getChatUI } from '../../../src/runtime/chatRuntime';
import { createChatHistoryController } from '../../../src/ui/hosts/chat/chatViewController';
import type { Session } from '../../../src/modules/chatManager';
import { htmlToMarkdown } from '../../../src/utils/chatSelectionCopy';

describe('shared UI behavior in isolated Zotero', function () {
  let doc: Document;
  let shell: HTMLElement;
  let anchor: HTMLElement;
  let menu: HTMLElement | undefined;
  let controller: ReturnType<typeof mountTestMenu> | undefined;
  const wait = (milliseconds: number) => Zotero.Promise.delay(milliseconds);

  const scope = globalThis as any;
  let originalGlobals: { addon: any; ztoolkit: any };

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    originalGlobals = { addon: scope.addon, ztoolkit: scope.ztoolkit };
    scope.addon = (Zotero as any).ZAIBar;
    scope.ztoolkit = scope.addon.data.ztoolkit;
    doc = Zotero.getMainWindow().document;
  });

  after(function () {
    scope.addon = originalGlobals.addon;
    scope.ztoolkit = originalGlobals.ztoolkit;
  });

  beforeEach(function () {
    shell = doc.createElement('div');
    anchor = doc.createElement('span');
    shell.appendChild(anchor);
    doc.documentElement.appendChild(shell);
    menu = undefined;
  });

  afterEach(function () {
    controller?.destroy();
    controller = undefined;
    shell.remove();
  });
  async function waitForClose() {
    const deadline = Date.now() + 1500;
    while (menu?.isConnected && Date.now() < deadline) await wait(20);
  }
  function setupMenu(hover = true, target = shell) {
    anchor.remove();
    controller = mountTestMenu(target, hover);
    anchor = controller.anchor;
    return controller;
  }
  function enter() {
    anchor.dispatchEvent(new doc.defaultView!.MouseEvent('mouseenter'));
    menu = controller?.menu() ?? undefined;
  }
  function leave() {
    anchor.dispatchEvent(new doc.defaultView!.MouseEvent('mouseleave'));
  }

  it('opens hover menus immediately and restores a menu re-entered during its fade', async function () {
    setupMenu();
    enter();
    assert.isTrue(menu?.isConnected);
    leave();
    await wait(280);
    assert.equal(menu?.style.opacity, '0');
    enter();
    await wait(180);
    assert.isTrue(menu?.isConnected);
    assert.equal(menu?.style.opacity, '1');
    leave();
    await waitForClose();
    assert.isFalse(menu?.isConnected);
    enter();
    leave();
    await waitForClose();
    assert.isFalse(menu?.isConnected, 'a reopened menu must retain its dismissal timer');
  });

  it('does not restart the leave timer as the pointer continues moving outside', async function () {
    setupMenu();
    enter();
    leave();
    await wait(150);
    shell.dispatchEvent(new doc.defaultView!.MouseEvent('mousemove', { bubbles: true, composed: true }));
    await wait(130);
    assert.equal(menu?.style.opacity, '0');
  });

  it('keeps model menus click-only and releases all document subscriptions on disposal', function () {
    const clickMenu = setupMenu(false);
    const add = doc.addEventListener;
    const remove = doc.removeEventListener;
    const handlers = new Set<EventListenerOrEventListenerObject>();
    (doc as any).addEventListener = (type: string, listener: EventListenerOrEventListenerObject, options: any) => {
      if (type === 'click' || type === 'mousemove') handlers.add(listener);
      add.call(doc, type, listener, options);
    };
    (doc as any).removeEventListener = (type: string, listener: EventListenerOrEventListenerObject, options: any) => {
      handlers.delete(listener);
      remove.call(doc, type, listener, options);
    };
    try {
      enter();
      assert.isUndefined(menu);
      anchor.dispatchEvent(new doc.defaultView!.MouseEvent('click', { bubbles: true, composed: true }));
      menu = clickMenu.menu()!;
      assert.isTrue(menu?.isConnected);
      assert.equal(handlers.size, 2);
      clickMenu.destroy();
      controller = undefined;
      assert.equal(handlers.size, 0);
      assert.isFalse(menu?.isConnected);
    } finally {
      doc.addEventListener = add;
      doc.removeEventListener = remove;
    }
  });

  it('keeps hover bindings when a child document unloads', function () {
    setupMenu();
    const child = doc.createElementNS('http://www.w3.org/1999/xhtml', 'iframe') as HTMLIFrameElement;
    shell.appendChild(child);
    child.contentDocument!.dispatchEvent(new doc.defaultView!.Event('unload'));
    child.remove();
    enter();
    assert.isTrue(menu?.isConnected, 'closing a reader must not dispose the shared input menus');
  });

  it('purges dead Gecko model anchors without breaking live controls', function () {
    const sandbox = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { wantXrays: false, freshCompartment: true });
    const dead = Cu.evalInSandbox('({isConnected: true, nodeType: 1})', sandbox) as HTMLElement;
    Cu.nukeSandbox(sandbox);
    assert.throws(() => dead.isConnected);
    registerModelInfoAnchor(dead);
    refreshAllModelInfoAnchors();
    assert.isFalse(addon.data.modelInfoAnchors.has(dead));
    registerModelInfoAnchor(anchor);
    unregisterModelInfoAnchors(dead);
    assert.isTrue(addon.data.modelInfoAnchors.has(anchor));
    unregisterModelInfoAnchors(shell);
  });

  it('renders header glyphs independently of skin button backgrounds', function () {
    const tabs = mountChatHeader(shell, 'window', { history() {}, newChat() {}, showPreview() {}, previewVisible: () => false, refresh() {} });
    try {
      const button = shell.querySelector<HTMLButtonElement>('.zaibar-window-history-button')!;
      const newButton = shell.querySelector<HTMLButtonElement>('.zaibar-window-new-chat')!;
      button.style.setProperty('background', 'rgb(32, 40, 50)', 'important');
      button.style.color = 'rgb(12, 34, 56)';
      const icon = button.querySelector('img')!;
      assert.equal(icon.namespaceURI, 'http://www.w3.org/1999/xhtml');
      assert.include(icon.src, 'chat-history.svg');
      assert.equal(doc.defaultView!.getComputedStyle(icon).fill, 'rgb(12, 34, 56)');
      updateChatHeaderActions(tabs, false, true);
      assert.equal(button.style.display, 'none');
      assert.isTrue(newButton.disabled);
      assert.include(newButton.querySelector('img')!.src, 'empty-trash.svg');
      updateChatHeaderActions(tabs, true, false);
      assert.isFalse(newButton.disabled);
      assert.include(newButton.querySelector('img')!.src, 'chat-new.svg');
      assert.lengthOf(newButton.children, 1);
    } finally {
      disposeChatHeader(tabs);
    }
  });

  it('uses inherited skin colors for ripples across a Shadow DOM boundary', async function () {
    shell.style.setProperty('--accent-soft', 'rgb(51, 75, 104)');
    const shadow = shell.attachShadow({ mode: 'open' });
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'chrome://zaibar/content/scripts/ui.css';
    const loaded = new Promise<void>((resolve, reject) => {
      link.onload = () => resolve();
      link.onerror = () => reject(new Error('Ripple stylesheet failed to load'));
    });
    const ripple = doc.createElement('span');
    ripple.className = 'ripple';
    shadow.append(link, ripple);
    await loaded;
    assert.equal(doc.defaultView!.getComputedStyle(ripple).backgroundColor, 'rgb(51, 75, 104)');
  });

  it('shortens inline citations for the current item and its parent only', async function () {
    const get = Zotero.Items.get;
    const parent = { id: 901, getField: () => 'Current paper full title', isAttachment: () => false };
    const current = { id: 902, parentID: 901, isAttachment: () => true };
    const sibling = { id: 903, parentID: 901, isAttachment: () => true };
    const other = { id: 904, getField: () => 'Other paper full title', isAttachment: () => false };
    (Zotero.Items as any).get = (id: number) => ({ 901: parent, 902: current, 903: sibling, 904: other })[id];
    try {
      shell.innerHTML = await renderMarkdown('Inline [cite:902:2] [cite:901:3] [cite:904:4] [cite:903:5] [cite:901]', 902);
      const labels = [...shell.querySelectorAll('.zaibar-cite')].map((entry) => entry.textContent);
      assert.deepEqual(labels.slice(0, 3), ['p.2', 'p.3', 'Other paper full title · p.4']);
      assert.include(labels[3], 'Current paper full title', 'a sibling file remains distinguishable');
      assert.notInclude(labels[4], 'Current paper full title');
      const header = await renderMarkdown('[cite:901]', 902);
      assert.include(header, 'Current paper full title', 'standalone paper headers keep their title');
    } finally {
      Zotero.Items.get = get;
    }
  });

  it('opens the default citation file on click and chooses a file only on right click', async function () {
    const get = Zotero.Items.get;
    const open = Zotero.Reader.open;
    const debug = Zotero.debug;
    const diagnostics: string[] = [];
    (Zotero as any).debug = (message: unknown) => diagnostics.push(String(message));
    const first = {
      id: 912,
      parentID: 911,
      attachmentReaderType: 'pdf',
      attachmentContentType: 'application/pdf',
      isAttachment: () => true,
      isRegularItem: () => false,
      getField: () => 'First',
    };
    const best = { ...first, id: 913, getField: () => 'Default' };
    const html = { ...first, id: 914, attachmentReaderType: 'snapshot', attachmentContentType: 'text/html' };
    const parent = {
      id: 911,
      isAttachment: () => false,
      isRegularItem: () => true,
      getAttachments: () => [912, 913, 914],
      getBestAttachment: async () => best,
    };
    const opened: any[] = [];
    const waitForDialog = async () => {
      for (let i = 0; i < 40; i++) {
        const dialog = doc.querySelector<HTMLElement>('.zaibar-modal-dialog');
        if (dialog) return dialog;
        await wait(10);
      }
      throw new Error(`Expected Svelte modal dialog to appear.\n${diagnostics.join('\n')}`);
    };
    (Zotero.Items as any).get = (id: number) => ({ 911: parent, 912: first, 913: best, 914: html })[id];
    (Zotero.Reader as any).open = async (...args: any[]) => {
      opened.push(args);
    };
    try {
      shell.innerHTML = '<span class="zaibar-cite" data-item-id="911" data-page="3">p.3</span>';
      attachMarkdownHandlers(shell);
      const pill = shell.firstElementChild!;
      pill.dispatchEvent(new doc.defaultView!.MouseEvent('click', { bubbles: true }));
      await wait(15);
      assert.isNull(doc.querySelector('.zaibar-modal-dialog'));
      assert.deepEqual(opened[0], [913, { pageIndex: 2 }, { allowDuplicate: false }]);

      // Zotero 7 on macOS retargets a button-up contextmenu as a keyboard shortcut.
      const rightClick = new doc.defaultView!.MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, buttons: 2 });
      pill.dispatchEvent(rightClick);
      const dialog = await waitForDialog();
      const options = dialog.querySelectorAll<HTMLButtonElement>('.zaibar-modal-option');
      assert.lengthOf(options, 3);
      assert.equal(options[1].getAttribute('aria-selected'), 'true', 'default attachment starts selected');
      options[0].click();
      dialog.querySelector<HTMLButtonElement>('[data-action="confirm"]')!.click();
      await wait(15);
      assert.isNull(doc.querySelector('.zaibar-modal-dialog'));
      assert.equal(opened[1][0], 912);
      assert.isUndefined(opened[1][1], 'choosing a different file must not reuse the default file page');

      await openCitation(914, 10);
      assert.isUndefined(opened[2][1], 'non-PDFs receive no invented page');

      const cancelled = openCitation(912, 3, true);
      const cancelDialog = await waitForDialog();
      cancelDialog.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click();
      await cancelled;
      assert.isNull(doc.querySelector('.zaibar-modal-dialog'));
      assert.lengthOf(opened, 3, 'cancelling the chooser opens nothing');
    } finally {
      closeChatDialogsForShutdown();
      Zotero.Items.get = get;
      Zotero.Reader.open = open;
      Zotero.debug = debug;
    }
  });

  it('renders skin-aware Svelte confirm and select modals and cleans up on abort and shutdown', async function () {
    try {
      const confirmPromise = openChatConfirmDialog(doc, {
        title: 'Confirm title',
        message: 'Confirm body',
        actions: [
          { id: 'primary', label: 'Proceed', variant: 'primary' },
          { id: 'secondary', label: 'Alternative', variant: 'secondary' },
          { id: 'cancel', label: 'Cancel', variant: 'cancel' },
        ],
      });
      const host = doc.querySelector<HTMLElement>('.zaibar-modal-host')!;
      assert.isOk(host.getAttribute('data-zaibar-skin'), 'modal host carries active skin attribute');
      host.querySelector<HTMLButtonElement>('[data-action="secondary"]')!.click();
      assert.equal(await confirmPromise, 'secondary');
      assert.isNull(doc.querySelector('.zaibar-modal-host'));

      const selectPromise = openChatSelectDialog(doc, {
        title: 'Choose',
        message: 'Pick one',
        options: ['Alpha', 'Beta', 'Gamma'],
        defaultIndex: 0,
      });
      doc.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      doc.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      assert.equal(await selectPromise, 1);

      const imageConfirm = promptModelImageUnsupported(doc);
      doc.querySelector<HTMLButtonElement>('.zaibar-modal-dialog [data-action="send-text"]')!.click();
      assert.isTrue(await imageConfirm);

      const imageCancel = promptModelImageUnsupported(doc);
      doc.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.isFalse(await imageCancel);

      const controller = new doc.defaultView!.AbortController();
      const aborted = openChatSelectDialog(doc, { title: 'Abort', message: 'Pending', options: ['One'] }, controller.signal);
      assert.isOk(doc.querySelector('.zaibar-modal-dialog'));
      controller.abort();
      assert.isUndefined(await aborted);
      assert.isNull(doc.querySelector('.zaibar-modal-host'));

      const shutdownPromise = openChatConfirmDialog(doc, {
        title: 'Shutdown',
        message: 'Pending',
        actions: [{ id: 'ok', label: 'OK', variant: 'primary' }],
      });
      assert.isOk(doc.querySelector('.zaibar-modal-dialog'));
      closeChatDialogsForShutdown();
      assert.isUndefined(await shutdownPromise);
      assert.isNull(doc.querySelector('.zaibar-modal-host'));
    } finally {
      closeChatDialogsForShutdown();
    }
  });

  it('confirms the focused attachment when keyboard focus moves without a click', async function () {
    try {
      const choice = openChatSelectDialog(doc, { title: 'Choose', message: 'Attachment', options: ['A.pdf', 'B.pdf'] });
      const option = doc.querySelector<HTMLButtonElement>('.zaibar-modal-option[data-index="1"]')!;
      option.focus();
      assert.strictEqual(doc.activeElement, option);
      option.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      assert.equal(await choice, 1);
    } finally {
      closeChatDialogsForShutdown();
    }
  });

  it('routes keys only to the top dialog and restores focus after dismissal or background abort', async function () {
    const choose = (signal?: AbortSignal) => openChatSelectDialog(doc, { title: 'Pick', message: 'File', options: ['A', 'B'] }, signal);
    const key = (key: string, shiftKey = false) =>
      doc.activeElement!.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
    const start = doc.createElement('button');
    shell.append(start);
    start.focus();
    try {
      const controller = new doc.defaultView!.AbortController();
      const first = choose(controller.signal);
      const originalOption = doc.activeElement;
      const second = choose();
      const topOption = doc.activeElement;
      key('Tab', true);
      assert.equal(doc.activeElement?.getAttribute('data-action'), 'confirm');
      key('Tab');
      assert.strictEqual(doc.activeElement, topOption);
      key('ArrowDown');
      key('Escape');
      assert.isUndefined(await second);
      assert.lengthOf(doc.querySelectorAll('.zaibar-modal-dialog'), 1);
      assert.strictEqual(doc.activeElement, originalOption);
      assert.equal(originalOption!.getAttribute('aria-selected'), 'true');
      const third = choose();
      const foreground = doc.activeElement;
      controller.abort();
      assert.isUndefined(await first);
      assert.strictEqual(doc.activeElement, foreground);
      key('ArrowDown');
      key('Enter');
      assert.equal(await third, 1);
      assert.strictEqual(doc.activeElement, start);
    } finally {
      closeChatDialogsForShutdown();
    }
  });

  it('recognizes clicks within a Shadow DOM menu and closes on outside clicks', function () {
    const shadow = shell.attachShadow({ mode: 'open' });
    const target = doc.createElement('div');
    shadow.appendChild(target);
    setupMenu(true, target);
    enter();
    menu!.dispatchEvent(new doc.defaultView!.MouseEvent('click', { bubbles: true, composed: true }));
    assert.isTrue(menu?.isConnected);
    shell.dispatchEvent(new doc.defaultView!.MouseEvent('click', { bubbles: true, composed: true }));
    assert.isFalse(menu?.isConnected);
  });

  it('anchors drop-up choices two pixels above a bottom-aligned composer button', async function () {
    shell.style.cssText = 'position:fixed;left:120px;bottom:20px;width:260px;display:flex;flex-direction:column';
    const composer = doc.createElement('div');
    composer.style.cssText = 'position:relative;display:flex;flex-direction:column';
    shell.appendChild(composer);
    for (const align of ['center', 'left'] as const) {
      const fixture = mountTestMenu(composer, false, {
        menuId: 'geometry-fixture',

        dropUp: true,
        align,
        presentation: { menu: 'thinking-effort-dropdown', title: 'title', item: 'item', minWidth: '104px' },
        groups: [
          {
            title: 'Thinking',
            items: [
              { id: 'low', label: 'Low' },
              { id: 'high', label: 'High' },
            ],
          },
        ],
      });
      const { anchor } = fixture;
      anchor.style.cssText = 'display:block;height:28px;width:40px';
      const originalAnchor = anchor.getBoundingClientRect();
      fixture.open();
      const popup = fixture.menu()!;
      await wait(240);
      const menuRect = popup.getBoundingClientRect(),
        buttonRect = anchor.getBoundingClientRect();
      assert.closeTo(buttonRect.top, originalAnchor.top, 0.5, 'inserting a menu must not move its button');
      assert.closeTo(menuRect.bottom, buttonRect.top - 2, 0.5, 'menu must not be displaced by its own height');
      if (align === 'center') {
        assert.closeTo(menuRect.left + menuRect.width / 2, buttonRect.left + buttonRect.width / 2, 0.5);
        shell.style.left = '30px';
        await wait(100);
        assert.closeTo(popup.getBoundingClientRect().left, 8, 0.5, 'keep a viewport gutter when centering would clip the menu');
        shell.style.left = '120px';
      } else assert.closeTo(menuRect.left, buttonRect.left, 0.5);
      fixture.destroy();
    }
  });

  it('removes the next message reference immediately when the reader selection is cancelled', async function () {
    const id = `selection-cancel-${Date.now()}`;
    const originalSelection = addon.data.selection;
    const originalSend = addon.chatManager.sendChatRequest;
    const requests: any[] = [];
    let position: any = { pageIndex: 0 };
    const sessionPage = getChatUI(doc).sessionPage(shell, {
      sidebar: true,
      t: getString,
      turnLabel: String,
      translationLabel: String,
    });
    const messages = sessionPage.messageContainer;
    const binding = bindSessionPageToStore(id, sessionPage);
    addon.data.selection = {
      text: 'Selected reference',
      currentReader: { tabID: id, _internalReader: { getSelectionPosition: () => position } } as any,
      contextPromise: Promise.resolve(['before', 'Selected reference', 'after']),
    };
    addon.chatManager.sendChatRequest = async (request) => {
      requests.push(request);
    };
    const api = mountInputArea(shell, id, { sourceTabId: id, resolveMessageContainer: () => messages });
    const wrapper = api.element;
    const textarea = wrapper.querySelector('textarea')!;
    async function send(text: string) {
      textarea.value = text;
      textarea.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
      textarea.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await wait(30);
    }
    try {
      await send('First question');
      assert.equal(requests[0].selectionSnapshot.text, 'Selected reference');
      assert.lengthOf(messages.querySelectorAll('.chat-reference-card'), 1);
      position = null;
      await send('Follow-up without a reference');
      assert.lengthOf(requests, 2);
      assert.isUndefined(requests[1].selectionSnapshot.text);
      assert.isUndefined(requests[1].selectionSnapshot.contextPromise);
      assert.lengthOf(messages.querySelectorAll('.chat-reference-card'), 1, 'The historical message keeps its reference');
      assert.isNull(messages.lastElementChild!.querySelector('.chat-reference-card'));
      assert.equal(wrapper.dataset.selectionHintVisible, 'false');
    } finally {
      api.dispose();
      binding.dispose();
      chatStreamStore.deleteSession(id);
      sessionPage.destroy();
      addon.data.selection = originalSelection;
      addon.chatManager.sendChatRequest = originalSend;
      addon.chatManager.sessionsMap.delete(id);
      addon.data.inputDraftTexts.delete(id);
    }
  });

  it('renders the thinking effort icon alongside its label in the shared composer', function () {
    const id = `thinking-effort-${Date.now()}`;
    const api = mountInputArea(shell, id, { register: false });
    const wrapper = api.element;
    try {
      const button = wrapper.querySelector('.input-thinking-btn')!;
      const icon = button.querySelector('svg.lucide-sparkles');
      assert.equal(icon?.namespaceURI, 'http://www.w3.org/2000/svg');
      assert.isNotEmpty(button.textContent?.trim());
    } finally {
      api.dispose();
      addon.chatManager.sessionsMap.delete(id);
    }
  });

  it('renders the context usage ring to the left of the model selector and updates arc and hover details', function () {
    const id = `context-ring-${Date.now()}`;
    const freshId = `context-ring-empty-${Date.now()}`;
    const api = mountInputArea(shell, id, { register: false });
    const wrapper = api.element;
    try {
      const ring = wrapper.querySelector<HTMLElement>('.input-context-tokens')!;
      const model = wrapper.querySelector<HTMLElement>('.model-info-container')!;
      const svg = ring.querySelector('svg.input-context-ring')!;
      const progress = ring.querySelector<SVGElement>('.input-context-ring-progress')!;

      assert.strictEqual(ring.nextElementSibling, model, 'context ring must sit immediately left of the model selector');
      assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg');
      assert.equal(progress.namespaceURI, 'http://www.w3.org/2000/svg');
      assert.lengthOf(svg.querySelectorAll('circle'), 2, 'ring must render only track and progress circles without a center dot');
      assert.equal(ring.dataset.state, 'empty');
      assert.equal(progress.style.opacity, '0');

      api.setContextTokens(id, contextTokenInfo({ promptTokens: 200, completionTokens: 50, totalTokens: 250 }, 1000), 1000);
      assert.equal(ring.dataset.state, 'active');
      assert.equal(ring.dataset.level, 'normal');
      assert.equal(ring.getAttribute('aria-valuenow'), '25');
      assert.equal(progress.style.opacity, '1');
      assert.closeTo(Number(progress.getAttribute('stroke-dashoffset')), 2 * Math.PI * 6 * 0.75, 0.05);

      ring.dispatchEvent(new doc.defaultView!.MouseEvent('mouseenter'));
      const popover = wrapper.querySelector<HTMLElement>('.input-context-popover')!;
      assert.isNotNull(popover);
      assert.equal(popover.querySelector('.input-context-popover-title')?.textContent, getString('token-usage-context-title'));
      assert.equal(
        popover.querySelector('.input-context-popover-usage')?.textContent,
        getString('token-usage-used', { args: { usage: '250 / 1.0K' } })
      );
      assert.equal(popover.querySelector('.input-context-popover-value')?.textContent, '25%');
      assert.include(popover.querySelector('.input-context-popover-io')?.textContent ?? '', '200');
      assert.include(popover.querySelector('.input-context-popover-io')?.textContent ?? '', '50');
      ring.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.isNull(wrapper.querySelector('.input-context-popover'));

      api.setContextTokens(id, contextTokenInfo({ totalTokens: 850 }, 1000), 1000);
      assert.equal(ring.dataset.level, 'warning');
      api.setContextTokens(id, contextTokenInfo({ totalTokens: 960 }, 1000), 1000);
      assert.equal(ring.dataset.level, 'danger');

      api.setContextTokens(
        id,
        contextTokenInfo(
          {
            promptTokens: 350,
            completionTokens: 90,
            totalTokens: 440,
            cumulative: { promptTokens: 450, completionTokens: 120, totalTokens: 570 },
            context: { promptTokens: 200, completionTokens: 50, totalTokens: 250 },
            contextWindow: 1000,
          },
          undefined
        ),
        undefined
      );
      assert.equal(ring.dataset.state, 'active');
      assert.equal(progress.style.opacity, '1');
      ring.dispatchEvent(new doc.defaultView!.MouseEvent('mouseenter'));
      const codexPopover = wrapper.querySelector<HTMLElement>('.input-context-popover')!;
      assert.equal(codexPopover.querySelector('.input-context-popover-title')?.textContent, getString('token-usage-context-title'));
      assert.equal(
        codexPopover.querySelector('.input-context-popover-usage')?.textContent,
        getString('token-usage-used', { args: { usage: '250 / 1.0K' } })
      );
      assert.equal(codexPopover.querySelector('.input-context-popover-value')?.textContent, '25%');
      assert.include(codexPopover.querySelector('.input-context-popover-io')?.textContent ?? '', '200');
      assert.include(codexPopover.querySelector('.input-context-popover-io')?.textContent ?? '', '50');

      api.setContext({ sessionId: freshId, sessionKind: 'article' });
      assert.equal(ring.dataset.state, 'empty');
      assert.equal(progress.style.opacity, '0');
    } finally {
      api.dispose();
      assert.isFalse(wrapper.isConnected);
      assert.isNull(shell.querySelector('.input-context-popover'));
      addon.chatManager.sessionsMap.delete(id);
      addon.chatManager.sessionsMap.delete(freshId);
    }
  });

  it('groups enabled models and refreshes both selectors after the host changes the active model', function () {
    const original = addon.data.userProviderConfigV2;
    const config = {
      active: { providerId: 'one', modelId: 'a' },
      addedProviders: { one: { name: 'First provider' }, two: { name: 'Second provider' } },
      addedModels: [
        { providerId: 'one', id: 'a', name: 'First model', family: 'gpt' },
        { providerId: 'one', id: 'b', name: 'Disabled model', family: 'gpt', enabled: false },
        { providerId: 'two', id: 'c', name: 'Third model', family: 'gpt' },
      ],
    };
    const handles: InputAreaHandle[] = [];
    const ids = ['selector-first', 'selector-second'];
    try {
      addon.data.userProviderConfigV2 = config as any;
      for (const id of ids) {
        handles.push(mountInputArea(shell, id, { register: false }));
      }
      const triggers = handles.map((handle) => handle.element.querySelector<HTMLButtonElement>('.model-info-container')!);
      triggers[0].click();
      const labels = (selector: string) =>
        Array.from(shell.querySelectorAll(selector), (node) => node.getAttribute('aria-label') ?? node.textContent?.trim());
      assert.deepEqual(labels('.model-dropdown-group-title'), ['First provider', 'Second provider']);
      assert.deepEqual(labels('.model-dropdown-group-list button'), ['First model', 'Third model']);
      assert.deepEqual(labels('.model-dropdown-item.selected'), ['First model']);
      assert.deepEqual(labels('.model-dropdown-group-list button > span:last-child'), ['First model', 'Third model']);
      config.active = { providerId: 'two', modelId: 'c' };
      refreshAllModelInfoAnchors();
      assert.isNull(shell.querySelector('.model-dropdown-menu'));
      assert.deepEqual(labels('.model-info-label-text'), ['Third model', 'Third model']);
      triggers[1].click();
      assert.deepEqual(labels('.model-dropdown-item.selected'), ['Third model']);
    } finally {
      for (const handle of handles) handle.dispose();
      for (const id of ids) addon.chatManager.sessionsMap.delete(id);
      addon.data.userProviderConfigV2 = original;
      refreshAllModelInfoAnchors();
    }
    assert.isNull(shell.querySelector('.model-dropdown-menu'));
  });

  it('invokes dropdown footer actions when closing the menu', function () {
    let calls = 0;
    const footerMenu = mountTestMenu(shell, false, {
      menuId: 'footer-action-fixture',
      groups: [{ items: [{ id: 'item', label: 'Item' }] }],
      footer: { label: 'Add model', action: () => calls++ },
    });
    try {
      footerMenu.anchor.click();
      const addButton = footerMenu.menu()?.querySelector<HTMLButtonElement>('.model-dropdown-add-button');
      assert.exists(addButton, 'footer button renders inside the menu');
      addButton!.click();
      assert.isNull(footerMenu.menu(), 'clicking the footer button closes the menu');
      assert.equal(calls, 1, 'footer action still runs after closing the menu');
    } finally {
      footerMenu.destroy();
    }
  });

  it('opens fixed workspace mode menus for inspection while keeping their choices disabled', function () {
    const ids = [`fixed-menu-${Date.now()}`, `article-menu-${Date.now()}`];
    const shadow = shell.attachShadow({ mode: 'open' });
    const api = mountInputArea(shadow, ids[0], { sessionKind: 'global-agent', chatModeAdjustable: false, register: false });
    const wrapper = api.element;
    const button = wrapper.querySelector<HTMLElement>('.input-chat-mode-btn')!;
    try {
      assert.notEqual(button.getAttribute('aria-disabled'), 'true', 'the menu trigger must remain available');
      button.dispatchEvent(new doc.defaultView!.MouseEvent('mouseenter'));
      assert.isNull(shadow.querySelector('.chat-mode-dropdown'));
      button.click();
      let popup = shadow.querySelector('.chat-mode-dropdown')!;
      assert.isNotNull(popup);
      assert.lengthOf(popup.querySelectorAll('button:disabled'), 3);
      assert.equal(popup.querySelector('.is-selected')?.textContent, 'Agent');
      api.setContext({ sessionId: ids[1], sessionKind: 'article', chatModeAdjustable: true });
      button.click();
      popup = shadow.querySelector('.chat-mode-dropdown')!;
      assert.isNotNull(popup);
      assert.lengthOf(popup.querySelectorAll('button:enabled'), 3, 'article modes remain selectable');
      popup.querySelectorAll<HTMLButtonElement>('button')[1].click();
      assert.equal(addon.chatManager.sessionsMap.get(ids[1])?.chatMode, 'full-text');
      assert.equal(button.getAttribute('aria-expanded'), 'false');
      button.click();
      const effort = wrapper.querySelector<HTMLButtonElement>('.input-thinking-btn')!;
      effort.click();
      assert.isNull(shadow.querySelector('.chat-mode-dropdown'));
      const options = shadow.querySelectorAll<HTMLButtonElement>('.thinking-effort-dropdown-item');
      assert.isAbove(options.length, 1);
      effort.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, composed: true }));
      assert.strictEqual(shadow.activeElement, options[0]);
      options[1].click();
      assert.equal(effort.textContent?.trim(), options[1].textContent?.trim());
      assert.isNull(shadow.querySelector('.thinking-effort-dropdown'));
    } finally {
      api.dispose();
      for (const id of ids) addon.chatManager.sessionsMap.delete(id);
    }
  });

  it('uses XML-safe shared option controls and respects disabled options', function () {
    let selected = 0;
    controller = mountTestMenu(shell, true, {
      menuId: 'shared-menu-fixture',
      groups: [
        {
          items: [
            { id: 'disabled', label: 'Disabled', disabled: true, onClick: () => selected++ },
            { id: 'enabled', label: 'Enabled', onClick: () => selected++ },
          ],
        },
      ],
    });
    anchor = controller.anchor;
    enter();
    const buttons = menu!.querySelectorAll('button');
    assert.lengthOf(buttons, 2);
    assert.equal(buttons[0].namespaceURI, 'http://www.w3.org/1999/xhtml');
    assert.isTrue((buttons[0] as HTMLButtonElement).disabled);
    buttons[0].dispatchEvent(new doc.defaultView!.MouseEvent('click', { bubbles: true }));
    assert.equal(selected, 0);
    buttons[1].dispatchEvent(new doc.defaultView!.MouseEvent('click', { bubbles: true }));
    assert.equal(selected, 1);
    assert.isFalse(menu!.isConnected);
    controller.open();
    assert.isTrue(controller.menu()!.isConnected);
  });

  it('uses the shared copy feedback in a code header and preserves the selection on mouse down', async function () {
    const ui = getChatUI(doc);
    let copies = 0;
    const destroy = ui.codeHeader(shell, {
      ...windowServices,
      language: 'js',
      copy: () => {
        copies++;
        return true;
      },
    });
    let markdown: boolean | undefined;
    const popup = ui.selection(shell, {
      anchor: anchor.getBoundingClientRect(),
      skin: registerChatSkinRoot,
      t: getString,
      copy: (value) => {
        markdown = value;
      },
      close: () => {},
    });
    try {
      const code = shell.querySelector<HTMLButtonElement>('.chat-code-copy')!;
      assert.equal(shell.querySelector('.chat-code-language')?.textContent, 'js');
      assert.exists(code.querySelector('svg'));
      code.click();
      await wait(20);
      assert.equal(copies, 1);
      assert.isTrue(code.classList.contains('is-copied'));
      assert.equal(code.title, getString('chat-selection-copy-copied'));
      assert.lengthOf(code.querySelectorAll('svg'), 1);
      const button = shell.querySelector<HTMLButtonElement>('.chat-selection-copy-button')!;
      const event = new doc.defaultView!.MouseEvent('mousedown', { bubbles: true, cancelable: true });
      button.dispatchEvent(event);
      assert.isTrue(event.defaultPrevented);
      button.click();
      await wait(20);
      assert.isTrue(markdown);
      assert.equal(button.dataset.copied, 'true');
      assert.isTrue(button.disabled);
      assert.isTrue(popup.contains(button));
    } finally {
      destroy();
      popup.destroy();
    }
    assert.isNull(shell.querySelector('button'));
  });

  it('shows citation details outside the message and releases the popup on stream replacement', async function () {
    shell.innerHTML = '<span class="zaibar-cite" data-page="3" data-page-range="3-5" data-line="10">p.3</span>';
    attachMarkdownHandlers(shell);
    const pill = shell.firstElementChild!;
    try {
      pill.dispatchEvent(new doc.defaultView!.MouseEvent('mouseenter'));
      assert.isTrue(pill.hasAttribute('data-zaibar-view'), 'hover mounts a view');
      for (let i = 0; i < 40 && !doc.querySelector('.chat-citation-popover'); i++) await wait(25);
      const tip = doc.querySelector('.chat-citation-popover')!;
      assert.exists(tip, 'tooltip must appear after the hover delay');
      assert.include(tip.textContent, 'p.3-5');
      assert.include(tip.textContent, 'L.10');
      assert.equal(pill.textContent, 'p.3');
    } finally {
      updateMarkdownContent(shell, '<p>Next block</p>', attachMarkdownHandlers);
    }
    assert.isNull(doc.querySelector('.chat-citation-popover'));
  });

  it('settles interrupted history animations without leaving input disabled', async function () {
    const history = createChatHistoryController();
    const workspace = getChatUI(doc).workspace(shell, false);
    const { inputHost, historyHost } = workspace;
    workspace.select('fixture');
    historyHost.dataset.sessionId = 'fixture';
    historyHost.appendChild(doc.createElement('div'));
    const session = { id: 'fixture', kind: 'article', pending: {} } as Session;
    const view = { workspace, updateActions: () => {}, refresh: () => {}, layout: () => {} };
    history.visible = true;
    history.update(session, view);
    history.visible = false;
    history.update(session, view);
    history.update(session, view);
    await wait(230);
    assert.equal(inputHost.style.display, 'block');
    assert.equal(inputHost.style.pointerEvents, '');
    assert.isFalse(history.animating);
    history.dispose();
    workspace.destroy();
  });

  it('retains literal Markdown, ordered-list starts, nested lists and safe code fences', function () {
    assert.equal(htmlToMarkdown('<p>*literal*</p>'), '\\*literal\\*');
    assert.match(htmlToMarkdown('<ol start="3"><li>Third</li></ol>'), /^3\.\s+Third$/);
    assert.include(htmlToMarkdown('<ul><li>Parent<ul><li>Child</li></ul></li></ul>'), 'Child');
    const markdown = htmlToMarkdown('<pre><code>first\n```\nlast</code></pre>');
    assert.match(markdown, /^````\n/);
    assert.match(markdown, /\n````$/);
    assert.equal(htmlToMarkdown('<p>Keep<span data-zaibar-copy-ignore="true">Remove</span></p>'), 'Keep');
  });
});
