import { assert } from 'chai';
import { renderMarkdown } from '../../../src/utils/markdown';
import { renderPersistedTranscript } from '../../../src/ui/hosts/chat/chatUI';
import { Session } from '../../../src/modules/chatManager';
import { grepInTextPaginated } from '../../../src/utils/textSearch';
import { mountTestMenu } from './dropdown-fixture';
import { getChatUI } from '../../../src/runtime/chatRuntime';
import { getString } from '../../../src/utils/locale';

describe('review regressions in isolated Zotero', function () {
  let doc: Document;
  let host: HTMLElement;
  // Observers enqueue work for the next frame, which can be throttled
  // while Zotero is closing a dialog from the previous suite.
  const wait = async () => {
    await Zotero.Promise.delay(80);
    await new Promise<void>((resolve) => doc.defaultView!.requestAnimationFrame(() => resolve()));
  };

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
    doc = Zotero.getMainWindow().document;
  });

  beforeEach(function () {
    host = doc.createElement('div');
    host.style.cssText = 'position:fixed;left:10px;top:10px;width:600px;height:400px;z-index:99999';
    doc.documentElement.appendChild(host);
  });

  afterEach(function () {
    host.remove();
  });

  it('bounds pathological regex matching without changing substring or literal matching', function () {
    const start = Date.now();
    const result = grepInTextPaginated('a'.repeat(24) + '!', '(a+)+$', true, 1, 0);
    assert.equal(result.totalMatches, 0);
    assert.isBelow(Date.now() - start, 250, 'regex evaluation must not block the UI');
    assert.equal(grepInTextPaginated('prefix HELLO suffix', 'hello', true, 1, 0).totalMatches, 1);
    assert.equal(grepInTextPaginated('[a+]', '[a+]', false, 1, 0).totalMatches, 1);
  });

  it('preserves citation and HTML literals inside fenced and indented code', async function () {
    for (const source of ['```text\n[cite:p1]\n<sub>x</sub>\n```', '    [cite:p1]\n    <sub>x</sub>']) {
      host.innerHTML = await renderMarkdown(source, 999999);
      assert.isNull(host.querySelector('.zaibar-cite'));
      assert.include(host.querySelector('pre code')!.textContent!, '[cite:p1]');
      assert.include(host.querySelector('pre code')!.textContent!, '<sub>x</sub>');
    }
  });

  it('keeps inline code literal while preserving wrapped citations and table titles', async function () {
    host.innerHTML = await renderMarkdown('`[cite:p1]` and **[cite:p2]** and *[cite:p3]* and [[cite:p4]](https://example.org)', 999999);
    assert.equal(host.querySelector('code')!.textContent, '[cite:p1]');
    assert.lengthOf(host.querySelectorAll('.zaibar-cite'), 3);
    assert.isNull(host.querySelector('strong, em, a'));
    host.innerHTML = await renderMarkdown('| A | B |\n| --- | --- |\n| [cite:p1|title] | other |', 999999);
    assert.lengthOf(host.querySelectorAll('tbody td'), 2);
    assert.lengthOf(host.querySelectorAll('tbody .zaibar-cite'), 1);
  });

  it('does not commit an old transcript after a replacement render or new conversation', async function () {
    const session = new Session('history-race-review', { kind: 'article' });
    session.conversationId = 'old';
    session.persistedTurns = [{ id: 'old-turn', createdAt: 1, assistantMarkdown: 'old answer' }];
    const rendering = renderPersistedTranscript(session, host);
    session.conversationId = 'new';
    session.persistedTurns = [];
    host.replaceChildren();
    host.dataset.conversationId = 'new';
    host.dataset.renderToken = 'replacement';
    await rendering;
    assert.equal(host.textContent, '');
  });

  it('uses the tool surface token even with its existing Tailwind background class', async function () {
    const shadow = host.attachShadow({ mode: 'open' });
    const root = doc.createElement('div');
    root.dataset.zaibarSkin = 'rose';
    const tool = doc.createElement('div');
    tool.className = 'tool-call-box bg-slate-50 dark:bg-zinc-800 rounded-xl';
    const expected = doc.createElement('div');
    expected.style.backgroundColor = 'var(--surface)';
    root.append(tool, expected);
    shadow.appendChild(root);
    await new Promise<void>((resolve, reject) => {
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'chrome://zaibar/content/styles/skins.css';
      link.onload = () => resolve();
      link.onerror = () => reject(new Error('styles not loaded'));
      shadow.appendChild(link);
    });
    assert.equal(doc.defaultView!.getComputedStyle(tool).backgroundColor, doc.defaultView!.getComputedStyle(expected).backgroundColor);
  });

  it('flips a menu at the top edge and follows its moved anchor', async function () {
    host.style.cssText = 'position:fixed;left:30px;top:4px;width:260px;height:300px;z-index:99999';
    const fixture = mountTestMenu(host, false, {
      menuId: 'review-geometry',
      dropUp: true,
      presentation: { menu: 'review-menu', title: 'title', item: 'item', minWidth: '104px' },
      groups: [
        {
          items: [
            { id: 'a', label: 'A' },
            { id: 'b', label: 'B' },
          ],
        },
      ],
    });
    const { anchor } = fixture;
    anchor.style.cssText = 'width:40px;height:28px';
    fixture.open();
    const menu = fixture.menu()!;
    menu.style.cssText += ';width:150px;height:80px';
    try {
      await wait();
      assert.isAtLeast(menu.getBoundingClientRect().top, 0);
      host.style.top = '100px';
      await wait();
      assert.closeTo(menu.getBoundingClientRect().bottom, anchor.getBoundingClientRect().top - 2, 1);
    } finally {
      fixture.destroy();
    }
  });

  it('closes click menus with Escape and returns focus to the anchor', function () {
    const controller = mountTestMenu(host);
    const { anchor } = controller;
    try {
      controller.open();
      doc.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      assert.lengthOf(host.children, 1);
      assert.strictEqual(doc.activeElement, anchor);
    } finally {
      controller.destroy();
    }
  });

  it('does not remeasure every turn for scroll-only navigation updates', async function () {
    const navigator = getChatUI(doc).sessionPage(host, { sidebar: false, t: getString, turnLabel: String, translationLabel: String });
    const messages = navigator.messageContainer;
    messages.style.cssText = 'height:200px;overflow:auto';
    let measurements = 0;
    for (let i = 0; i < 100; i++) {
      const turn = doc.createElement('div');
      turn.dataset.chatRole = 'user';
      turn.dataset.chatPreviewText = 'Question ' + i;
      turn.style.height = '40px';
      const original = turn.getBoundingClientRect.bind(turn);
      turn.getBoundingClientRect = () => {
        measurements++;
        return original();
      };
      messages.appendChild(turn);
    }
    navigator.shell.style.cssText = 'width:600px;height:200px';
    try {
      await wait();
      const rail = navigator.shell.querySelector<HTMLElement>('.chat-turn-navigator')!;
      assert.lengthOf(rail.querySelectorAll('.chat-turn-navigator-marker'), 100);
      rail.dispatchEvent(new doc.defaultView!.KeyboardEvent('keydown', { bubbles: true, key: 'End' }));
      await wait();
      assert.equal(rail.querySelector('.chat-turn-navigator-preview-user')?.textContent?.trim(), 'Question 99');
      const initial = rail.querySelector('.chat-turn-navigator-marker[data-active="true"]');
      assert.exists(initial);
      measurements = 0;
      for (let i = 0; i < 5; i++) {
        messages.scrollTop += 40;
        messages.dispatchEvent(new doc.defaultView!.Event('scroll'));
        await wait();
      }
      assert.isBelow(measurements, 100, 'scroll-only refreshes should reuse turn geometry');
      assert.notStrictEqual(rail.querySelector('.chat-turn-navigator-marker[data-active="true"]'), initial);
      messages.lastElementChild!.remove();
      await wait();
      assert.lengthOf(rail.querySelectorAll('.chat-turn-navigator-marker'), 99);
    } finally {
      navigator.destroy();
    }
  });

  it('overlays the navigator on the full-width transcript above the composer', async function () {
    const page = getChatUI(doc).sessionPage(host, { sidebar: true, t: getString, turnLabel: String, translationLabel: String });
    const { shell, messageContainer } = page;
    try {
      shell.style.cssText = 'height:320px;--chat-composer-height:80px';
      messageContainer.style.overflow = 'auto';
      for (let i = 0; i < 4; i++) {
        const row = doc.createElement('div');
        row.dataset.chatRole = 'user';
        row.style.minHeight = '120px';
        messageContainer.appendChild(row);
      }
      for (const width of [1000, 540]) {
        shell.style.width = width + 'px';
        await wait();
        const rail = shell.querySelector<HTMLElement>('.chat-turn-navigator')!.getBoundingClientRect();
        const transcript = messageContainer.getBoundingClientRect();
        assert.closeTo(transcript.width, shell.clientWidth, 1);
        assert.closeTo(transcript.height, 240, 1);
        assert.isAbove(rail.width, 0);
        assert.closeTo(rail.bottom, transcript.bottom, 1);
        assert.isAtMost(rail.right, transcript.left + messageContainer.clientWidth + 1);
        assert.isAbove(rail.left, transcript.right - 64);
      }
    } finally {
      page.destroy();
    }
  });

  it('keeps the turn navigator preview hidden after a click jump and mouse exit', async function () {
    const win = doc.defaultView!;
    const navigator = getChatUI(doc).sessionPage(host, { sidebar: false, t: getString, turnLabel: String, translationLabel: String });
    const messages = navigator.messageContainer;
    messages.style.cssText = 'height:240px;overflow:auto';
    for (let i = 0; i < 10; i++) {
      const turn = doc.createElement('div');
      turn.dataset.chatRole = 'user';
      turn.dataset.chatPreviewText = 'Question ' + i;
      turn.style.height = '80px';
      messages.appendChild(turn);
    }
    navigator.shell.style.cssText = 'width:600px;height:240px';
    try {
      await wait();
      const rail = navigator.shell.querySelector<HTMLElement>('.chat-turn-navigator')!;
      const preview = rail.querySelector<HTMLElement>('.chat-turn-navigator-preview')!;
      const markers = Array.from(rail.querySelectorAll<HTMLElement>('.chat-turn-navigator-marker'));
      assert.lengthOf(markers, 10);

      const markerPoint = (index: number) => {
        const railRect = rail.getBoundingClientRect();
        const markerRect = markers[index].getBoundingClientRect();
        return { x: railRect.left + railRect.width / 2, y: markerRect.top + markerRect.height / 2 };
      };

      const p3 = markerPoint(3);
      const p4 = markerPoint(4);
      const p5 = markerPoint(5);

      rail.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, clientX: p3.x, clientY: p3.y }));
      await wait();
      assert.isFalse(preview.hidden, 'hovering a marker opens the preview');
      assert.equal(rail.querySelector('.chat-turn-navigator-preview-user')?.textContent?.trim(), 'Question 3');

      const pointerDown = new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: p3.x, clientY: p3.y });
      rail.dispatchEvent(pointerDown);
      const mouseDown = new win.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, clientX: p3.x, clientY: p3.y });
      rail.dispatchEvent(mouseDown);
      assert.isTrue(mouseDown.defaultPrevented, 'mousedown prevents Gecko from focusing the rail on pointer clicks');
      // Even if a platform still dispatches focus during pointerdown, it must not latch keyboardFocused.
      rail.dispatchEvent(new win.FocusEvent('focus'));
      rail.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, button: 0, clientX: p3.x, clientY: p3.y }));
      await wait();
      assert.isTrue(preview.hidden, 'clicking a marker hides the preview immediately');
      assert.equal(rail.dataset.expanded, 'true', 'clicking a marker keeps the rail extended while the pointer stays inside');
      assert.equal(markers[3].style.width, '26px', 'clicked marker stays extended');
      assert.notStrictEqual(doc.activeElement, rail, 'clicking a marker must not leave the rail focused');

      // Moving across a neighboring marker while leaving the rail must not reopen or stick the preview.
      rail.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, clientX: p4.x, clientY: p4.y }));
      await wait();
      assert.isTrue(preview.hidden, 'passing an adjacent marker before leaving stays hidden');
      assert.equal(rail.dataset.expanded, 'true', 'moving along the rail after a click keeps it extended');
      assert.equal(markers[4].style.width, '26px', 'extended wave follows the pointer along the rail');
      rail.dispatchEvent(new win.PointerEvent('pointerleave', { bubbles: false, clientX: p4.x - 40, clientY: p4.y }));
      await wait();
      assert.isTrue(preview.hidden, 'leaving the rail after a click keeps the preview hidden');
      assert.equal(rail.dataset.expanded, 'false', 'leaving the rail collapses the markers');
      assert.equal(markers[4].style.width, '8px', 'markers retract to idle width on leave');

      // Re-entering the rail restores normal hover preview and dismisses on leave.
      rail.dispatchEvent(new win.PointerEvent('pointermove', { bubbles: true, clientX: p5.x, clientY: p5.y }));
      await wait();
      assert.isFalse(preview.hidden, 're-entering the rail restores hover previews');
      assert.equal(rail.dataset.expanded, 'true', 're-entering the rail extends the markers');
      assert.equal(rail.querySelector('.chat-turn-navigator-preview-user')?.textContent?.trim(), 'Question 5');
      rail.dispatchEvent(new win.PointerEvent('pointerleave', { bubbles: false, clientX: p5.x - 40, clientY: p5.y }));
      await wait();
      assert.isTrue(preview.hidden, 'leaving the rail dismisses the hover preview');
      assert.equal(rail.dataset.expanded, 'false', 'leaving the rail collapses the markers');

      // Native Gecko mouse synthesis verifies EventStateManager never focuses the rail on click.
      const utils = (win as any).windowUtils;
      if (utils?.sendMouseEvent) {
        const p6 = markerPoint(6);
        const p7 = markerPoint(7);
        const railRect = rail.getBoundingClientRect();
        utils.sendMouseEvent('mousemove', p6.x, p6.y, 0, 0, 0);
        await wait();
        assert.isFalse(preview.hidden, 'native mousemove opens preview');
        utils.sendMouseEvent('mousedown', p6.x, p6.y, 0, 1, 0);
        utils.sendMouseEvent('mouseup', p6.x, p6.y, 0, 1, 0);
        await wait();
        assert.isTrue(preview.hidden, 'native click hides preview');
        assert.equal(rail.dataset.expanded, 'true', 'native click keeps rail extended until pointer exits');
        assert.equal(markers[6].style.width, '26px', 'native click keeps marker extended');
        assert.notStrictEqual(doc.activeElement, rail, 'native click does not focus rail');
        utils.sendMouseEvent('mousemove', p7.x, p7.y, 0, 0, 0);
        utils.sendMouseEvent('mousemove', railRect.left - 30, p7.y, 0, 0, 0);
        await wait();
        assert.isTrue(preview.hidden, 'moving away natively after click keeps preview hidden');
        assert.equal(rail.dataset.expanded, 'false', 'moving away natively collapses the rail');
      }

      // Keyboard focus still opens previews and Escape / blur dismisses them.
      rail.focus();
      if (!doc.hasFocus()) rail.dispatchEvent(new win.FocusEvent('focus'));
      await wait();
      assert.isFalse(preview.hidden, 'keyboard focus shows the preview');
      rail.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }));
      await wait();
      assert.isTrue(preview.hidden, 'Escape hides the keyboard preview');
      rail.blur();
      if (!doc.hasFocus()) rail.dispatchEvent(new win.FocusEvent('blur'));
      await wait();
      assert.isTrue(preview.hidden);
    } finally {
      navigator.destroy();
    }
  });

  it('keeps the preferences model selector separated from the Edit Models button', async function () {
    const pane = Zotero.PreferencePanes.pluginPanes.find((entry) => entry.pluginID === addon.data.config.addonID);
    assert.isDefined(pane, 'plugin preference pane should be registered');
    const prefWin = Zotero.Utilities.Internal.openPreferences(pane!.id);
    assert.isNotNull(prefWin, 'preferences window should open');
    try {
      let container: HTMLElement | null = null;
      let selector: HTMLSelectElement | null = null;
      let editButton: HTMLElement | null = null;
      for (let i = 0; i < 60; i++) {
        const prefDoc = prefWin!.document;
        container = prefDoc.getElementById('zaibar-model-selecter-container');
        selector = prefDoc.getElementById('zaibar-model-selector') as HTMLSelectElement | null;
        editButton = prefDoc.getElementById('zaibar-model-edit-button');
        if (container && selector && editButton && editButton.getBoundingClientRect().width > 0) break;
        await Zotero.Promise.delay(50);
      }
      assert.isNotNull(container);
      assert.isNotNull(selector);
      assert.isNotNull(editButton);

      const longOption = prefWin!.document.createElement('option');
      longOption.value = 'test::long';
      longOption.textContent = 'Very Long Third-Party Model Name That Should Truncate Cleanly Without Pushing Or Overlapping Buttons (Provider)';
      selector!.appendChild(longOption);
      selector!.value = longOption.value;
      await Zotero.Promise.delay(50);

      const containerRect = container!.getBoundingClientRect();
      const selectRect = selector!.getBoundingClientRect();
      const buttonRect = editButton!.getBoundingClientRect();
      assert.isAbove(selectRect.width, 40);
      assert.isAbove(buttonRect.width, 20);
      assert.isAtMost(selectRect.right + 4, buttonRect.left, 'model selector must not overlap Edit Models button');
      assert.isAtMost(buttonRect.right, containerRect.right + 1, 'Edit Models button must stay within its row');
    } finally {
      prefWin?.close();
    }
  });
});
