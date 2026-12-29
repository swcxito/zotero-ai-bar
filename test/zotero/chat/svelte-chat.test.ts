import { openCapturePreview } from '../../../src/modules/capture';
import { createImageViewer } from '../../../src/ui/hosts/chat/imagePreview';
import { mountChatHeader, refreshChatHeader, disposeChatHeader } from '../../../src/ui/hosts/chat/chatHeader';
import { assert } from 'chai';
import { config } from '../../../package.json';
import { getChatUI, chatContentUrl } from '../../../src/runtime/chatRuntime';
import {
  appendChatMessage,
  appendUserMessageBubble,
  clearChatMessages,
  disposeChatMessage,
  registerChatMessageList,
  removeChatMessage,
} from '../../../src/ui/hosts/chat/messages';
import { getPref, setPref } from '../../../src/utils/prefs';
import { refreshChatFontSize } from '../../../src/utils/chatFontSize';
import type { ChatBackend } from '../../../src/modules/chatBackend';
import { mountInputArea, type InputAreaHandle } from '../../../src/ui/hosts/chat/inputArea';
import { mountChatHistoryPanel } from '../../../src/ui/hosts/chat/chatHistoryPanel';
import { Session } from '../../../src/modules/chatManager';
import { createSkinPreview, onLLMStreamStartV2, onLLMStreamUpdateV2, onLLMStreamEndV2 } from '../../../src/ui/hosts/chat/chatUI';
import { getString } from '../../../src/utils/locale';
import { registerChatSkinRoot } from '../../../src/utils/chatSkin';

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

  it('unblocks the host switch only after the last request settles', async function () {
    const manager = addon.chatManager;
    const backend = manager as unknown as ChatBackend;
    const original = backend.stream;
    const button = Zotero.getMainWindow().document.getElementById('zaibar-sidepane-host-switch-button') as HTMLButtonElement;
    const ids = ['switch-request-a', 'switch-request-b'];
    let finishLast!: () => void;
    const last = new Promise<void>((resolve) => (finishLast = resolve));
    const pending: Promise<void>[] = [];
    try {
      assert.isFalse(button.disabled);
      backend.stream = async (messages, session) => {
        await messages;
        if (session.id === ids[1]) await last;
        onLLMStreamEndV2(session, undefined, true);
      };
      for (const sessionId of ids) {
        pending.push(
          manager.sendChatRequest({
            sessionId,
            sessionKind: 'global-agent',
            messagesOverride: { userMessage: { role: 'user', content: 'Test' }, systemMessage: { role: 'system', content: 'Test' } },
          })
        );
      }
      await pending[0];
      assert.isTrue(button.disabled);
      finishLast();
      await pending[1];
      assert.isFalse(button.disabled);
    } finally {
      finishLast();
      await Promise.allSettled(pending);
      backend.stream = original;
      for (const id of ids) manager.sessionsMap.delete(id);
      manager.notifyHistoryStateChanged();
    }
  });

  function activeSidebarMessages() {
    const doc = Zotero.getMainWindow().document;
    return doc
      .querySelector('#zaibar-sidepane-deck > [data-active="true"] #ai-bar-chat-root')!
      .shadowRoot!.querySelector<HTMLElement>('.message-container')!;
  }

  it('resizes existing and newly inserted references together when the chat font changes', function () {
    const win = Zotero.getMainWindow();
    const messages = activeSidebarMessages();
    const original = getPref('chat.fontSize');
    const boxes: HTMLElement[] = [];
    const size = (box: HTMLElement) => parseFloat(win.getComputedStyle(box.querySelector('.chat-reference-card')!).fontSize);
    try {
      setPref('chat.fontSize', 0);
      refreshChatFontSize();
      boxes.push(appendUserMessageBubble(messages, 'First', [], () => {}, 'Quote'));
      const small = size(boxes[0]);
      setPref('chat.fontSize', 4);
      refreshChatFontSize();
      boxes.push(appendChatMessage(messages, { isUser: true, references: [{ text: 'Another quote', comment: 'Comment' }] }));
      assert.isAbove(size(boxes[1]), small);
      assert.equal(size(boxes[0]), size(boxes[1]));
    } finally {
      for (const box of boxes) removeChatMessage(box);
      setPref('chat.fontSize', original);
      refreshChatFontSize();
    }
  });

  it('keeps the last reply and its actions above multiple pinned quotes without moving a reader higher up', async function () {
    const doc = Zotero.getMainWindow().document;
    const root = doc.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!;
    const area = root.querySelector<HTMLElement>('.input-area')!;
    const input = root.querySelector<HTMLElement>('.input-area-wrapper')!;
    const handle = addon.data.inputAreaControllers.get(input) as InputAreaHandle;
    const messages = activeSidebarMessages();
    const id = 'article:hint-overlap';
    const session = addon.chatManager.getOrCreateSession({ sessionId: id, kind: 'article', sourceTabId: 'hint-overlap' });
    const box = appendChatMessage(messages, { response: 'saved' });
    try {
      box.querySelector<HTMLElement>('.chat-message-content')!.style.height = '1800px';
      handle.setContext({ sessionId: id, sessionKind: 'article', sourceTabId: 'hint-overlap' });
      await wait(300);
      messages.scrollTop = messages.scrollHeight;
      const bottom = area.getBoundingClientRect().bottom;
      const pins = Array.from({ length: 8 }, (_, i) => ({ key: String(i), text: 'Quote ' + i }));
      session.draftReferences = pins;
      handle.updateSelectionHint();
      await wait(350);
      assert.lengthOf(root.querySelectorAll('.selection-hint-bar'), pins.length);
      assert.closeTo(area.getBoundingClientRect().bottom, bottom, 1);
      assert.isAtMost(box.querySelector('.chat-actions')!.getBoundingClientRect().bottom, area.getBoundingClientRect().top);
      messages.scrollTop = 80;
      session.draftReferences = [];
      handle.updateSelectionHint();
      await wait(350);
      assert.closeTo(messages.scrollTop, 80, 1);
      session.draftReferences = pins;
      handle.updateSelectionHint();
      await wait(350);
      assert.closeTo(messages.scrollTop, 80, 1);
    } finally {
      removeChatMessage(box);
      addon.chatManager.sessionsMap.delete(id);
      addon.chatManager.notifyHistoryStateChanged();
      await wait(300);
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
      const annotated = [images[0], { src: images[1], caption: 'Figure 2. Green' }];
      const viewer = createImageViewer(annotated, 99, doc.documentElement, doc);
      assert.equal(viewer.overlay.querySelector('.viewer-caption')?.textContent, 'Figure 2. Green');
      assert.include(viewer.overlay.textContent, '2 / 2');
      viewer.overlay.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      assert.include(viewer.overlay.textContent, '1 / 2');
      assert.notExists(viewer.overlay.querySelector('.viewer-caption'));
      viewer.overlay.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape' }));
      assert.isFalse(viewer.overlay.isConnected);
      openCapturePreview(annotated, 1);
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
      const caption = popup.querySelector('.viewer-caption')!;
      assert.equal(caption.textContent, 'Figure 2. Green');
      assert.isAbove(caption.getBoundingClientRect().top, popup.getElementById('captured-image')!.getBoundingClientRect().bottom);
      popup.dispatchEvent(new preview!.KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      assert.equal(popup.getElementById('counter')?.textContent, '1 / 2');
      assert.notExists(popup.querySelector('.viewer-caption'));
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

  it('keeps the remove button and the next attachment close to the visible thumbnail', async function () {
    const win = Zotero.getMainWindow();
    const doc = win.document;
    const root = doc.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!;
    const host = doc.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:0;width:580px;visibility:hidden;';
    root.appendChild(host);
    const id = 'figure-thumbnail-spacing';
    const input = mountInputArea(host, id, { register: false });
    try {
      const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
      canvas.height = 1000;
      for (const width of [920, 1040]) {
        canvas.width = width;
        input.images.addImage(canvas.toDataURL(), 'Figure with a long caption that should be truncated');
      }
      const strip = input.element.querySelector('.image-preview-strip')!;
      const images = Array.from(strip.querySelectorAll('img'));
      assert.lengthOf(images, 2);
      await Promise.all(images.map((image) => image.decode()));
      const [first, second] = images.map((image) => image.getBoundingClientRect());
      const gap = parseFloat(win.getComputedStyle(strip).columnGap);
      const remove = strip.querySelector('button[aria-label]')!.getBoundingClientRect();
      assert.closeTo(second.left - first.right, gap, 1, 'only the strip gap separates the images');
      assert.closeTo(remove.right, first.right, 3, 'remove button stays in the top right of the image');
      assert.closeTo(remove.top, first.top, 3);
      assert.closeTo(first.width, first.height, 1, 'crop a portrait to a square');
      assert.equal(win.getComputedStyle(images[0]).objectFit, 'cover');
      assert.closeTo(second.width / second.height, 1.04, 0.02, 'keep a slightly wider figure intact');
      const draft = strip.querySelector('.draft-image')!;
      const thumb = draft.querySelector('.chat-image-thumbnail')!;
      const { InspectorUtils } = doc.defaultView!;
      InspectorUtils.addPseudoClassLock(draft, ':hover');
      try {
        assert.notEqual(win.getComputedStyle(thumb).boxShadow, 'none', 'hovering the remove button keeps the thumbnail border highlight');
      } finally {
        InspectorUtils.removePseudoClassLock(draft, ':hover');
      }
    } finally {
      input.dispose();
      host.remove();
      addon.data.inputImages.delete(id);
    }
  });

  it('clamps the comment below its quote and centers the hover-only removal button', async function () {
    const win = Zotero.getMainWindow();
    const doc = win.document;
    const root = doc.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!;
    const host = doc.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:200px;width:340px;visibility:hidden;';
    root.appendChild(host);
    const id = 'hint-comment-layout';
    const input = mountInputArea(host, id, { sourceTabId: id });
    try {
      const current = addon.chatManager.sessionsMap.get(id)!;
      current.draftReferences = [{ key: 'a', text: 'Selected text', comment: 'Line one\nLine two\nLine three' }];
      input.updateSelectionHint();
      await wait(330);
      const bar = host.querySelector<HTMLElement>('.selection-hint-bar')!;
      const quote = bar.querySelector('.selection-hint-text')!.getBoundingClientRect();
      const comment = bar.querySelector('.comment')!.getBoundingClientRect();
      const remove = bar.querySelector('.remove')!;
      assert.closeTo(comment.left, quote.left, 1);
      assert.isAtLeast(comment.top, quote.bottom);
      assert.closeTo(comment.height, 33, 1);
      assert.equal(win.getComputedStyle(remove).opacity, '0');
      assert.equal(win.getComputedStyle(bar.querySelector('.summary')!).cursor, 'text');
      const { InspectorUtils } = doc.defaultView!;
      const restingBackground = win.getComputedStyle(bar).backgroundColor;
      InspectorUtils.addPseudoClassLock(bar, ':hover');
      try {
        await wait(220);
        const rect = bar.getBoundingClientRect();
        const button = remove.getBoundingClientRect();
        assert.notEqual(win.getComputedStyle(bar).backgroundColor, restingBackground);
        assert.equal(win.getComputedStyle(remove).opacity, '1');
        assert.closeTo(button.top + button.height / 2, rect.top + rect.height / 2, 1);
      } finally {
        InspectorUtils.removePseudoClassLock(bar, ':hover');
      }
    } finally {
      input.dispose();
      host.remove();
      addon.chatManager.sessionsMap.delete(id);
    }
  });

  it('animates existing comments when editing, cancelling and saving', async function () {
    const win = Zotero.getMainWindow();
    if (win.matchMedia('(prefers-reduced-motion: reduce)').matches) return this.skip();
    const doc = win.document;
    const root = doc.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!;
    const host = doc.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:200px;width:340px;visibility:hidden;';
    root.appendChild(host);
    const id = 'hint-edit-motion';
    const input = mountInputArea(host, id, { sourceTabId: id });
    try {
      const current = addon.chatManager.sessionsMap.get(id)!;
      current.draftReferences = [{ key: 'a', text: 'Short quote', comment: 'First line\nSecond line' }];
      input.updateSelectionHint();
      await wait(300);
      const bar = host.querySelector<HTMLElement>('.selection-hint-bar')!;
      const height = () => bar.getBoundingClientRect().height;
      const collapsed = height();
      const checkMotion = async (opening: boolean, trigger: () => void) => {
        const start = height();
        trigger();
        const frames: number[] = [];
        const until = win.performance.now() + 290;
        while (win.performance.now() < until) {
          await new Promise((resolve) => win.requestAnimationFrame(resolve));
          frames.push(height());
        }
        const end = height();
        if (opening) assert.isAbove(end, start);
        else assert.isBelow(end, start);
        const progress = frames.map((h) => (h - start) / (end - start));
        assert.isTrue(
          progress.some((p) => p > 0.05 && p < 0.95),
          opening ? 'no intermediate expansion frame' : 'no intermediate collapse frame'
        );
      };
      for (const key of ['Escape', 'Enter']) {
        await checkMotion(true, () => bar.querySelector<HTMLButtonElement>('.summary')!.click());
        const field = bar.querySelector('textarea')!;
        field.value = 'Updated';
        field.dispatchEvent(new win.Event('input', { bubbles: true }));
        await checkMotion(false, () => field.dispatchEvent(new win.KeyboardEvent('keydown', { key, bubbles: true })));
        assert.isNull(bar.querySelector('.editor'));
        if (key === 'Escape') assert.closeTo(height(), collapsed, 1);
        else assert.equal(bar.querySelector('.comment')!.textContent, 'Updated');
      }
    } finally {
      input.dispose();
      host.remove();
      addon.chatManager.sessionsMap.delete(id);
    }
  });

  it('animates reference height together with removal, keeps the composer anchored and caps long lists', async function () {
    const win = Zotero.getMainWindow();
    const doc = win.document;
    const root = doc.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!;
    const host = doc.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:240px;width:340px;visibility:hidden;';
    root.appendChild(host);
    const id = 'hint-animated-layout';
    const input = mountInputArea(host, id, { sourceTabId: id });
    try {
      const current = addon.chatManager.sessionsMap.get(id)!;
      const list = host.querySelector<HTMLElement>('.hint-list')!;
      const area = host.querySelector<HTMLElement>('.input-area')!;
      const bottom = area.getBoundingClientRect().bottom;
      const quotes = Array.from({ length: 12 }, (_, i) => ({ key: String(i), text: i ? 'Quote ' + i : 'Longer quotation '.repeat(20) }));
      current.draftReferences = quotes;
      input.updateSelectionHint();
      await wait(300);
      assert.isAtMost(list.clientHeight, 168);
      assert.isAbove(list.scrollHeight, list.clientHeight);
      assert.closeTo(list.scrollTop + list.clientHeight, list.scrollHeight, 2);
      current.draftReferences = quotes.slice(0, 2);
      input.updateSelectionHint();
      await wait(300);
      const row = list.querySelector<HTMLElement>('.selection-hint-bar')!;
      row.querySelector<HTMLButtonElement>('.summary')!.click();
      await wait(290);
      assert.closeTo(row.querySelector('.selection-hint-text')!.getBoundingClientRect().height, 48, 1);
      assert.isAbove(row.offsetHeight, 80);
      assert.closeTo(area.getBoundingClientRect().bottom, bottom, 1);
      row.querySelector<HTMLTextAreaElement>('textarea')!.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await wait(290);
      assert.closeTo(row.offsetHeight, 24, 1);
      row.querySelector<HTMLButtonElement>('.remove')!.click();
      if (!win.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        await wait(60);
        const frames = (row.getAnimations()[0]?.effect as KeyframeEffect)?.getKeyframes();
        assert.isOk(
          frames?.some((frame) => parseFloat(String(frame.height)) < 24 && Number(frame.opacity) < 1 && Number(frame.opacity) > 0),
          'the row contracts while fading instead of waiting for the fade to finish'
        );
      }
      await wait(270);
      assert.closeTo(list.offsetHeight, 24, 1);
      assert.closeTo(area.getBoundingClientRect().bottom, bottom, 1);
    } finally {
      input.dispose();
      host.remove();
      addon.chatManager.sessionsMap.delete(id);
    }
  });

  it('limits sent thumbnails to ratios from 1:1 to 3:1 without changing their source', async function () {
    const doc = Zotero.getMainWindow().document;
    const root = doc.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!;
    const messages = doc.createElement('div');
    messages.className = 'flex flex-col';
    messages.style.cssText = 'position:fixed;left:0;top:0;width:580px;visibility:hidden;';
    root.appendChild(messages);
    try {
      const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
      canvas.height = 400;
      const images = [100, 400, 600, 1200, 1800].map((width) => {
        canvas.width = width;
        return { src: canvas.toDataURL() };
      });
      const bubble = appendUserMessageBubble(messages, '', images, () => {});
      const thumbs = Array.from(bubble.querySelectorAll('img'));
      assert.lengthOf(thumbs, 5);
      await Promise.all(thumbs.map((image) => image.decode()));
      for (const [index, ratio] of [1, 1, 1.5, 3, 3].entries()) {
        assert.equal(thumbs[index].src, images[index].src);
        const bounds = thumbs[index].getBoundingClientRect();
        assert.closeTo(bounds.width / bounds.height, ratio, 0.02);
      }
    } finally {
      clearChatMessages(messages);
      messages.remove();
    }
  });

  it('fits wide images with and without captions in a narrow sidebar and reflows on resize', async function () {
    const doc = Zotero.getMainWindow().document;
    const root = doc.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!;
    const host = doc.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:0;width:260px;visibility:hidden;';
    root.appendChild(host);
    const messages = doc.createElement('div');
    messages.className = 'flex flex-col';
    host.appendChild(messages);
    const id = 'figure-row-width';
    const input = mountInputArea(host, id, { register: false });
    try {
      const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
      canvas.width = 1200;
      canvas.height = 300;
      const src = canvas.toDataURL();
      const images = [1, 2, 3].map((n) => ({
        src,
        caption: n === 3 ? undefined : 'Figure ' + n + ' — a long caption that must not widen the thumbnail',
      }));
      for (const image of images) input.images.addImage(image.src, image.caption);
      const bubble = appendUserMessageBubble(messages, '', images, () => {});
      await Promise.all(Array.from(host.querySelectorAll('img'), (image) => image.decode()));
      const rects = (parent: Element) => Array.from(parent.querySelectorAll('.chat-image-thumbnail'), (node) => node.getBoundingClientRect());
      const sent = rects(bubble);
      assert.lengthOf(sent, 3);
      assert.isAbove(sent[0].width, 0);
      assert.isAtLeast(sent[0].left, messages.getBoundingClientRect().left - 1, 'first image fits inside the message column');
      assert.closeTo(sent[1].top, sent[0].top, 1, 'two wide images on the same message row');
      assert.isAtLeast(sent[1].left, sent[0].right);
      assert.isAtMost(sent[1].right, bubble.getBoundingClientRect().right + 1);
      const strip = input.element.querySelector('.image-preview-strip')!;
      const draft = rects(strip);
      assert.isAbove(draft[0].width, 0);
      for (const rect of [...sent, ...draft]) {
        assert.closeTo(rect.width / rect.height, 3, 0.02, 'crop extra-wide figures to 3:1');
      }
      assert.isAtMost(draft[1].right, strip.getBoundingClientRect().right + 1, 'two visible draft images');
      assert.isAbove(strip.scrollWidth, strip.clientWidth);
      host.style.width = '900px';
      const wide = rects(bubble);
      assert.closeTo(wide[2].top, wide[0].top, 1, 'use extra room when available');
      for (const rect of [...wide, ...rects(strip)]) {
        assert.closeTo(rect.width / rect.height, 3, 0.02, 'resizing keeps the 3:1 crop');
        assert.isAbove(rect.height, draft[0].height, 'grow back when the sidebar widens');
      }
    } finally {
      input.dispose();
      clearChatMessages(messages);
      host.remove();
      addon.data.inputImages.delete(id);
      addon.chatManager.sessionsMap.delete(id);
    }
  });

  it('keeps attachment captions in the user bubble and request without changing the typed prompt', async function () {
    const doc = Zotero.getMainWindow().document;
    const previous = addon.data.userProviderConfigV2;
    const original = addon.chatManager.sendChatRequest;
    const id = 'image-caption-chat';
    const host = doc.createElement('div');
    const messages = doc.createElement('div');
    host.append(messages);
    doc.documentElement.append(host);
    const input = mountInputArea(host, id, { register: false, resolveMessageContainer: () => messages });
    const requests: any[] = [];
    try {
      addon.data.userProviderConfigV2 = {
        active: { providerId: 'fixture', modelId: 'vision' },
        addedModels: [{ id: 'vision', providerId: 'fixture', modalities: { input: ['text', 'image'] } }],
      } as any;
      addon.chatManager.sendChatRequest = async (request) => {
        requests.push(request);
      };
      const src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1KkAAAAASUVORK5CYII=';
      input.images.addImage(src, 'First caption');
      input.images.addImage(src);
      input.images.addImage(src, 'Third caption');
      input.images.remove(0);
      const field = input.element.querySelector('textarea')!;
      field.value = 'Compare these';
      field.dispatchEvent(new doc.defaultView!.Event('input', { bubbles: true }));
      field.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await wait();
      assert.lengthOf(requests, 1);
      assert.equal(requests[0].userPrompt, 'Compare these');
      assert.deepEqual(
        requests[0].images.map((item: any) => item.caption),
        [undefined, 'Third caption']
      );
      assert.equal(input.images.getCount(), 0);
      assert.equal(messages.querySelector('.chat-message')?.textContent?.trim(), 'Compare these');
      const thumbnails = messages.querySelectorAll<HTMLButtonElement>('.chat-image-thumbnail');
      assert.lengthOf(thumbnails, 2);
      assert.notExists(thumbnails[0].querySelector('.image-caption'));
      assert.equal(thumbnails[1].querySelector('.image-caption')?.textContent, 'Third caption');
      assert.closeTo(thumbnails[0].getBoundingClientRect().height, thumbnails[1].getBoundingClientRect().height, 1);
      assert.closeTo(thumbnails[1].getBoundingClientRect().width, thumbnails[1].querySelector('img')!.getBoundingClientRect().width, 1);
      thumbnails[1].click();
      await wait();
      const overlay = doc.querySelector<HTMLElement>('.zaibar-image-overlay')!;
      assert.equal(overlay.querySelector('.viewer-caption')?.textContent, 'Third caption');
      overlay.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape' }));
    } finally {
      addon.chatManager.sendChatRequest = original;
      addon.data.userProviderConfigV2 = previous;
      input.dispose();
      clearChatMessages(messages);
      host.remove();
      addon.data.inputImages.delete(id);
      addon.data.inputDraftTexts.delete(id);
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
        assert.closeTo(hintSlot.getBoundingClientRect().height, 24, 1, 'Plain quotes use one compact row');
        assert.closeTo(openRect.bottom, closedRect.bottom, 1, 'Settled selection hint keeps the composer bottom anchored');
        assert.closeTo(openRect.top, closedRect.top - 24, 1, 'Settled selection hint expands upward by 24px');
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
