import { closeImageOverlay, showChatImages } from '../../../src/ui/hosts/chat/imagePreview';
import { startCaptureMode, cancelCaptureMode } from '../../../src/modules/capture';
import { assert } from 'chai';
import { closeChatDialogsForShutdown } from '../../../src/runtime/chatDialog';
import { createAgentToolsContext, executeSharedTool, getSharedToolDefinitions } from '../../../src/modules/agentTools';
import { commitTurnHistory } from '../../../src/modules/turnHistory';
import { turnsToContextMessages } from '../../../src/modules/chatHistoryStore';
import { chatStreamStore } from '../../../src/modules/chatStreamStore';
import { ChatManager, Session } from '../../../src/modules/chatManager';
import { carryGlobalReaderContext, globalReaderContextPrefix, snapshotGlobalReaderContext } from '../../../src/utils/globalReaderContext';
import { getPref, setPref } from '../../../src/utils/prefs';
import type { UserModelMessage } from 'ai';

describe('Selected library papers in real Zotero', function () {
  let pane: any;
  let tools: ReturnType<typeof getSharedToolDefinitions>;
  let session: Session;
  const created: number[] = [];
  let first: Zotero.Item;
  let second: Zotero.Item;
  let attachment: Zotero.Item;
  let pdfPath: string;
  let reader: any;

  before(async function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
    pane = Zotero.getMainWindow().ZoteroPane;
    tools = getSharedToolDefinitions('global-agent');
    session = new Session('global-agent-selection-test', { kind: 'global-agent' });
    assert.isUndefined(session.itemId);

    for (const title of ['Selected library paper', 'Other reader paper']) {
      const paper = new Zotero.Item('journalArticle');
      paper.setField('title', title);
      paper.setField('abstractNote', `${title} abstract`);
      await paper.saveTx();
      created.push(paper.id);
      if (!first) first = paper;
      else second = paper;
    }

    // A tiny actual PDF exercises PDFWorker extraction, without a remote fixture.
    const stream = 'BT /F1 12 Tf 72 720 Td (Selected library full text fixture) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((object, index) => {
      offsets.push(pdf.length);
      pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets
      .slice(1)
      .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
      .join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    pdfPath = PathUtils.join(PathUtils.tempDir, `zaibar-selection-${Date.now()}.pdf`);
    await Zotero.File.putContentsAsync(pdfPath, pdf);
    attachment = await Zotero.Attachments.importFromFile({ file: pdfPath, parentItemID: first.id });
    const otherAttachment = await Zotero.Attachments.importFromFile({ file: pdfPath, parentItemID: second.id });
    created.push(attachment.id, otherAttachment.id);
  });

  after(async function () {
    if (reader) reader.close();
    for (const id of created.reverse()) {
      if (Zotero.Items.get(id)) await Zotero.Items.erase(id);
    }
    if (pdfPath) await IOUtils.remove(pdfPath, { ignoreAbsent: true });
  });

  async function selected(input = {}) {
    return executeSharedTool(tools.get_items, { source: 'selected', ...input }, { context: createAgentToolsContext(session).get_items });
  }

  it('reads a real multi-selection from a global session and paginates it', async function () {
    await pane.selectItems([first.id, second.id]);
    const result = await selected({ limit: 1 });
    assert.equal(result.total, 2);
    assert.equal(result.nextOffset, 1);
    assert.lengthOf(result.items, 1);
    assert.include(result.items[0].abstract, 'abstract');
    const next = await selected({ offset: result.nextOffset, limit: 1 });
    assert.notEqual(next.items[0].itemId, result.items[0].itemId);
    assert.isFalse(next.truncated);
  });

  it('searches the real library via native and regex search, then fetches details by ID', async function () {
    for (const args of [{ query: 'Selected library paper' }, { query: '^selected library p.per$', useRegex: true }]) {
      const found = await executeSharedTool(tools.glob, args, {});
      assert.include(
        found.items.map((i: any) => i.itemId),
        first.id
      );
      const details = await executeSharedTool(tools.get_items, { itemIds: [first.id] }, { context: createAgentToolsContext(session).get_items });
      assert.equal(details.items[0].attachments[0].attachmentId, attachment.id);
    }
  });

  it('passes a selected paper ID to the real read handler and extracts its PDF text', async function () {
    await pane.selectItem(first.id);
    const result = await selected();
    const read = await executeSharedTool(
      tools.read,
      { itemId: result.items[0].itemId, pageRange: '1' },
      { context: createAgentToolsContext(session).read }
    );
    assert.equal(read.title, first.getField('title'));
    assert.include(read.text, 'Selected library full text fixture');
  });

  it('resolves a selected child attachment to its paper', async function () {
    await pane.selectItem(attachment.id);
    const result = await selected();
    assert.equal(result.total, 1);
    assert.equal(result.items[0].itemId, first.id);
  });

  it('keeps the library selection when a different paper is open in the reader', async function () {
    await pane.selectItem(first.id);
    reader = await Zotero.Reader.open(second.getAttachments()[0]);
    assert.isDefined(reader);
    assert.equal(pane.getSelectedItems()[0].id, second.id, 'Native pane helper follows the reader');
    const result = await selected();
    assert.equal(result.items[0].itemId, first.id, 'Tool must keep the library selection');
    reader.close();
    reader = undefined;
  });

  it('returns an empty selection after clearing the actual library list', async function () {
    pane.itemsView.selection.clearSelection();
    const result = await selected();
    assert.deepEqual(result.items, []);
    assert.equal(result.total, 0);
  });

  it('requires explicit document IDs in the global assistant and retains article defaults', async function () {
    const calls = [
      ['read', { pageRange: '1' }],
      ['grep', { pattern: 'fixture' }],
      ['capture_page', { pageNumber: 1 }],
    ] as const;
    const article = getSharedToolDefinitions('article');
    for (const [name, input] of calls) {
      assert.isFalse(tools[name].inputSchema.safeParse(input).success);
      assert.isTrue(tools[name].inputSchema.safeParse({ ...input, itemId: attachment.id }).success);
      assert.isTrue(article[name].inputSchema.safeParse(input).success);
    }
    const articleRead = await executeSharedTool(
      article.read,
      { pageRange: '1' },
      { context: { sessionKind: 'article', defaultItemId: attachment.id } }
    );
    assert.equal(articleRead.attachmentId, attachment.id);
  });

  it('snapshots the selected PDF tab and only adds context when it changes', async function () {
    const tabs = Zotero.getMainWindow().Zotero_Tabs;
    const originalTab = tabs.selectedID;
    const history: UserModelMessage[] = [];
    const readerA = await Zotero.Reader.open(attachment.id);
    try {
      const firstContext = snapshotGlobalReaderContext();
      assert.equal(firstContext?.attachmentId, attachment.id);
      const initial = globalReaderContextPrefix(firstContext, history);
      assert.include(initial, `itemId="${attachment.id}"`);
      history.push({ role: 'user', content: [{ type: 'text', text: initial + 'first question' }] });
      assert.equal(globalReaderContextPrefix(firstContext, history), '');

      const secondAttachment = second.getAttachments()[0];
      reader = await Zotero.Reader.open(secondAttachment);
      const secondContext = snapshotGlobalReaderContext();
      assert.equal(secondContext?.attachmentId, secondAttachment);
      const changed = globalReaderContextPrefix(secondContext, history);
      assert.include(changed, `User switched to the PDF attachment with itemId ${secondAttachment}`);
      assert.include(globalReaderContextPrefix(firstContext, [{ role: 'user', content: changed }]), `itemId="${attachment.id}"`);
      history.push({ role: 'user', content: changed + 'next question' });

      const compacted = carryGlobalReaderContext(history, [{ role: 'user', content: 'follow-up' }]);
      assert.equal(globalReaderContextPrefix(secondContext, compacted), '');
      tabs.select(originalTab);
      assert.isNull(snapshotGlobalReaderContext());
      const left = globalReaderContextPrefix(null, history);
      assert.include(left, 'No current PDF attachment is available.');
      history.push({ role: 'user', content: left + 'back in library' });
      assert.equal(globalReaderContextPrefix(null, history), '');
    } finally {
      tabs.select(originalTab);
      reader?.close();
      reader = undefined;
      readerA?.close();
    }
  });

  it('drags, cancels and captures a rectangle in the nested PDF document', async function () {
    const opened = await Zotero.Reader.open(attachment.id);
    try {
      await opened._initPromise;
      const win = opened._iframeWindow[0] as Window & typeof globalThis;
      let rect: DOMRect | undefined;
      for (let i = 0; i < 100; i++) {
        rect = Array.from(win.document.querySelectorAll('canvas'), (c) => c.getBoundingClientRect()).find((box) => box.width > 60 && box.height > 60);
        if (rect && rect.width > 60 && rect.height > 60) break;
        await Zotero.Promise.delay(50);
      }
      const doc = win.document;
      assert.isAbove(
        rect?.width ?? 0,
        60,
        [doc.URL, win.innerWidth, win.innerHeight, doc.querySelectorAll('canvas').length, !!doc.querySelector('#viewer')].join(' ')
      );
      const mouse = (type: string, offset: number) =>
        doc.dispatchEvent(
          new win.MouseEvent(type, {
            clientX: Math.round(rect!.left) + offset,
            clientY: Math.round(rect!.top) + offset,
            bubbles: true,
            cancelable: true,
          })
        );
      const begin = () =>
        startCaptureMode(opened as any, (image) => {
          result = image;
        });
      let result = '';
      begin();
      assert.exists(doc.querySelector('.capture-tooltip[data-zaibar-skin]'));
      mouse('mousedown', 50);
      mouse('mousemove', 10);
      await Zotero.Promise.delay(30);
      assert.equal(doc.querySelector<HTMLElement>('.capture-selection')?.style.width, '40px');
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
      assert.isNull(doc.querySelector('.capture-overlay, .capture-selection, .capture-tooltip'));
      begin();
      mouse('mousedown', 10);
      mouse('mouseup', 15);
      assert.equal(result, '');
      assert.isNull(doc.querySelector('.capture-overlay'));
      begin();
      mouse('mousedown', 50);
      mouse('mouseup', 10);
      assert.match(result, /^data:image\/png;base64,/);
      assert.isNull(doc.querySelector('.capture-overlay'));
      assert.isFalse('__zaibarUI' in win);
    } finally {
      cancelCaptureMode();
      opened.close();
    }
  });

  it('replaces the image overlay above the selection popup in the PDF reader across repeated previews', async function () {
    const original = getPref('imagePreview.location');
    const opened = await Zotero.Reader.open(attachment.id);
    try {
      await opened._initPromise;
      setPref('imagePreview.location', 'reader');
      const readerWindow = opened._iframeWindow as Window & typeof globalThis;
      const readerDoc = readerWindow.document;
      const popup = readerDoc.createElement('div');
      popup.className = 'view-popup selection-popup';
      popup.style.cssText = 'position:fixed;left:25%;top:60%;width:180px;height:64px;z-index:9999;pointer-events:auto;';
      const comment = readerDoc.createElement('textarea');
      comment.value = 'Keep this draft';
      popup.append(comment);
      readerDoc.body.append(popup);
      comment.focus();
      const leaked: string[] = [];
      const track = (e: Event) => {
        if ((e.target as Element)?.closest?.('.zaibar-image-overlay')) leaked.push(e.type);
      };
      readerWindow.addEventListener('keydown', track, true);
      readerWindow.addEventListener('focusin', track);
      readerWindow.addEventListener('pointerdown', track);
      readerWindow.addEventListener('click', track);
      const bounds = popup.getBoundingClientRect();
      const hit = () => readerDoc.elementFromPoint(bounds.left + 8, bounds.top + 8);
      assert.isTrue(popup.contains(hit()), 'the selection popup is visible before preview');
      const doc = Zotero.getMainWindow().document;
      const anchor = doc.getElementById('zaibar-sidepane-shared-input')!.shadowRoot!.querySelector<HTMLElement>('.input-area')!;
      const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
      const images = ['one', 'two'].map((caption) => ({ src: canvas.toDataURL(), caption }));
      const first = showChatImages(anchor, images, 0, opened.tabID)!;
      for (let i = 0; i < 5; i++) showChatImages(anchor, images, i % 2, opened.tabID);
      first.close();
      await Zotero.Promise.delay(100);
      assert.isNull(readerWindow[0].document.querySelector('.zaibar-image-overlay'));
      const overlays = readerDoc.querySelectorAll('.zaibar-image-overlay');
      assert.lengthOf(overlays, 1);
      assert.equal(overlays[0].querySelector('.viewer-caption')?.textContent, 'one');
      assert.isTrue(overlays[0].contains(hit()), 'the image preview intercepts clicks over the popup');
      overlays[0].dispatchEvent(new readerWindow.PointerEvent('pointerdown', { bubbles: true }));
      overlays[0].dispatchEvent(new readerWindow.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, composed: true, cancelable: true }));
      assert.equal(overlays[0].querySelector('.viewer-caption')?.textContent, 'two');
      assert.isTrue(comment.isConnected && !!comment.getClientRects().length, 'the original popup stays open beneath the image');
      overlays[0].dispatchEvent(new readerWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true, cancelable: true }));
      assert.isNull(readerDoc.querySelector('.zaibar-image-overlay'));
      const preview = showChatImages(anchor, images, 0, opened.tabID)!;
      preview.overlay.querySelector<HTMLButtonElement>('.nav-next')!.click();
      await Zotero.Promise.delay(0);
      assert.equal(preview.overlay.querySelector('.viewer-caption')?.textContent, 'two', 'clicking next advances the preview');
      preview.overlay.click();
      assert.isFalse(preview.overlay.isConnected);
      assert.isTrue(popup.contains(hit()));
      assert.strictEqual(popup.querySelector('textarea'), comment);
      assert.equal(comment.value, 'Keep this draft');
      assert.deepEqual(leaked, [], 'preview interactions stay out of the reader popup handlers');
    } finally {
      closeImageOverlay();
      setPref('imagePreview.location', original);
      opened.close();
    }
  });

  it('mounts the selection toolbar inside the PDF reader without exposing its runtime to the page', async function () {
    const auto = getPref('translate.enableAuto');
    const extend = getPref('extend-selection-context');
    const enterAction = getPref('reader.enterAction');
    setPref('reader.enterAction', 'send');
    const show = addon.chatManager.showArticleChat;
    const original = addon.data.selection;
    const send = addon.chatManager.sendChatRequest;
    const opened = await Zotero.Reader.open(attachment.id);
    try {
      await opened._initPromise;
      const win = opened._iframeWindow as Window & typeof globalThis;
      const doc = win.document;
      const target = doc.createElement('div');
      doc.body.append(target);
      setPref('translate.enableAuto', false);
      setPref('extend-selection-context', false);
      addon.data.selection = {};
      let prompt: string | undefined;
      addon.chatManager.sendChatRequest = async (request) => {
        prompt = request.userPrompt;
      };
      // Keep a synthetic selection live while exercising the actual reader realm,
      // including an Xray-waived `doc` matching Zotero's `event.detail.wrappedJSObject`
      // customEvent bridge (where `doc.nodePrincipal` is undefined unless unwaived).
      const waivedDoc = Components.utils.waiveXrays(doc);
      assert.isUndefined((waivedDoc as any).nodePrincipal);
      const position = { pageIndex: 0 };
      const source = { itemID: attachment.id, tabID: opened.tabID, _internalReader: { _type: 'pdf', getSelectionPosition: () => position } };
      addon.data._readerPopupHandler!({
        reader: source,
        doc: waivedDoc,
        params: { annotation: { text: 'Selected library', position } },
        append: (fragment: Node) => target.append(fragment),
      } as any);
      const bar = target.querySelector<HTMLElement>('.ai-bar-container')!;
      assert.exists(bar);
      assert.isFalse('__zaibarUI' in win);
      bar.querySelector<HTMLElement>('.expand-trigger-btn')!.dispatchEvent(new win.MouseEvent('mouseenter'));
      assert.exists(bar.querySelector('.model-dropdown-item'));
      const field = bar.querySelector('textarea')!;
      field.focus();
      field.value = 'Explain this';
      field.dispatchEvent(new win.Event('input', { bubbles: true }));
      await Zotero.Promise.delay(200);
      assert.isNull(bar.querySelector('.model-dropdown-menu'));
      assert.isTrue(bar.classList.contains('has-input'));
      bar.querySelector<HTMLButtonElement>('.ai-send-btn')!.click();
      await Zotero.Promise.delay(60);
      assert.equal(prompt, 'Explain this');
      assert.isTrue(field.disabled);

      // Also dispatch through Zotero's real `customEvent` bridge (which unwraps
      // `event.detail.wrappedJSObject` and clones `append` args back into the iframe).
      const bridgeTarget = doc.createElement('div');
      doc.body.append(bridgeTarget);
      const internalReader = (opened as any)._internalReader;
      const originalPosition = internalReader?.getSelectionPosition;
      if (internalReader) internalReader.getSelectionPosition = () => position;
      try {
        const detail = Components.utils.cloneInto(
          {
            type: 'renderTextSelectionPopup',
            doc,
            params: { annotation: { text: 'Bridge selection', position } },
            append: (...nodes: Node[]) => bridgeTarget.append(...nodes),
          },
          win,
          { wrapReflectors: true, cloneFunctions: true }
        );
        win.dispatchEvent(new win.CustomEvent('customEvent', { detail }));
        const bridgeBar = bridgeTarget.querySelector<HTMLElement>('.ai-bar-container');
        assert.exists(bridgeBar, 'Real reader customEvent bridge must mount the selection popup');
        assert.isNotNull(bridgeBar!.querySelector('.ai-send-btn'));
        const bridgeInput = bridgeBar!.querySelector('textarea')!;
        const pdf = opened._iframeWindow[0] as Window & typeof globalThis;
        const viewer = pdf.document.getElementById('viewerContainer')!;
        viewer.focus();
        assert.notEqual(doc.activeElement, bridgeInput);
        const button = bridgeBar!.querySelector<HTMLButtonElement>('.ai-comment-btn')!;
        const arrow = bridgeBar!.querySelector<HTMLButtonElement>('.ai-send-btn')!;
        assert.isBelow(button.getBoundingClientRect().left, arrow.getBoundingClientRect().left);
        viewer.dispatchEvent(new pdf.KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true }));
        await Zotero.Promise.delay(400);
        assert.isAbove(button.getBoundingClientRect().left, arrow.getBoundingClientRect().left);
        addon.chatManager.showArticleChat = async () => {};
        viewer.dispatchEvent(new pdf.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
        await Zotero.Promise.delay(60);
        const current = addon.chatManager.sessionsMap.get('article:' + opened.tabID)!;
        assert.equal(current.draftReferences[0]?.text, 'Bridge selection');
        assert.isUndefined(current.draftReferences[0]?.comment);
        current.draftReferences = [];

        // With Comment as the preference, plain Enter works in the PDF even
        // after typing in the toolbar and moving focus back to the page.
        setPref('reader.enterAction', 'comment');
        bridgeTarget.replaceChildren();
        win.dispatchEvent(new win.CustomEvent('customEvent', { detail }));
        const note = bridgeTarget.querySelector('textarea')!;
        note.focus();
        note.value = 'Keep this passage';
        note.dispatchEvent(new win.Event('input', { bubbles: true }));
        note.blur();
        pdf.focus();
        viewer.focus();
        assert.notEqual(doc.activeElement, note, 'Toolbar field lost focus');
        viewer.dispatchEvent(new pdf.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        await Zotero.Promise.delay(60);
        assert.equal(current.draftReferences[0]?.comment, 'Keep this passage');
        current.draftReferences = [];
      } finally {
        if (internalReader) internalReader.getSelectionPosition = originalPosition;
        bridgeTarget.remove();
      }
    } finally {
      addon.chatManager.sendChatRequest = send;
      addon.data.selection = original;
      setPref('translate.enableAuto', auto);
      addon.chatManager.showArticleChat = show;
      setPref('reader.enterAction', enterAction);
      setPref('extend-selection-context', extend);
      opened.close();
    }
  });

  it('continues toolbar conversations by default and starts fresh when disabled', async function () {
    const sourceTabId = 'popup-context-test';
    const sessionId = 'article:' + sourceTabId;
    const requests: unknown[][] = [];
    const manager = new ChatManager(sourceTabId, async (messages, session) => {
      requests.push((await messages).map((message) => message.content));
      session.pending = {};
    });
    const current = manager.getOrCreateSession({ sessionId, kind: 'article', sourceTabId, itemId: attachment.id });
    const original = getPref('reader.keepContext');
    const before = current.conversationId;
    current.conversationHistory = [
      { role: 'user', content: 'Earlier question' },
      { role: 'assistant', content: 'Earlier reply' },
    ];
    current.sourceLabel = 'Same paper';
    const route = { sessionId, sourceTabId, sessionKind: 'article' as const, itemId: attachment.id, sourceLabel: 'Same paper' };
    try {
      for (const keep of [true, false]) {
        setPref('reader.keepContext', keep);
        await manager.sendChatRequest({
          ...route,
          userPrompt: 'Explain',
          isFromPopup: true,
          selectionSnapshot: { text: 'Quote' },
        });
        assert.equal(current.conversationId === before, keep);
        assert.deepEqual(requests.at(-1)!.slice(1, -1), keep ? ['Earlier question', 'Earlier reply'] : []);
        assert.deepEqual(requests.at(-1)!.at(-1), [
          { type: 'text', text: '<reference id="1">\n<selection>Quote</selection>\n</reference>\n\n' },
          { type: 'text', text: 'Explain' },
        ]);
      }
      await manager.sendChatRequest({
        ...route,
        userPrompt: 'Compare',
        selectionSnapshot: {},
        references: [
          { key: 'one', text: 'Quote', comment: 'Why?', contextPromise: Promise.resolve(['A', 'Quote', 'B']) },
          { key: 'two', text: 'Other' },
        ],
      });
      const expected = [
        {
          type: 'text',
          text: '<reference id="1">\n<context_before>A</context_before>\n<selection>Quote</selection>\n<context_after>B</context_after>\n<comment>Why?</comment>\n</reference>\n\n',
        },
        { type: 'text', text: '<reference id="2">\n<selection>Other</selection>\n</reference>\n\n' },
        { type: 'text', text: 'Compare' },
      ];
      assert.deepEqual(requests.at(-1)!.at(-1), expected);
      assert.equal(current.lastTurnSnapshot?.displayReferences?.[0].comment, 'Why?');
      current.lastAssistantMessageId = 'retry-quoted-answer';
      const count = requests.length;
      await manager.regenerateLastResponse(current);
      assert.lengthOf(requests, count + 1);
      assert.deepEqual(requests.at(-1)!.at(-1), expected);
      assert.deepEqual(current.lastTurnSnapshot?.resolvedReferences?.[0].context, { before: 'A', after: 'B' });
      await manager.sendChatRequest({
        ...route,
        userPrompt: '',
        selectionSnapshot: {},
        references: [{ key: 'one', text: 'Quote', comment: 'New comment' }],
      });
      assert.deepEqual(requests.at(-1)!.at(-1), [
        { type: 'text', text: '<reference id="1">\n<selection>Quote</selection>\n<comment>New comment</comment>\n</reference>\n\n' },
      ]);
    } finally {
      setPref('reader.keepContext', original);
    }
  });

  it('restores reference parts through retry, disk and transcript recovery without exposing context in the bubble', async function () {
    const sourceTabId = 'parts-roundtrip';
    const sessionId = 'article:' + sourceTabId;
    const route = { sessionId, sourceTabId, sessionKind: 'article' as const, itemId: attachment.id };
    const requests: unknown[] = [];
    const manager = new ChatManager(sourceTabId, async (messages, session) => {
      requests.push((await messages).at(-1)!.content);
      session.lastAssistantMessageId = 'answer-' + requests.length;
      commitTurnHistory(session, { token: session.ensureRequestToken(), assistantText: 'Reply' });
      manager.recordCompletedTurn(session, 'Reply');
      session.pending = {};
    });
    await manager.initializeHistory();
    const current = manager.getOrCreateSession({ ...route, kind: 'article' });
    manager.startNewConversation(current);
    const id = current.conversationId!;
    try {
      await manager.sendChatRequest({
        ...route,
        userPrompt: 'Explain Live',
        selectionSnapshot: { text: 'Live', contextPromise: Promise.resolve(['Left', 'Live', 'Right']) },
      });
      await manager.sendChatRequest({
        ...route,
        userPrompt: 'Compare',
        selectionSnapshot: {},
        references: [
          { key: 'a', text: 'Quote', comment: 'Question', contextPromise: Promise.resolve(['Hidden start', 'Quote', 'Hidden end']) },
          { key: 'b', text: 'Quote', comment: 'Another', contextPromise: Promise.resolve(['Different', 'Quote', '']) },
        ],
      });
      await manager.regenerateLastResponse(current);
      assert.lengthOf(requests, 3);
      assert.deepEqual(requests[2], requests[1]);
      await manager.flushHistory();
      const restored = new ChatManager(sourceTabId);
      await restored.initializeHistory();
      const reopened = restored.getOrCreateSession({ ...route, kind: 'article' });
      assert.isTrue(restored.activateConversation(reopened, id));
      assert.lengthOf(reopened.persistedTurns, 2);
      for (const messages of [reopened.conversationHistory, turnsToContextMessages(reopened.persistedTurns)]) {
        assert.deepEqual(
          messages.map((m) => m.content),
          [requests[0], 'Reply', requests[1], 'Reply']
        );
      }
      const bubbles = JSON.stringify(chatStreamStore.getState(sessionId).entries);
      assert.include(bubbles, 'Question');
      assert.notInclude(bubbles, 'Hidden start');
    } finally {
      manager.historyStore.delete(id);
      await manager.flushHistory();
      chatStreamStore.deleteSession(sessionId);
    }
  });

  it('honors the attachment reading preference on real PDFs and accepts explicit versions', async function () {
    const translated = await Zotero.Attachments.importFromFile({ file: pdfPath, parentItemID: first.id });
    created.push(translated.id);
    translated.setField('title', 'Selected paper-COMPARE');
    await translated.saveTx();
    const preference = getPref('chat.attachmentReadStrategy');
    try {
      const read = (itemId: number) => executeSharedTool(tools.read, { itemId, pageRange: '1' }, { context: createAgentToolsContext(session).read });
      const candidateIds = async () => (await read(first.id)).candidates.map((entry: { attachmentId: number }) => entry.attachmentId);
      setPref('chat.attachmentReadStrategy', 'prefer-original');
      assert.equal((await read(first.id)).attachmentId, attachment.id);
      assert.equal((await read(translated.id)).attachmentId, translated.id);
      setPref('chat.attachmentReadStrategy', 'model-choice');
      assert.sameMembers(await candidateIds(), [attachment.id, translated.id]);

      const another = await Zotero.Attachments.importFromFile({ file: pdfPath, parentItemID: first.id });
      created.push(another.id);
      another.setField('title', 'Comparison of experiments');
      await another.saveTx();
      setPref('chat.attachmentReadStrategy', 'prefer-original');
      assert.sameMembers(await candidateIds(), [attachment.id, another.id]);

      attachment.setField('title', 'Selected paper-mono');
      another.setField('title', 'Selected paper-zh-CN');
      await attachment.saveTx();
      await another.saveTx();
      assert.sameMembers(await candidateIds(), [attachment.id, translated.id, another.id]);
    } finally {
      setPref('chat.attachmentReadStrategy', preference);
    }
  });

  it('prompts once per item and turn in manual mode and returns no text when cancelled', async function () {
    const preference = getPref('chat.attachmentReadStrategy');
    const win = Zotero.getMainWindow();
    const doc = win.document;
    const originalId = second.getAttachments()[0];
    const turn = new win.AbortController();
    const read = (input: { itemId: number; pageRange?: string; lineRange?: string }, signal = turn.signal) =>
      executeSharedTool(tools.read, input, {
        context: createAgentToolsContext(session, { turnSignal: signal }).read,
        abortSignal: signal,
      });
    let prompts = 0;
    let accept = true;
    let chosenId: number | undefined;
    let dialogError: unknown;
    const seen = new WeakSet<Element>();
    const handleDialog = () => {
      const dialog = doc.querySelector<HTMLElement>('.zaibar-modal-dialog');
      if (!dialog || seen.has(dialog)) return;
      seen.add(dialog);
      try {
        prompts++;
        const message = dialog.querySelector('.zaibar-modal-message')?.textContent ?? '';
        assert.include(message, 'Other reader paper');
        const optionButtons = [...dialog.querySelectorAll<HTMLButtonElement>('.zaibar-modal-option')];
        const labels = optionButtons.map((btn) => btn.textContent?.trim() ?? '');
        assert.lengthOf(labels, 2);
        assert.isTrue(labels.some((label) => label.endsWith(`(#${originalId})`)));
        const choiceIndex = labels.findIndex((label) => label.includes(`Other paper-dual`) && label.endsWith(`(#${chosenId})`));
        assert.isAtLeast(choiceIndex, 0);
        if (accept) {
          optionButtons[choiceIndex].click();
          dialog.querySelector<HTMLButtonElement>('[data-action="confirm"]')!.click();
        } else {
          dialog.querySelector<HTMLButtonElement>('[data-action="cancel"]')!.click();
        }
      } catch (error) {
        dialogError = error;
        closeChatDialogsForShutdown();
      }
    };
    const observer = new win.MutationObserver(() => handleDialog());
    observer.observe(doc.body ?? doc.documentElement, { childList: true, subtree: true });
    try {
      setPref('chat.attachmentReadStrategy', 'manual-choice');
      assert.equal((await read({ itemId: second.id, pageRange: '1' })).attachmentId, originalId);

      const translated = await Zotero.Attachments.importFromFile({ file: pdfPath, parentItemID: second.id });
      created.push(translated.id);
      chosenId = translated.id;
      translated.setField('title', 'Other paper-dual');
      await translated.saveTx();

      assert.isFalse(tools.read.inputSchema.safeParse({ itemId: second.id }).success);
      assert.equal((await read({ itemId: originalId, pageRange: '1' })).attachmentId, originalId);
      assert.equal(prompts, 0);

      const results = await Promise.all([read({ itemId: second.id, pageRange: '1' }), read({ itemId: second.id, lineRange: '1' })]);
      if (dialogError) throw dialogError;
      assert.deepEqual(
        results.map((result) => result.attachmentId),
        [translated.id, translated.id]
      );
      assert.equal(prompts, 1);

      accept = false;
      const nextTurn = new win.AbortController();
      const cancelled = await read({ itemId: second.id, pageRange: '1' }, nextTurn.signal);
      if (dialogError) throw dialogError;
      assert.include(cancelled.error, 'cancelled PDF selection');
      assert.notProperty(cancelled, 'text');
      assert.notProperty(cancelled, 'candidates');
      await read({ itemId: second.id, pageRange: '1' }, nextTurn.signal);
      if (dialogError) throw dialogError;
      assert.equal(prompts, 2);
    } finally {
      observer.disconnect();
      closeChatDialogsForShutdown();
      setPref('chat.attachmentReadStrategy', preference);
    }
  });
});
