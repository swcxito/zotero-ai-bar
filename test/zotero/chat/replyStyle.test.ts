import { assert } from 'chai';
import { sanitizeHistoryFile, type PersistedConversation } from '../../../src/modules/chatHistoryStore';
import { mountInputArea } from '../../../src/ui/hosts/chat/inputArea';
import { getPref, setPref } from '../../../src/utils/prefs';
import type { UserPrompt } from '../../../src/types';
import { getString } from '../../../src/utils/locale';
import { config } from '../../../package.json';

const styles: UserPrompt[] = [
  { id: 'style-reviewer', name: 'Reviewer', description: 'Point out weaknesses first', prompt: 'Answer as a critical reviewer.' },
  { id: 'style-plain', name: 'Plain language', description: '', prompt: 'Explain in plain language.', type: 'style' },
  { id: 'style-tool', name: 'Toolbar helper', description: 'Toolbar only', prompt: 'Summarize selected passage.', type: 'tool' },
  { id: 'style-empty', name: 'Empty', description: '', prompt: '   ', type: 'style' },
];

function conversation(id: string, replyStyle?: unknown): PersistedConversation {
  return {
    id,
    scope: 'global-agent',
    kind: 'global-agent',
    title: 'Reply style test',
    favorite: false,
    createdAt: 1,
    lastMessageAt: 1,
    turns: [{ id: `${id}-turn`, createdAt: 1, userText: 'Question', assistantMarkdown: 'Answer' }],
    contextMessages: [],
    ...(replyStyle !== undefined ? { replyStyle } : {}),
  } as PersistedConversation;
}

describe('reply style', function () {
  let savedPrompts: UserPrompt[] | undefined;
  let savedDefault: unknown;
  const sessionIds: string[] = [];
  const conversationIds: string[] = [];

  // Each suite in test/ sets up the plugin globals itself; another suite may have restored them.
  const scope = globalThis as any;
  let originalGlobals: { addon: any; ztoolkit: any };

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    originalGlobals = { addon: scope.addon, ztoolkit: scope.ztoolkit };
    scope.addon = (Zotero as any)[config.addonInstance];
    scope.ztoolkit = scope.addon.data.ztoolkit;
  });

  after(function () {
    scope.addon = originalGlobals.addon;
    scope.ztoolkit = originalGlobals.ztoolkit;
  });

  beforeEach(function () {
    savedPrompts = addon.data.userPrompts;
    savedDefault = getPref('chat.defaultReplyStyle');
    addon.data.userPrompts = styles.map((style) => ({ ...style }));
    setPref('chat.defaultReplyStyle', '');
  });

  afterEach(function () {
    addon.data.userPrompts = savedPrompts;
    setPref('chat.defaultReplyStyle', (savedDefault as string) ?? '');
    for (const id of sessionIds.splice(0)) addon.chatManager.sessionsMap.delete(id);
    for (const id of conversationIds.splice(0)) addon.chatManager.historyStore.delete(id);
  });

  function session() {
    const id = `reply-style-${Date.now()}-${sessionIds.length}`;
    sessionIds.push(id);
    return addon.chatManager.getOrCreateSession({ sessionId: id, kind: 'global-agent' });
  }

  it('keeps a saved reply style and drops malformed ones', function () {
    const file = sanitizeHistoryFile({
      version: 2,
      activeByScope: {},
      conversations: [conversation('a', 'style-reviewer'), conversation('b', 42), conversation('c', ''), conversation('d')],
    });
    if (!file || file === 'unsupported') return assert.fail('history should load');
    const byId = Object.fromEntries(file.conversations.map((entry) => [entry.id, entry.replyStyle]));
    assert.deepEqual(byId, { a: 'style-reviewer', b: undefined, c: undefined, d: undefined });
  });

  it('adds the chosen prompt once, at the end of the system prompt', async function () {
    const current = session();
    const plain = await addon.chatManager.buildSystemContent({ session: current, chatMode: 'normal' });
    assert.notInclude(plain, '# Reply Style');

    current.replyStyleId = 'style-reviewer';
    const styled = await addon.chatManager.buildSystemContent({ session: current, chatMode: 'normal' });
    assert.isTrue(styled.startsWith(plain), 'the earlier system prompt stays unchanged so it can still be cached');
    assert.isTrue(styled.trimEnd().endsWith('Answer as a critical reviewer.\n</reply-style>'));
    assert.equal(styled.split('Answer as a critical reviewer.').length, 2);

    current.replyStyleId = 'style-tool';
    assert.equal(await addon.chatManager.buildSystemContent({ session: current, chatMode: 'normal' }), plain, 'a tool-only prompt adds nothing');
    current.replyStyleId = 'style-empty';
    assert.equal(await addon.chatManager.buildSystemContent({ session: current, chatMode: 'normal' }), plain, 'a prompt without text adds nothing');
    current.replyStyleId = 'style-deleted';
    assert.equal(await addon.chatManager.buildSystemContent({ session: current, chatMode: 'normal' }), plain, 'a deleted prompt falls back to none');
  });

  it('starts new conversations with the default and keeps each conversation’s own choice', function () {
    setPref('chat.defaultReplyStyle', 'style-plain');
    const current = session();
    assert.isTrue(addon.chatManager.startNewConversation(current));
    assert.equal(current.replyStyleId, 'style-plain');

    const saved = conversation(`reply-style-saved-${Date.now()}`, 'style-reviewer');
    conversationIds.push(saved.id);
    addon.chatManager.historyStore.upsert(saved);
    assert.isTrue(addon.chatManager.activateConversation(current, saved.id));
    assert.equal(current.replyStyleId, 'style-reviewer', 'a saved conversation keeps its own reply style');

    addon.chatManager.setReplyStyle(current, 'style-tool');
    assert.equal(current.replyStyleId, '', 'a tool-only prompt cannot be selected as reply style');
    addon.chatManager.setReplyStyle(current, '');
    assert.equal(current.replyStyleId, '');
    assert.isUndefined(addon.chatManager.historyStore.get(saved.id)?.replyStyle, 'the change is saved with the conversation');
    addon.chatManager.setReplyStyle(current, 'style-plain');
    assert.equal(addon.chatManager.historyStore.get(saved.id)?.replyStyle, 'style-plain');

    setPref('chat.defaultReplyStyle', 'style-tool');
    assert.isTrue(addon.chatManager.startNewConversation(current));
    assert.equal(current.replyStyleId, '', 'a tool-only default prompt falls back to none');

    setPref('chat.defaultReplyStyle', 'style-deleted');
    assert.isTrue(addon.chatManager.startNewConversation(current));
    assert.equal(current.replyStyleId, '', 'a deleted default prompt falls back to none');
  });

  it('labels the button for none and shows the chosen style name', function () {
    const doc = Zotero.getMainWindow().document;
    const shell = doc.createElement('div');
    doc.documentElement.appendChild(shell);
    const shadow = shell.attachShadow({ mode: 'open' });
    const id = `reply-style-ui-${Date.now()}`;
    sessionIds.push(id);
    const api = mountInputArea(shadow, id, { sessionKind: 'global-agent', chatModeAdjustable: false });
    const wrapper = api.element;
    const button = wrapper.querySelector<HTMLButtonElement>('.input-reply-style-btn')!;
    try {
      assert.equal(button.namespaceURI, 'http://www.w3.org/1999/xhtml');
      assert.equal(button.previousElementSibling?.classList.contains('input-chat-mode-btn'), true, 'the button sits next to the chat mode');
      assert.equal(button.textContent?.trim(), getString('input-reply-style-none-label'), 'a short label while no reply style is chosen');
      assert.isFalse(button.classList.contains('text-skin-accent-soft-ink'));
      assert.isNotNull(button.querySelector('svg'));

      button.click();
      let popup = shadow.querySelector('.reply-style-dropdown')!;
      assert.isTrue(popup.classList.contains('chat-mode-dropdown'), 'skins style the menu like the chat mode menu');
      const labels = Array.from(popup.querySelectorAll('button')).map((item) => item.textContent?.trim());
      assert.deepEqual(
        labels,
        [getString('reply-style-none'), 'Reviewer', 'Plain language', getString('reply-style-manage')],
        'prompts without text or marked tool-only are left out'
      );
      assert.equal(popup.querySelector('.is-selected')?.textContent?.trim(), getString('reply-style-none'));
      const reviewer = Array.from(popup.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent?.trim() === 'Reviewer')!;
      assert.equal(reviewer.title, 'Point out weaknesses first');
      reviewer.click();

      const current = addon.chatManager.sessionsMap.get(id)!;
      assert.equal(current.replyStyleId, 'style-reviewer');
      assert.equal(button.textContent?.trim(), 'Reviewer');
      assert.equal(button.title, getString('input-reply-style-active', { args: { name: 'Reviewer' } }));
      assert.include(button.title, 'Reviewer');
      assert.isTrue(button.classList.contains('text-skin-accent-soft-ink'));

      button.click();
      popup = shadow.querySelector('.reply-style-dropdown')!;
      assert.equal(popup.querySelector('.is-selected')?.textContent?.trim(), 'Reviewer');
    } finally {
      api.dispose();
      shell.remove();
    }
  });
});
