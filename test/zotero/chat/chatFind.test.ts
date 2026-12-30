import { assert } from 'chai';
import { config } from '../../../package.json';
import { closeChatFind, findChatText, installChatFindShortcut } from '../../../src/ui/hosts/chat/chatFind';
import { ChatBox, removeChatMessage } from '../../../src/ui/hosts/chat/messages';

describe('chat find', function () {
  const scope = globalThis as any;
  let originalGlobals: { addon: any; ztoolkit: any };
  let doc: Document;
  let win: any;
  let pane: HTMLElement;
  let container: HTMLElement;
  let outside: HTMLInputElement;
  let dispose: () => void;

  const bar = () => pane.querySelector('.chat-find-bar') as HTMLElement | null;
  const input = () => bar()!.querySelector('input')!;
  const count = () => bar()!.querySelector('.chat-find-count')!.textContent;
  const press = (target: Element, key: string, init: KeyboardEventInit = {}) => {
    const event = new win.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, composed: true, ...init });
    target.dispatchEvent(event);
    return event as KeyboardEvent;
  };
  const type = (text: string) => {
    input().value = text;
    input().dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  const texts = (query: string) => findChatText(container, query).map((range) => range.toString());

  before(function () {
    originalGlobals = { addon: scope.addon, ztoolkit: scope.ztoolkit };
    scope.addon = (Zotero as any)[config.addonInstance];
    scope.ztoolkit = scope.addon.data.ztoolkit;
  });

  after(function () {
    Object.assign(scope, originalGlobals);
  });

  beforeEach(function () {
    doc = Zotero.getMainWindow().document;
    win = doc.defaultView;
    pane = doc.createElement('div');
    pane.style.cssText = 'position:fixed;top:0;left:0;width:300px;';
    const shell = doc.createElement('div');
    container = doc.createElement('div');
    container.tabIndex = -1;
    container.style.cssText = 'height:100px;overflow:auto;';
    outside = doc.createElement('input');
    shell.appendChild(container);
    pane.appendChild(shell);
    doc.documentElement!.append(pane, outside);
    dispose = installChatFindShortcut(pane, () => container);
  });

  afterEach(function () {
    dispose();
    pane.remove();
    outside.remove();
  });

  it('matches across inline formatting and line breaks but not across paragraphs', function () {
    container.innerHTML = '<p>on-<strong>device</strong> ground\nlines</p><p>first</p><p>second</p>';
    assert.deepEqual(texts('ON-DEVICE GROUND'), ['on-device ground']);
    assert.deepEqual(texts('ground lines'), ['ground\nlines']);
    assert.deepEqual(texts('firstsecond'), []);
    assert.deepEqual(texts('first second'), []);
    assert.deepEqual(texts('  '), []);
    container.innerHTML = '<p>電極的<em>聚焦</em>性 (p &lt; 0.05)</p>';
    assert.deepEqual(texts('聚焦性'), ['聚焦性']);
    assert.deepEqual(texts('(p < 0.05)'), ['(p < 0.05)']);
    assert.deepEqual(texts('.'), ['.']);
  });

  it('skips controls and folded content', function () {
    container.innerHTML =
      '<p>focal</p><div class="folded">focal</div><div style="display:none">focal</div><span data-zaibar-copy-ignore="">focal</span><span style="user-select:none">focal</span>';
    // Zotero's sanitizer drops this attribute from innerHTML.
    container.querySelector('.folded')!.setAttribute('inert', '');
    assert.lengthOf(findChatText(container, 'focal'), 1);
  });

  it('tracks visible reasoning when the card folds and reopens with find active', async function () {
    const box = ChatBox({
      doc,
      response: 'streaming',
      snapshot: {
        revision: 1,
        started: true,
        complete: true,
        aborted: false,
        answerMarkdown: '',
        message: { id: 'reason', role: 'assistant', parts: [{ type: 'reasoning', text: 'innerneedle', state: 'done' }] },
      },
    });
    container.appendChild(box);
    try {
      const toggle = box.querySelector<HTMLButtonElement>('.tool-call-header')!;
      assert.isEmpty(texts('innerneedle'));
      press(container, 'f', { ctrlKey: true });
      type('innerneedle');
      toggle.click();
      await Zotero.Promise.delay(400);
      assert.equal(count(), '1/1');
      toggle.click();
      await Zotero.Promise.delay(400);
      assert.notInclude(count()!, '/');
      assert.isEmpty(texts('innerneedle'));
    } finally {
      removeChatMessage(box);
    }
  });

  it('opens only for a shortcut pressed inside the chat', function () {
    container.innerHTML = '<p>focal</p>';
    assert.isFalse(press(outside, 'f', { metaKey: true }).defaultPrevented);
    assert.isNull(bar());
    assert.isFalse(press(container, 'f').defaultPrevented);
    assert.isNull(bar());
    assert.isTrue(press(container, 'f', { metaKey: true }).defaultPrevented);
    assert.equal(doc.activeElement, input());
    closeChatFind(doc);
    assert.isTrue(press(container, 'f', { ctrlKey: true }).defaultPrevented);
    assert.isNotNull(bar());
  });

  it("takes over Zotero's find command only while the chat has focus", function () {
    const command = doc.getElementById('cmd_find') as any;
    outside.focus();
    command.doCommand();
    assert.isNull(bar());
    container.focus();
    command.doCommand();
    assert.isNotNull(bar());
  });

  it('steps through matches, scrolls to them and restores focus on Escape', function () {
    container.innerHTML = '<p>focal one</p><div style="height:500px"></div><p>focal two</p>';
    container.focus();
    press(container, 'f', { metaKey: true });
    type('focal');
    assert.equal(count(), '1/2');
    press(input(), 'Enter');
    assert.equal(count(), '2/2');
    assert.isAbove(container.scrollTop, 300);
    press(input(), 'Enter');
    assert.equal(count(), '1/2');
    assert.isBelow(container.scrollTop, 20);
    press(input(), 'Enter', { shiftKey: true });
    assert.equal(count(), '2/2');
    press(input(), 'Enter', { isComposing: true });
    assert.equal(count(), '2/2');
    type('absent');
    assert.notInclude(count()!, '/');
    press(input(), 'Escape');
    assert.isNull(bar());
    assert.equal(doc.activeElement, container);
    assert.isFalse(win.CSS.highlights?.has('zaibar-find') ?? false);
  });

  it('updates the count for new text without moving the view', async function () {
    container.innerHTML = '<p>focal</p>';
    press(container, 'f', { metaKey: true });
    type('focal');
    const added = doc.createElement('p');
    added.style.marginTop = '500px';
    added.textContent = 'focal';
    container.appendChild(added);
    const scrollTop = container.scrollTop;
    await Zotero.Promise.delay(500);
    assert.equal(count(), '1/2');
    assert.equal(container.scrollTop, scrollTop);
  });
});
