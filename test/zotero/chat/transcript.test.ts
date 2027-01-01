import { assert } from 'chai';
import { getChatUI } from '../../../src/runtime/chatRuntime';
import { getPref, setPref } from '../../../src/utils/prefs';
import { createUnifiedStreamRunner } from '../../../src/modules/uiMessageStream';
import { getString } from '../../../src/utils/locale';
import { bindSessionPageToStore, clearChatMessages, copyTranscriptEntry } from '../../../src/ui/hosts/chat/messages';
import { createChatViewCommands } from '../../../src/ui/hosts/chat/chatUI';
import { commitTurnHistory } from '../../../src/modules/turnHistory';
import { chatStreamStore } from '../../../src/modules/chatStreamStore';
import { ChatManager, Session } from '../../../src/modules/chatManager';
import { renderPersistedTranscript } from '../../../src/ui/hosts/chat/chatUI';
import { ChatHistoryStore, type PersistedTurn } from '../../../src/modules/chatHistoryStore';

describe('History transcript rendering in real Zotero', function () {
  let container: HTMLElement;
  let session: Session;

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
  });

  beforeEach(function () {
    const doc = Zotero.getMainWindow().document;
    container = doc.createElement('div');
    doc.documentElement.appendChild(container);
    session = new Session('history-render-test', { kind: 'global-agent' });
    session.conversationId = 'history-render-conversation';
    session.persistedTurns = [turn('first'), turn('second')];
  });

  afterEach(function () {
    chatStreamStore.deleteSession(session.id);
    container.remove();
  });

  function turn(id: string): PersistedTurn {
    return { id, createdAt: 1, userText: `Question ${id}`, assistantMarkdown: `Answer ${id}` };
  }

  function answers() {
    return [...container.querySelectorAll<HTMLElement>('[data-markdown]')].map((node) => node.dataset.markdown);
  }

  it('renders each reply once when automatic refresh and forced history activation overlap', async function () {
    // Activation notifies workspace subscribers before onActivate forces a render.
    await Promise.all([renderPersistedTranscript(session, container), renderPersistedTranscript(session, container, true)]);
    assert.deepEqual(answers(), ['Answer first', 'Answer second']);
    assert.lengthOf(container.querySelectorAll('[data-chat-role="user"]'), 2);
  });

  it('opens links in restored replies', async function () {
    const url = 'https://example.org/reference?a=1&b=2';
    session.persistedTurns[0].assistantMarkdown = `[Reference](${url.replace('&', '&amp;')})`;
    await renderPersistedTranscript(session, container);

    const launched: string[] = [];
    const launchURL = Zotero.launchURL;
    Zotero.launchURL = (href) => void launched.push(href);
    try {
      container.querySelector('a')!.click();
      assert.deepEqual(launched, [url]);
    } finally {
      Zotero.launchURL = launchURL;
    }
  });

  it('never appends an old reply after switching conversations during Markdown rendering', async function () {
    const oldRender = renderPersistedTranscript(session, container);
    session.conversationId = 'new-conversation';
    session.persistedTurns = [turn('new')];
    const newRender = renderPersistedTranscript(session, container);
    await Promise.all([oldRender, newRender]);
    assert.deepEqual(answers(), ['Answer new']);
    assert.notInclude(container.textContent!, 'Question first');
  });

  it('does not replay a newly saved live reply while restoring older turns', async function () {
    const rendering = renderPersistedTranscript(session, container);
    session.persistedTurns.push(turn('live'));
    const liveReply = container.ownerDocument.createElement('div');
    liveReply.dataset.markdown = 'Answer live';
    container.appendChild(liveReply);
    await rendering;
    assert.deepEqual(answers(), ['Answer first', 'Answer second', 'Answer live']);
  });

  it('cancels pending replies when a new conversation clears the container', async function () {
    const rendering = renderPersistedTranscript(session, container);
    session.conversationId = 'empty-conversation';
    container.replaceChildren();
    container.dataset.conversationId = session.conversationId;
    await rendering;
    assert.lengthOf(container.children, 0);
  });

  describe('registered Svelte message list', function () {
    let messages: HTMLElement;
    let cleanup: () => void;
    let batches: number[];

    beforeEach(function () {
      const commands = createChatViewCommands({ getSession: () => session, getContainer: () => messages });
      const page = getChatUI(container.ownerDocument).sessionPage(container, {
        sidebar: true,
        commands,
        copyEntry: (entry, element, markdown) => copyTranscriptEntry(entry, element, markdown, commands.copyText),
        t: getString,
        turnLabel: String,
        translationLabel: String,
      });
      messages = page.messageContainer;
      batches = [];
      const release = bindSessionPageToStore(session.id, {
        ...page,
        setEntries(batch, position) {
          if (batch.length) batches.push(batch.length);
          return page.setEntries(batch, position);
        },
      });
      cleanup = () => {
        release.dispose();
        page.destroy();
      };
    });

    afterEach(function () {
      cleanup();
    });

    it('restores opted-in thinking and tool cards without including them in the answer or model context', async function () {
      const previous = getPref('chat.saveActivity');
      const manager = new ChatManager('activity-history');
      await manager.initializeHistory();
      const id = 'activity-' + Date.now();
      session.conversationId = id;
      session.persistedTurns = [];
      const restored = new ChatManager('activity-restored');
      try {
        for (const [index, enabled] of [false, true, true, false].entries()) {
          setPref('chat.saveActivity', enabled);
          const runner = createUnifiedStreamRunner({ sessionId: session.id, requestId: index, messageId: 'msg-' + index, backend: 'api' });
          session.pending = { streamRunner: runner, displayUserText: 'Question ' + index };
          const { chunks } = runner;
          chunks.pushReasoningStart('r');
          chunks.pushReasoningDelta('r', 'Thought ' + index);
          chunks.pushReasoningEnd('r');
          if (index !== 2) {
            chunks.pushTextDelta('pre', 'Checking document', 'commentary');
            chunks.endText('pre');
            chunks.push({ type: 'tool-input-available', toolCallId: 'tc', toolName: 'read', input: { fullText: true }, dynamic: true });
            chunks.push({
              type: 'tool-output-available',
              toolCallId: 'tc',
              output: { text: 'Excerpt ' + 'x'.repeat(5000), returnedPageRange: '1-271' },
              dynamic: true,
            });
          }
          chunks.pushTextDelta('final', 'Answer ' + index, 'final_answer');
          chunks.finish();
          manager.recordCompletedTurn(session, (await runner.done).answerMarkdown);
          session.pending = {};
        }
        await manager.flushHistory();
        const exported = manager.historyStore.getSnapshot().conversations.find((entry) => entry.id === id)!;
        assert.notMatch(JSON.stringify(exported.contextMessages), /Thought|Checking document|Excerpt/);
        assert.deepEqual(
          exported.turns.map((turn) => !!turn.activity),
          [false, true, true, false]
        );
        const stored = JSON.stringify(exported.turns[1].activity);
        assert.notMatch(stored, /payloadRef|toolCallId|providerMetadata|x{300}/);
        await restored.initializeHistory();
        restored.sessionsMap.set(session.id, session);
        assert.isTrue(restored.activateConversation(session, id));
        for (let i = 0; i < 60 && !messages.querySelector('.chat-tool-commentary')?.textContent; i++) await Zotero.Promise.delay(20);
        const replies = messages.querySelectorAll<HTMLElement>('[data-chat-role="assistant"]');
        assert.lengthOf(replies, 4);
        assert.lengthOf(messages.querySelectorAll('.chat-reasoning'), 2);
        assert.lengthOf(messages.querySelectorAll('.chat-tool-activity'), 1);
        const reply = replies[1];
        const toggle = reply.querySelector<HTMLButtonElement>('.chat-tool-activity-toggle')!;
        assert.equal(toggle.getAttribute('aria-expanded'), 'false');
        toggle.click();
        assert.equal(toggle.getAttribute('aria-expanded'), 'true');
        assert.include(reply.querySelector('.chat-reasoning-text')?.textContent, 'Thought 1');
        assert.include(reply.querySelector('.chat-tool-commentary')?.textContent, 'Checking document');
        assert.include(reply.querySelector('.tool-call-box:not(.chat-reasoning) .tool-call-summary')?.textContent, '1-271');
        assert.include(reply.querySelector('.tool-call-box:not(.chat-reasoning) .tool-call-details')?.textContent, 'Excerpt');
        assert.equal(reply.dataset.chatPreviewText, 'Answer 1');
        const entry = chatStreamStore.getState(session.id).entries[3];
        const copied: string[] = [];
        for (const markdown of [true, false]) copyTranscriptEntry(entry, reply, markdown, (text) => !!copied.push(text));
        assert.deepEqual(copied, ['Answer 1', 'Answer 1']);
        assert.include(replies[2].querySelector('.chat-reasoning-text')?.textContent, 'Thought 2');
        assert.notMatch(JSON.stringify(session.conversationHistory), /Thought|Checking document|Excerpt/);
        restored.deleteConversation(session, id);
        await restored.flushHistory();
        assert.isUndefined(restored.historyStore.get(id));
      } finally {
        setPref('chat.saveActivity', previous);
        await restored.flushHistory();
        manager.historyStore.delete(id);
        await manager.flushHistory();
      }
    });

    it('restores local image-only turns and captions after a disk round trip and drops deleted attachments', async function () {
      const previous = addon.data.userProviderConfigV2;
      const requests: unknown[] = [];
      const manager = new ChatManager('image-history', async (messages, current) => {
        requests.push((await messages).at(-1)!.content);
        current.lastAssistantMessageId = 'answer-' + requests.length;
        commitTurnHistory(current, { token: current.ensureRequestToken(), assistantText: 'Image answer' });
        manager.recordCompletedTurn(current, 'Image answer');
        current.pending = {};
      });
      await manager.initializeHistory();
      manager.sessionsMap.set(session.id, session);
      const id = 'image-history-' + Date.now();
      session.conversationId = id;
      session.persistedTurns = [];
      const canvas = container.ownerDocument.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
      const src = canvas.toDataURL();
      const images = [{ src }, { src, caption: 'Fig. 2' }];
      const restored = new ChatManager('image-history-restored');
      try {
        addon.data.userProviderConfigV2 = {
          active: { providerId: 'fixture', modelId: 'vision' },
          addedModels: [{ id: 'vision', providerId: 'fixture', modalities: { input: ['text', 'image'] } }],
        } as any;
        const route = { sessionId: session.id, sessionKind: 'global-agent' as const, selectionSnapshot: {}, globalReaderContext: null };
        await manager.sendChatRequest({ ...route, images, userPrompt: '' });
        await manager.sendChatRequest({ ...route, images: [images[0]], userPrompt: 'With a question' });
        await manager.regenerateLastResponse(session);
        assert.lengthOf(requests, 3);
        assert.deepEqual(requests[1], requests[2]);
        await manager.flushHistory();
        const exported = manager.historyStore.getSnapshot().conversations.find((c) => c.id === id)!;
        assert.notInclude(JSON.stringify(exported), src, 'no attachment bytes in the sync payload');
        const file = PathUtils.join(PathUtils.profileDir, addon.data.config.addonRef, 'chat-images', id + '_' + exported.turns[0].id + '.json');
        assert.isTrue(await IOUtils.exists(file));
        await restored.initializeHistory();
        restored.sessionsMap.set(session.id, session);
        assert.isTrue(restored.activateConversation(session, id));
        for (let i = 0; i < 60 && messages.querySelectorAll('.chat-image-thumbnail').length !== 3; i++) await Zotero.Promise.delay(20);
        const thumbs = messages.querySelectorAll<HTMLButtonElement>('.chat-image-thumbnail');
        assert.lengthOf(thumbs, 3);
        assert.equal(thumbs[1].title, 'Fig. 2');
        assert.equal(thumbs[1].querySelector('img')?.src, src);
        assert.include(messages.textContent, 'With a question');
        thumbs[1].click();
        const preview = container.ownerDocument.querySelector<HTMLElement>('.zaibar-image-overlay')!;
        assert.equal(preview.querySelector('.viewer-caption')?.textContent, 'Fig. 2');
        preview.click();
        assert.notInclude(JSON.stringify(session.conversationHistory), src);
        restored.deleteConversation(session, id);
        await restored.flushHistory();
        assert.isFalse(await IOUtils.exists(file));
      } finally {
        addon.data.userProviderConfigV2 = previous;
        await restored.flushHistory();
        manager.historyStore.delete(id);
        await manager.flushHistory();
      }
    });

    it('mounts one historical batch before a live reply without losing its view or content', async function () {
      session.persistedTurns = Array.from({ length: 40 }, (_, i) => turn(String(i)));
      const restoring = renderPersistedTranscript(session, messages);
      const { messageId, snapshot } = chatStreamStore.startAssistantTurn({ sessionId: session.id, requestId: 1, backend: 'api' });
      const live = messages.lastElementChild!;
      chatStreamStore.updateAssistantSnapshot(session.id, 1, {
        ...snapshot,
        revision: 1,
        started: true,
        answerMarkdown: 'live answer',
        message: { ...snapshot.message, parts: [{ type: 'text', text: 'live answer', state: 'streaming' }] },
      });
      await restoring;
      await Zotero.Promise.delay(100);
      assert.deepEqual(batches, [80, 81, 81]);
      assert.strictEqual(messages.lastElementChild, live);
      assert.equal(chatStreamStore.getState(session.id).entries.at(-1)?.id, messageId);
      assert.include(live.textContent, 'live answer');
      const replies = Array.from(messages.querySelectorAll<HTMLElement>('[data-markdown]'));
      assert.deepEqual(
        replies.filter((el) => el !== live).map((el) => el.dataset.markdown),
        Array.from({ length: 40 }, (_, i) => 'Answer ' + i)
      );
      assert.isNull(replies[0].querySelector('.chat-actions.hidden'));
      clearChatMessages(messages);
      assert.isFalse(live.isConnected);
      assert.isFalse(replies[0].isConnected);
      assert.equal(messages.childElementCount, 0);
    });

    it('discards a superseded batch and preserves translations, links and per-row copy targets', async function () {
      const stale = renderPersistedTranscript(session, messages);
      session.conversationId = 'replacement';
      const markdown = 'See [results](https://example.org/) and $x_1$.';
      session.persistedTurns = [
        {
          ...turn('new'),
          referenceText: 'Selected text',
          referenceLocation: { attachmentKey: 'ABC12345', pageLabel: 'iv', position: { pageIndex: 3, rects: [[0, 0, 1, 1]] } },
          usage: { promptTokens: 100, cachedTokens: 25, completionTokens: 10 },
          sourceLabel: 'Paper',
          assistantMarkdown: markdown,
        },
        { id: 'translation', createdAt: 2, referenceText: 'Original text', assistantMarkdown: 'Translation' },
      ];
      await Promise.all([stale, renderPersistedTranscript(session, messages)]);
      assert.deepEqual(batches, [4, 3]);
      await Zotero.Promise.delay(100);
      const [user, reply, translation] = Array.from(messages.children) as HTMLElement[];
      assert.include(user.querySelector('.chat-reference-card')?.textContent, 'Selected text');
      assert.include(user.querySelector<HTMLElement>('.chat-reference-text')!.title, 'iv');
      assert.include(reply.querySelector('.chat-token-usage')?.textContent, getString('token-usage-cached-short', { args: { percent: 25 } }));
      assert.include(reply.querySelector('.chat-source-label')?.textContent, 'Paper');
      assert.equal(reply.querySelector('a')?.dataset.bound, '1');
      assert.equal(reply.dataset.chatPreviewText, 'See results and $x_1$.');
      assert.equal(translation.dataset.chatTranslationPreview, 'Original text');
      assert.equal(translation.dataset.chatPreviewText, 'Translation');
      const copied: string[] = [];
      const previous = (globalThis as any).ztoolkit;
      try {
        (globalThis as any).ztoolkit = {
          Clipboard: class {
            addText(text: string) {
              return { copy: () => copied.push(text) };
            }
          },
        };
        reply.querySelectorAll<HTMLButtonElement>('.chat-actions button')[1].click();
        translation.querySelector<HTMLButtonElement>('.chat-actions button')!.click();
        reply.querySelector<HTMLButtonElement>('.chat-actions button')!.click();
        assert.deepEqual(copied, [markdown, 'Translation', 'See results and $x_1$.']);
        assert.exists(reply.querySelector('.katex'));
      } finally {
        (globalThis as any).ztoolkit = previous;
      }
    });
  });

  it('restores replies and their cache badge after writing and reading the actual history file', async function () {
    session.persistedTurns[1].usage = { promptTokens: 400, completionTokens: 120, totalTokens: 520, cachedTokens: 300, cacheWriteTokens: 40 };
    const store = new ChatHistoryStore();
    await store.initialize();
    const id = `history-roundtrip-${Date.now()}`;
    try {
      store.upsert({
        id,
        scope: 'global-agent',
        kind: 'global-agent',
        title: 'Transcript roundtrip',
        favorite: false,
        createdAt: Date.now(),
        lastMessageAt: Date.now(),
        turns: session.persistedTurns,
        contextMessages: [],
      });
      await store.flush();
      const manager = new ChatManager('history-roundtrip-tab');
      await manager.initializeHistory();
      manager.sessionsMap.set(session.id, session);
      assert.isTrue(manager.activateConversation(session, id));
      const prior = ['Question first', 'Answer first', 'Question second', 'Answer second'];
      assert.deepEqual(
        session.conversationHistory.map((message) => message.content),
        prior
      );
      await Promise.all([renderPersistedTranscript(session, container), renderPersistedTranscript(session, container, true)]);
      assert.deepEqual(answers(), ['Answer first', 'Answer second']);
      const badges = container.querySelectorAll<HTMLElement>('.chat-token-usage');
      assert.lengthOf(badges, 1, 'the older reply has no saved usage');
      assert.equal(badges[0].closest('[data-markdown]')?.getAttribute('data-markdown'), 'Answer second');
      const cachedShare = getString('token-usage-cached-short', { args: { percent: 75 } });
      assert.equal(badges[0].textContent, `↑400 (${cachedShare}) ↓120`);
      assert.include(badges[0].title, `${getString('token-usage-cache-read')}: 300`);
      assert.include(badges[0].title, `${getString('token-usage-cache-write')}: 40`);
      session.pending = { userMessage: { role: 'user', content: 'Follow-up' }, displayUserText: 'Follow-up' };
      assert.isTrue(commitTurnHistory(session, { token: session.ensureRequestToken(), assistantText: 'Continued' }));
      manager.recordCompletedTurn(session, 'Continued');
      await manager.flushHistory();
      const restored = new ChatHistoryStore();
      await restored.initialize();
      const saved = restored.get(id)!;
      assert.deepEqual(
        saved.turns.map((turn) => turn.assistantMarkdown),
        ['Answer first', 'Answer second', 'Continued']
      );
      assert.deepEqual(
        saved.contextMessages.map((message) => message.content),
        [...prior, 'Follow-up', 'Continued']
      );
    } finally {
      store.delete(id);
      await store.flush();
    }
  });
});
