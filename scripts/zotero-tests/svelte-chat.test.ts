import { assert } from 'chai';
import { config } from '../../package.json';
import { getChatUI, chatContentUrl } from '../../src/components/chatRuntime';
import { watchChatMessages } from '../../src/components/chatBox';
import { InputArea, type InputAreaAPI } from '../../src/components/inputArea';
import { mountChatHistoryPanel } from '../../src/components/chatHistoryPanel';
import { Session } from '../../src/modules/chatManager';
import { onLLMStreamStartV2, onLLMStreamUpdateV2, onLLMStreamEndV2 } from '../../src/modules/chatUI';
import { getString } from '../../src/utils/locale';
import { registerChatSkinRoot } from '../../src/utils/chatSkin';

describe('Svelte chat views in isolated Zotero', function () {
  const wait = (ms = 20) => Zotero.Promise.delay(ms);

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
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
    const page = doc.createElement('div');
    const root = doc.createElement('div');
    root.id = 'ai-bar-chat-root';
    root.className = 'flex min-h-0 flex-1 flex-col';
    page.append(root);
    page.className = 'flex min-h-0 flex-1 flex-col';
    (sidebar ? doc.documentElement : doc.getElementById('ai-bar-window-root')!).append(page);
    const scope = sidebar ? root.attachShadow({ mode: 'open' }) : root;
    const messages = doc.createElement('div');
    messages.className = 'message-container flex flex-1 flex-col gap-4 overflow-auto';
    registerChatSkinRoot(root);
    scope.append(messages);
    const release = watchChatMessages(messages);
    const id = 'svelte-chat-' + Date.now();
    const session = addon.chatManager.getOrCreateSession({ sessionId: id, kind: 'translation' });
    const oldMap = addon.data.sidePaneBodyMap;
    addon.data.sidePaneBodyMap ??= new Map();
    addon.data.sidePaneBodyMap.set(id, page);
    let api: InputAreaAPI | undefined;
    try {
      const ui = getChatUI(doc);
      assert.strictEqual(ui, getChatUI(doc));
      if (!sidebar) assert.notStrictEqual(ui, getChatUI(main.document));
      assert.isUndefined((win as any).__zaibarChatUI);
      const empty = doc.createElement('div');
      scope.append(empty);
      const greeting = ui.mountEmpty(empty, { t: getString, cursor: chatContentUrl + 'icons/favicon.svg', next() {}, launch() {} });
      greeting.update({ text: '明月松间照，清泉石上流。', attribution: '王维' });
      assert.lengthOf(empty.querySelectorAll('.chat-empty-poem-segment'), 2);
      assert.equal(empty.querySelector('.chat-empty-poem-ending')?.textContent, '上流。');
      greeting.destroy();
      empty.remove();
      const input = InputArea(doc, id, { sessionKind: 'translation', resolveMessageContainer: () => messages });
      scope.append(input);
      addon.data.sharedInputAreas.add(input);
      api = (input as any)._inputAreaAPI;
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
      api!.setContext({ sessionId: id + '-other', sessionKind: 'article', sourceTabId: 'other', allowScreenshot: false });
      assert.equal(send.dataset.mode, 'send');
      assert.isTrue(input.querySelector<HTMLButtonElement>('.input-screenshot-btn')!.disabled);
      (input as any)._selectionHintAPI.update('A selection', 'other');
      assert.equal(input.dataset.selectionHintVisible, 'true');
      assert.include(input.querySelector('.selection-hint-text')!.textContent, 'A selection');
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
      assert.isOk(reply.querySelector('.retry-action'));
      messages.replaceChildren();
      await wait();
      assert.isNull(reply.querySelector('.chat-actions'), 'removed replies unmount');
    } finally {
      api?.dispose();
      release();
      page.remove();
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
