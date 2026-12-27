import { openCapturePreview } from '../../src/modules/capture';
import { createImageViewer } from '../../src/ui/hosts/chat/imagePreview';
import { mountChatHeader, refreshChatHeader, disposeChatHeader } from '../../src/ui/hosts/chat/chatHeader';
import { assert } from 'chai';
import { config } from '../../package.json';
import { getChatUI, chatContentUrl } from '../../src/runtime/chatRuntime';
import { clearChatMessages, disposeChatMessage, registerChatMessageList } from '../../src/ui/hosts/chat/messages';
import { mountInputArea, type InputAreaHandle } from '../../src/ui/hosts/chat/inputArea';
import { mountChatHistoryPanel } from '../../src/ui/hosts/chat/chatHistoryPanel';
import { Session } from '../../src/modules/chatManager';
import { createSkinPreview, onLLMStreamStartV2, onLLMStreamUpdateV2, onLLMStreamEndV2 } from '../../src/ui/hosts/chat/chatUI';
import { getString } from '../../src/utils/locale';
import { registerChatSkinRoot } from '../../src/utils/chatSkin';

describe('Svelte chat views in isolated Zotero', function () {
  const wait = (ms = 20) => Zotero.Promise.delay(ms);

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
  });

  it('preserves the shared composer and lays out the active page through history and host switches', async function () {
    const win = Zotero.getMainWindow();
    const doc = win.document;
    const manager = addon.chatManager;
    const findInput = () => doc.getElementById('zaibar-sidepane-shared-input')?.shadowRoot?.querySelector('textarea');
    async function until(ready: () => boolean) {
      for (let i = 0; i < 150; i++) {
        if (ready()) return;
        await wait(30);
      }
      assert.fail('workspace transition did not settle');
    }
    const initial = findInput()!;
    assert.exists(initial, 'startup sidebar input');
    const active = () =>
      doc.querySelector('#zaibar-sidepane-deck > [data-active="true"] #ai-bar-chat-root')?.shadowRoot?.querySelector('.message-container');
    const messages = active()!;
    assert.isAbove(messages.getBoundingClientRect().height, 40);
    assert.isAbove(initial.getBoundingClientRect().height, 10);
    const button = doc.getElementById('zaibar-sidepane-history-button') as HTMLButtonElement;
    const panel = doc.getElementById('zaibar-sidepane-history')!;
    const openFind = (field: Element, container: Element) => {
      const view = field.ownerDocument.defaultView!;
      field.dispatchEvent(new view.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, composed: true, bubbles: true, cancelable: true }));
      const root = container.getRootNode() as Document | ShadowRoot;
      const bar = root.querySelector<HTMLElement>('.chat-find-bar');
      assert.exists(bar, 'composer opens find inside the active session');
      assert.isAbove(bar!.getBoundingClientRect().height, 20);
      return bar!;
    };
    const fixture = doc.createElement('p');
    fixture.textContent = 'Find in the active conversation';
    messages.append(fixture);
    const bar = openFind(initial, messages);
    const searchInput = bar.querySelector('input')!;
    searchInput.value = 'active conversation';
    searchInput.dispatchEvent(new win.Event('input', { bubbles: true }));
    assert.equal(bar.querySelector('.chat-find-count')!.textContent, '1/1');
    fixture.remove();
    button.click();
    await until(() => panel.dataset.visible === 'true' && !button.disabled);
    assert.exists(panel.querySelector('.zaibar-history-panel'));
    assert.isFalse(bar.isConnected, 'history closes the chat search');
    button.click();
    await until(() => panel.dataset.visible === 'false' && !button.disabled);
    assert.strictEqual(initial, findInput());
    assert.strictEqual(messages, active());
    const draft = initial.value;
    const setDraft = (text: string) => {
      const field = findInput()!;
      field.value = text;
      field.dispatchEvent(new win.Event('input', { bubbles: true }));
    };
    const deck = doc.getElementById('zaibar-sidepane-deck')!;
    const growth = () => parseFloat(deck.style.getPropertyValue('--chat-input-growth'));
    const originalHeight = initial.getBoundingClientRect().height;
    setDraft('line\n'.repeat(12));
    await until(() => growth() > 50);
    assert.isAtMost(initial.getBoundingClientRect().height, 112.5);
    setDraft('workspace test draft');
    await until(() => growth() < 1 && Math.abs(initial.getBoundingClientRect().height - originalHeight) < 1);
    try {
      (doc.getElementById('zaibar-sidepane-host-switch-button') as HTMLButtonElement).click();
      await until(
        () => manager.getCurrentHostMode() === 'window' && !!manager.chatWindow?.document.querySelector('.zaibar-window-shared-input textarea')
      );
      const popup = manager.chatWindow!.document;
      assert.isFalse(initial.isConnected);
      assert.equal(popup.querySelector<HTMLTextAreaElement>('.zaibar-window-shared-input textarea')?.value, 'workspace test draft');
      const popupMessages = popup.querySelector('.zaibar-window-deck .message-container')!;
      assert.isAbove(popupMessages.getBoundingClientRect().height, 40);
      const popupBar = openFind(popup.querySelector('.zaibar-window-shared-input textarea')!, popupMessages);
      popupBar.querySelector<HTMLButtonElement>('.chat-find-close')!.click();
      assert.isFalse(popupBar.isConnected);
    } finally {
      if (manager.getCurrentHostMode() === 'window') {
        manager.chatWindow!.document.querySelector<HTMLButtonElement>('.zaibar-window-host-switch')!.click();
        await until(() => manager.getCurrentHostMode() === 'sidebar' && !!findInput());
      }
      const saved = findInput()!.value;
      setDraft(draft);
      assert.equal(saved, 'workspace test draft');
      assert.equal(addon.data.sharedInputAreas.size, 1);
    }
  });

  it('uses live message actions and collapsible tool cards in the skin preview', async function () {
    const doc = Zotero.getMainWindow().document;
    const preview = createSkinPreview(doc);
    doc.documentElement.appendChild(preview);
    try {
      assert.lengthOf(preview.querySelectorAll('[data-chat-role=user]'), 2);
      const assistant = preview.querySelector('[data-chat-role=assistant]')!;
      assert.exists(assistant.querySelector('.chat-actions:not(.hidden)'));
      const toggle = preview.querySelector<HTMLButtonElement>('.tool-call-header')!;
      assert.equal(toggle.getAttribute('aria-expanded'), 'true');
      toggle.click();
      assert.equal(toggle.getAttribute('aria-expanded'), 'false');
      for (let i = 0; i < 100 && !assistant.querySelector('h1'); i++) await wait();
      assert.include(assistant.querySelector('h1')?.textContent, '长距离依赖');
    } finally {
      disposeChatMessage(preview);
      preview.remove();
    }
    assert.isNull(preview.querySelector('.tool-call-box'));
  });

  it('keeps the same header controls when a stream blocks switching windows', function () {
    const doc = Zotero.getMainWindow().document;
    const header = doc.createElement('div');
    doc.documentElement.appendChild(header);
    const id = 'busy-header-test';
    let created = 0;
    const tabs = mountChatHeader(header, 'window', {
      newChat: () => created++,
      history() {},
      previewVisible: () => false,
      showPreview() {},
      refresh() {},
    });
    try {
      const button = header.querySelector<HTMLButtonElement>('.zaibar-window-host-switch')!;
      assert.exists(button.querySelector('img'));
      assert.isFalse(button.disabled);
      const session = addon.chatManager.getOrCreateSession({ sessionId: id, kind: 'article' });
      session.pending.abortController = new AbortController();
      refreshChatHeader(tabs);
      assert.isTrue(button.disabled);
      session.pending.abortController = undefined;
      refreshChatHeader(tabs);
      assert.strictEqual(button, header.querySelector('.zaibar-window-host-switch'));
      assert.isFalse(button.disabled);
      header.querySelector<HTMLButtonElement>('.zaibar-window-new-chat')!.click();
      assert.equal(created, 1);
    } finally {
      disposeChatHeader(tabs);
      addon.chatManager.sessionsMap.delete(id);
      header.remove();
    }
  });

  it('updates the attachment strip and navigates both viewer hosts with the keyboard', async function () {
    const images = ['red', 'green'].map(
      (color) =>
        'data:image/svg+xml,' +
        encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="10"><rect fill="' + color + '" width="12" height="10"/></svg>')
    );

    const doc = Zotero.getMainWindow().document;
    const id = 'image-strip-test';
    const host = doc.createElement('div');
    doc.documentElement.append(host);
    const handle = mountInputArea(host, id, { register: false });
    const input = handle.element;
    const draft = handle.images;
    let preview: Window | undefined;
    try {
      for (let i = 0; i < 10; i++) draft.addImage(images[i % 2]);
      const strip = input.querySelector<HTMLElement>('.image-preview-strip')!;
      assert.lengthOf(strip.querySelectorAll('img'), 9);
      strip.querySelector<HTMLButtonElement>('button[title]')!.click();
      assert.equal(draft.getCount(), 8);
      assert.equal(strip.querySelector('img')?.src, images[1]);
      const viewer = createImageViewer(images, 99, doc.documentElement, doc);
      assert.include(viewer.overlay.textContent, '2 / 2');
      viewer.overlay.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      assert.include(viewer.overlay.textContent, '1 / 2');
      viewer.overlay.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape' }));
      assert.isFalse(viewer.overlay.isConnected);
      openCapturePreview(images, 1);
      for (let i = 0; i < 50; i++) {
        await wait(40);
        const windows = Services.wm.getEnumerator(null);
        while (windows.hasMoreElements()) {
          const candidate = windows.getNext() as Window;
          if (candidate.location?.href.includes('captureWindow.html')) preview = candidate;
        }
        if (preview?.document.getElementById('info')?.textContent) break;
      }
      assert.exists(preview);
      const popup = preview!.document;
      assert.equal(popup.getElementById('counter')?.textContent, '2 / 2');
      assert.equal(popup.getElementById('info')?.textContent, '12 × 10 px');
      popup.dispatchEvent(new preview!.KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      assert.equal(popup.getElementById('counter')?.textContent, '1 / 2');
      assert.equal(popup.getElementById('prev-btn')?.style.display, 'none');
      popup.getElementById('close-btn')!.click();
      await wait(80);
      assert.isTrue(preview!.closed);
    } finally {
      if (preview && !preview.closed) preview.close();
      handle.dispose();
      host.remove();
      addon.data.inputImages.delete(id);
      addon.chatManager.sessionsMap.delete(id);
    }
  });

  it('filters, renames, favorites and confirms deletion without passing the dismissal click through', async function () {
    const doc = Zotero.getMainWindow().document;
    const host = doc.createElement('div');
    doc.documentElement.appendChild(host);
    const original = addon;
    let changed: (() => void) | undefined;
    let activated = '';
    let currentDeleted = 0;
    const session = new Session('history-ui', { kind: 'global-agent' });
    session.conversationId = 'a';
    const items = ['a', 'b'].map((id) => ({ id, title: id, favorite: false, lastMessageAt: 100, turns: [{ userText: '**preview**' }] }));
    const manager = {
      listConversations: () => items,
      subscribeHistory(fn: () => void) {
        changed = fn;
        return () => (changed = undefined);
      },
      renameConversation(id: string, title: string) {
        items.find((i) => i.id === id)!.title = title;
        changed?.();
      },
      toggleFavorite(id: string) {
        const item = items.find((i) => i.id === id)!;
        item.favorite = !item.favorite;
        changed?.();
      },
      deleteConversation(_: Session, id: string) {
        items.splice(
          items.findIndex((i) => i.id === id),
          1
        );
        changed?.();
        return true;
      },
      activateConversation: () => true,
    };
    const click = async (selector: string) => {
      const node = host.querySelector<HTMLElement>(selector);
      assert.isOk(node, selector);
      node!.click();
      await wait();
    };
    const row = '[data-conversation-id="a"]';
    let dispose: (() => void) | undefined;
    try {
      (globalThis as any).addon = { data: original.data, chatManager: manager };
      dispose = mountChatHistoryPanel(host, session, {
        onClose() {},
        onActivate(id) {
          activated = id;
        },
        onCurrentDeleted() {
          currentDeleted++;
        },
      });
      assert.include(host.querySelector(row + ' small')!.textContent, 'preview');
      const rowRect = host.querySelector(row)!.getBoundingClientRect();
      const openRect = host.querySelector(row + ' .open')!.getBoundingClientRect();
      const titleRect = host.querySelector(row + ' .open span')!.getBoundingClientRect();
      const metaRect = host.querySelector(row + ' small')!.getBoundingClientRect();
      assert.isAtLeast(titleRect.top - rowRect.top, 6, 'history row keeps top padding above the title');
      assert.isAtLeast(rowRect.bottom - metaRect.bottom, 6, 'history row keeps bottom padding below the preview line');
      assert.isAtLeast(metaRect.top - titleRect.bottom, 1.5, 'history row separates the title and metadata lines');
      assert.isAtLeast(openRect.height, titleRect.height + metaRect.height + 1.5, 'history button is not clipped by Zotero button max-height');
      const before = host.querySelector(row);
      await click(row + ' .star');
      assert.strictEqual(host.querySelector(row), before);
      await click('.toolbar button:last-child');
      assert.lengthOf(host.querySelectorAll('[data-conversation-id]'), 1);
      for (const key of ['Escape', 'Enter']) {
        await click(row + ' button[aria-label="' + getString('history-rename') + '"]');
        const field = host.querySelector('input')!;
        field.value = 'Renamed';
        field.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
        field.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key, bubbles: true }));
        await wait();
        assert.equal(items[0].title, key === 'Escape' ? 'a' : 'Renamed');
      }
      await click(row + ' .delete');
      assert.equal(host.querySelector(row)?.getAttribute('data-confirm-delete'), 'true');
      await click(row + ' .open');
      assert.equal(activated, '');
      await click(row + ' .open');
      assert.equal(activated, 'a');
      session.pending.abortController = new AbortController();
      changed?.();
      await wait();
      assert.isTrue(host.querySelector<HTMLButtonElement>(row + ' .delete')!.disabled);
      session.pending.abortController = undefined;
      changed?.();
      await wait();
      await click(row + ' .delete');
      await click(row + ' .delete');
      assert.equal(currentDeleted, 1);
      await wait(220);
      assert.include(host.textContent, getString('history-empty-favorite'));
      dispose();
      assert.isUndefined(changed);
      assert.isNull(host.querySelector('.zaibar-history-panel'));
    } finally {
      dispose?.();
      host.remove();
      (globalThis as any).addon = original;
    }
  });

  async function checkStream(sidebar: boolean) {
    const main = Zotero.getMainWindow();
    const win = sidebar
      ? main
      : await new Promise<Window>((resolve) => {
          main.openDialog(
            'chrome://' + config.addonRef + '/content/chatWindow.html',
            '_blank',
            'chrome,centerscreen,resizable,dialog=no,width=620,height=490',
            { onBodyLoaded: resolve }
          );
        });
    const doc = win.document;
    const root = doc.createElement('div');
    (sidebar ? doc.documentElement : doc.getElementById('ai-bar-window-root')!).append(root);
    const ui = getChatUI(doc);
    const workspace = ui.workspace(root, sidebar);
    const id = 'svelte-chat-' + Date.now();
    const page = workspace.select(id);
    const scope = sidebar ? page.querySelector('#ai-bar-chat-root')!.attachShadow({ mode: 'open' }) : page;
    const sessionPage = ui.sessionPage(scope, {
      sidebar,
      t: getString,
      turnLabel: String,
      translationLabel: String,
      empty: {
        cursor: chatContentUrl + 'icons/favicon.svg',
        next() {},
        launch() {},
        read: () => ({
          key: id,
          hasTurns: false,
          showPoem: true,
          pending: false,
          clicked: false,
          revision: 1,
          poem: { text: '明月松间照，清泉石上流。', attribution: '王维' },
        }),
      },
    });
    const messages = sessionPage.messageContainer;
    registerChatSkinRoot(root);
    const release = registerChatMessageList(messages, sessionPage);
    const session = addon.chatManager.getOrCreateSession({ sessionId: id, kind: 'translation' });
    const oldMap = addon.data.sidePaneBodyMap;
    addon.data.sidePaneBodyMap ??= new Map();
    addon.data.sidePaneBodyMap.set(id, page);
    let api: InputAreaHandle | undefined;
    try {
      assert.strictEqual(ui, getChatUI(doc));
      if (!sidebar) assert.notStrictEqual(ui, getChatUI(main.document));
      assert.isUndefined((win as any).__zaibarUI);
      const empty = sessionPage.shell.querySelector<HTMLElement>('.chat-empty-state')!;
      assert.isOk(empty, 'EmptyState renders inside ChatSessionPage shell');
      sessionPage.refreshEmpty();
      assert.lengthOf(empty.querySelectorAll('.chat-empty-poem-segment'), 2);
      assert.equal(empty.querySelector('.chat-empty-poem-ending')?.textContent, '上流。');
      const probe = doc.createElement('div');
      messages.appendChild(probe);
      await wait();
      assert.isTrue(empty.hidden);
      probe.remove();
      await wait();
      assert.isFalse(empty.hidden);
      const inputTarget = sidebar ? workspace.inputHost.attachShadow({ mode: 'open' }) : workspace.inputHost;
      api = mountInputArea(inputTarget, id, { sessionKind: 'translation', resolveMessageContainer: () => messages });
      const input = api.element;
      const send = input.querySelector<HTMLButtonElement>('.input-send-btn')!;
      const abort = new win.AbortController();
      session.pending = {
        abortController: abort,
        shouldRenderUserBubble: true,
        displayUserText: '为什么注意力分数要除以维度的平方根？',
        displayReferenceText: 'Scaled Dot-Product Attention',
        isNewSource: true,
      };
      session.sourceLabel = 'Attention Is All You Need';
      onLLMStreamStartV2(session);
      assert.equal(send.dataset.mode, 'stop');
      api.setContext({ sessionId: id + '-other', sessionKind: 'article', sourceTabId: 'other', allowScreenshot: false });
      assert.equal(send.dataset.mode, 'send');
      assert.isTrue(input.querySelector<HTMLButtonElement>('.input-screenshot-btn')!.disabled);
      const inputArea = input.querySelector<HTMLElement>('.input-area')!;
      const hintSlot = inputArea.querySelector<HTMLElement>('.selection-hint-slot')!;
      const closedRadius = win.getComputedStyle(inputArea).borderTopLeftRadius;
      const closedRect = inputArea.getBoundingClientRect();
      api.updateSelectionHint('A selection', 'other');
      assert.equal(input.dataset.selectionHintVisible, 'true');
      const hintBar = inputArea.querySelector<HTMLElement>('.selection-hint-bar')!;
      assert.exists(hintBar, 'Selection hint bar lives inside .input-area so corners never snap');
      assert.include(hintBar.querySelector('.selection-hint-text')!.textContent, 'A selection');
      assert.equal(win.getComputedStyle(inputArea).borderTopLeftRadius, closedRadius, 'Opening the selection hint preserves the outer corner radius');
      assert.equal(win.getComputedStyle(hintBar).borderBottomWidth, '0px', 'No seam border between the hint bar and composer body');
      assert.closeTo(inputArea.getBoundingClientRect().bottom, closedRect.bottom, 1, 'Growing upward keeps the composer bottom anchored');
      if (!sidebar) {
        await wait(280);
        const openRect = inputArea.getBoundingClientRect();
        assert.equal(
          win.getComputedStyle(inputArea).borderTopLeftRadius,
          closedRadius,
          'Outer corner radius remains constant after the hint animation settles'
        );
        assert.closeTo(hintSlot.getBoundingClientRect().height, 28, 1, 'Selection hint slot expands to its full 28px height');
        assert.closeTo(openRect.bottom, closedRect.bottom, 1, 'Settled selection hint keeps the composer bottom anchored');
        assert.closeTo(openRect.top, closedRect.top - 28, 1, 'Settled selection hint expands upward by 28px');
      }
      api!.setContext({ sessionId: id, sessionKind: 'translation' });
      assert.equal(input.dataset.selectionHintVisible, 'false');
      assert.equal(send.dataset.mode, 'stop');
      assert.lengthOf(messages.querySelectorAll('.zaibar-thinking-placeholder-dot'), 3);
      assert.isOk(messages.querySelector('.chat-source-label'));
      assert.isOk(messages.querySelector('.chat-reference-card'));
      const reply = messages.querySelector<HTMLElement>('[data-chat-role="assistant"]')!;
      const segment = reply.querySelector('.chat-message-content');
      await onLLMStreamUpdateV2({ session, fullText: '缩放', force: true });
      await onLLMStreamUpdateV2({ session, fullText: '**缩放**可以避免点积随维度增大而变得过大，让 softmax 保留有效的梯度。', force: true });
      assert.strictEqual(reply.querySelector('.chat-message-content'), segment);
      assert.equal(segment!.querySelector('strong')?.textContent, '缩放');
      assert.isNull(reply.querySelector('.zaibar-thinking-placeholder'));
      send.click();
      assert.isTrue(abort.signal.aborted);
      onLLMStreamEndV2(session, undefined, true);
      assert.equal(send.dataset.mode, 'send');
      assert.isFalse(reply.querySelector('.chat-actions')!.classList.contains('hidden'));
      const retry = reply.querySelector<HTMLButtonElement>('.retry-action')!;
      assert.isFalse(retry.disabled);
      const other = workspace.select(id + '-other');
      assert.equal(page.style.display, 'none');
      assert.strictEqual(workspace.select(id), page);
      assert.strictEqual(reply.querySelector('.chat-message-content'), segment);
      assert.isTrue(input.isConnected);
      workspace.remove(id + '-other');
      assert.isFalse(other.isConnected);
      session.pending = {};
      onLLMStreamStartV2(session);
      assert.isTrue(retry.disabled);
      onLLMStreamEndV2(session, undefined, true);
      clearChatMessages(messages);
      await wait();
      assert.isFalse(reply.isConnected, 'cleared replies detach cleanly');
      assert.isNull(messages.querySelector('.chat-actions'), 'removed replies unmount');
    } finally {
      api?.dispose();
      release();
      sessionPage.destroy();
      workspace.destroy();
      root.remove();
      addon.data.sidePaneBodyMap.delete(id);
      addon.data.sidePaneBodyMap = oldMap;
      addon.chatManager.sessionsMap.delete(id);
      addon.chatManager.sessionsMap.delete(id + '-other');
      addon.data.inputDraftTexts.delete(id);
      if (!sidebar) win.close();
    }
  }

  it('streams and stops in the sidebar Shadow DOM', async function () {
    await checkStream(true);
  });

  it('streams and stops in the standalone chat window', async function () {
    await checkStream(false);
  });
});
