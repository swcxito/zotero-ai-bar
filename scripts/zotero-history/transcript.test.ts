import { assert } from 'chai';
import { commitTurnHistory } from '../../src/modules/turnHistory';
import { chatStreamStore } from '../../src/modules/chatStreamStore';
import { ChatManager, Session } from '../../src/modules/chatManager';
import { renderPersistedTranscript } from '../../src/ui/hosts/chat/chatUI';
import { ChatHistoryStore, type PersistedTurn } from '../../src/modules/chatHistoryStore';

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
    assert.equal(answers().filter((text) => text === 'Answer live').length, 1);
  });

  it('cancels pending replies when a new conversation clears the container', async function () {
    const rendering = renderPersistedTranscript(session, container);
    session.conversationId = 'empty-conversation';
    container.replaceChildren();
    container.dataset.conversationId = session.conversationId;
    await rendering;
    assert.lengthOf(container.children, 0);
  });

  it('restores a transcript-only file, continues it and reloads each turn exactly once', async function () {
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
