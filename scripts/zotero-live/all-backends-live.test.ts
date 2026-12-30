import { assert } from 'chai';
import { codexRuntime } from '../../src/modules/codex/runtime';
import { publishModels as publishCodexModels } from '../../src/modules/codex/settings';
import { CODEX_PROVIDER_ID } from '../../src/modules/codex/policy';
import { checkClaudeCode, listClaudeCodeModels, stopClaudeCode } from '../../src/modules/claudeCode/runtime';
import { publishClaudeCodeModels } from '../../src/modules/claudeCode/settings';
import { CLAUDE_CODE_PROVIDER_ID } from '../../src/modules/claudeCode/protocol';
import { checkAgy, stopAgy } from '../../src/modules/agy/runtime';
import { publishAgyModels } from '../../src/modules/agy/settings';
import { AGY_PROVIDER_ID } from '../../src/modules/agy/protocol';
import { saveV2Config } from '../../src/utils/providers';
import { clearPref, getPref, setPref } from '../../src/utils/prefs';
import { buildStructuredTranslationPrompt } from '../../src/utils/translation';

/**
 * Explicit --live only. Runs in isolated Zotero (.scaffold/test/{profile,data}),
 * never touching user library documents or closing the user's running Zotero.
 * Reads DEEPSEEK_API_KEY strictly from process env (e.g. `set -a && source ../.env && set +a`)
 * and never logs credentials, emails, or tokens.
 */
describe('Live online E2E across DeepSeek API and subscription backends in isolated Zotero', function () {
  this.timeout(120000);

  const SID = 'global-agent';
  let originalV2: any;

  function envVar(name: string): string {
    try {
      return (Services.env.get(name) || '').trim();
    } catch {
      return '';
    }
  }

  function isBackendEnabled(name: string): boolean {
    const filter = envVar('ZAIBAR_LIVE_BACKEND');
    if (!filter) return true;
    return filter
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .includes(name.toLowerCase());
  }

  function assistantRoot(sessionId = SID): HTMLElement | null {
    const body = addon.data.sidePaneBodyMap.get(sessionId);
    const container =
      body?.querySelector('#ai-bar-chat-root')?.shadowRoot?.querySelector('.message-container') ?? body?.querySelector('.message-container');
    if (!container) return null;
    const nodes = container.querySelectorAll<HTMLElement>('[data-chat-role="assistant"]');
    return nodes.length ? nodes[nodes.length - 1] : null;
  }

  async function waitForDom(predicate: () => unknown, timeoutMs = 8000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (predicate()) return;
      await Zotero.Promise.delay(25);
    }
  }

  async function runLive(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err: any) {
      if (err?.name === 'AssertionError' || err?.message === 'sync skip; aborting execution') throw err;
      assert.fail(`[live-err] ${String(err?.message || err)} | ${String(err?.stack || '').slice(0, 600)}`);
    }
  }

  async function ensureDeepSeekModel(modelId: 'deepseek-chat' | 'deepseek-reasoner', apiKey: string) {
    const v2 = addon.data.userProviderConfigV2!;
    const common = (addon.data.commonProviders as any)?.deepseek;
    const commonModel = common?.models?.[modelId];
    v2.addedProviders.deepseek = {
      id: 'deepseek',
      name: common?.name || 'DeepSeek',
      npm: common?.npm || '@ai-sdk/openai-compatible',
      api: common?.api || 'https://api.deepseek.com',
      env: common?.env || ['DEEPSEEK_API_KEY'],
    };
    v2.env.deepseek = { ...(v2.env.deepseek || {}), DEEPSEEK_API_KEY: apiKey };
    if (!v2.addedModels.some((m) => m.providerId === 'deepseek' && m.id === modelId)) {
      v2.addedModels.push({
        ...(commonModel || { id: modelId, name: modelId }),
        id: modelId,
        name: commonModel?.name || modelId,
        providerId: 'deepseek',
        enabled: true,
      } as any);
    }
    v2.active = { providerId: 'deepseek' as any, modelId };
    await saveV2Config(v2);
  }

  async function resetGlobalSession(mode: 'normal' | 'agent' = 'agent') {
    const session = addon.chatManager.getOrCreateSession({ sessionId: SID, kind: 'global-agent' });
    session.conversationHistory = [];
    session.codex = undefined;
    session.pending = {};
    session.lockedChatMode = mode;
    session.chatMode = mode;
    session.thinkingEffort = 'none';
    addon.chatManager.streamStore.clear(SID);
    addon.chatManager.startNewConversation(session);
    await Zotero.Promise.delay(30);
    return session;
  }

  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
    originalV2 = JSON.parse(JSON.stringify(addon.data.userProviderConfigV2));
  });

  after(async function () {
    const session = addon.chatManager.sessionsMap.get(SID);
    if (session) session.lockedChatMode = 'agent';
    try {
      await codexRuntime.stop();
    } catch {
      // Ignore shutdown cleanup errors.
    }
    try {
      stopClaudeCode();
    } catch {
      // Ignore.
    }
    try {
      stopAgy();
    } catch {
      // Ignore.
    }
    if (originalV2) {
      addon.data.userProviderConfigV2 = originalV2;
      await saveV2Config(originalV2);
    }
  });

  it('DeepSeek API: streaming Markdown+KaTeX, multi-turn memory, Agent tree tool call, structured translation, and Stop cancellation', async function () {
    if (!isBackendEnabled('deepseek')) {
      this.skip();
      return;
    }
    const apiKey = envVar('DEEPSEEK_API_KEY');
    if (!apiKey) {
      this.skip();
      return;
    }

    await runLive(async () => {
      await ensureDeepSeekModel('deepseek-chat', apiKey);
      const session = await resetGlobalSession('normal');

      // 1) Normal streaming Markdown + KaTeX math in live sidePane Shadow DOM.
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: '只回复一行：使用 **加粗** 写出关键词 ALPHA42 和行内公式 $E=mc^2$。不要调用工具。',
        isFromPopup: true,
      });
      const snap1 = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.isDefined(snap1);
      assert.include(snap1!.answerMarkdown, 'ALPHA42');
      await waitForDom(() => assistantRoot()?.querySelector('strong') && assistantRoot()?.querySelector('.katex'));
      const dom1 = assistantRoot()!;
      assert.isNotNull(dom1.querySelector('strong'), 'Markdown bold must render in live DOM');
      assert.isNotNull(dom1.querySelector('.katex'), 'KaTeX math must render in live DOM');
      assert.isAbove(session.lastUsage?.totalTokens ?? 0, 0);
      assert.isAtLeast(session.conversationHistory.length, 2);

      // 2) Turn 2 follow-up verifies real multi-turn conversationHistory continuity.
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: '我上一条消息让你写出的关键词是什么？只回复那个词。',
        isFromPopup: true,
      });
      const snap2 = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.include(snap2!.answerMarkdown, 'ALPHA42', 'Turn 2 must recall Turn 1 from history');

      // 3) Agent mode real multi-step tool call (read-only `tree` in isolated empty library).
      const agentSession = await resetGlobalSession('agent');
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: '请先调用 tree 工具查看当前文献库根目录结构（不要调用任何写入工具），然后用一句话报告你看到的根目录名称或条目数。',
        isFromPopup: true,
      });
      const agentSnap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.isDefined(agentSnap);
      assert.isNotEmpty(agentSnap!.answerMarkdown);
      assert.isTrue(
        agentSnap!.message.parts.some((p: any) => p.type === 'tool-tree' || (p.type === 'dynamic-tool' && p.toolName === 'tree')),
        'Agent must execute the real tree tool'
      );
      await waitForDom(() => assistantRoot()?.querySelector('.chat-tool-activity'));
      const activity = assistantRoot()!.querySelector('.chat-tool-activity')!;
      assert.isFalse(activity.hasAttribute('data-open'), 'Tool activity must auto-fold after final answer');
      assert.include(
        agentSession.conversationHistory.map((m) => m.role),
        'tool',
        'Agent history must retain tool role message'
      );
      assert.isAbove(agentSession.lastUsage?.context?.totalTokens ?? 0, 0);
      assert.isAtLeast(agentSession.lastUsage?.totalTokens ?? 0, agentSession.lastUsage?.context?.totalTokens ?? 0);

      // 4) Dedicated structured translation via DeepSeek.
      await resetGlobalSession('normal');
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: buildStructuredTranslationPrompt('zh-CN', 'capacitance') + '\n\n<selection>\ncapacitance\n</selection>',
        isFromPopup: true,
        translationRequest: {
          selectedText: 'capacitance',
          targetLanguage: 'zh-CN',
          modelKey: 'deepseek::deepseek-chat',
        },
      });
      const trSnap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.match(trSnap?.answerMarkdown || '', /电容/, 'Structured word translation must return Chinese');
      await waitForDom(() => assistantRoot()?.querySelector('.translate-result'));
      const trDom = assistantRoot()!;
      assert.lengthOf(trDom.querySelectorAll('.translate-result'), 1, 'Must render exactly one Translation card');
      assert.notInclude(trDom.textContent || '', '"translatedText"', 'Raw JSON must never leak into Translation card');

      // 5) Mid-stream Stop cancellation restores idle state and does not commit cancelled turn.
      const stopSession = await resetGlobalSession('normal');
      const historyBefore = stopSession.conversationHistory.length;
      const req = addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: '请从 1 写到 200，每个数字占一行并附带一句解释。',
        isFromPopup: true,
      });
      await waitForDom(
        () =>
          (addon.chatManager.streamStore.getLatestAssistantSnapshot(SID)?.answerMarkdown.length ?? 0) > 5 && !!stopSession.pending.abortController,
        30000
      );
      stopSession.pending.abortController?.abort();
      await req;
      const stoppedSnap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.isTrue(stoppedSnap?.aborted, 'Stopped turn must be marked aborted');
      assert.isUndefined(stopSession.pending.abortController);
      assert.isUndefined(stopSession.activeRequestPromise);
      assert.equal(stopSession.conversationHistory.length, historyBefore, 'Cancelled turn must not commit to history');
      const frozenText = stoppedSnap?.answerMarkdown;
      await Zotero.Promise.delay(400);
      assert.equal(
        addon.chatManager.streamStore.getLatestAssistantSnapshot(SID)?.answerMarkdown,
        frozenText,
        'Late deltas must not mutate stopped turn'
      );
    });
  });

  it('DeepSeek Reasoner API: streams live thinking card and excludes reasoning from final answerMarkdown', async function () {
    if (!isBackendEnabled('deepseek') && !isBackendEnabled('deepseek-reasoner')) {
      this.skip();
      return;
    }
    const apiKey = envVar('DEEPSEEK_API_KEY');
    if (!apiKey) {
      this.skip();
      return;
    }

    await runLive(async () => {
      await ensureDeepSeekModel('deepseek-reasoner', apiKey);
      const session = await resetGlobalSession('normal');
      session.thinkingEffort = 'high';

      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: '计算 37 × 43 + 19 的值，只输出最终阿拉伯数字。',
        isFromPopup: true,
      });
      const snap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.isDefined(snap);
      assert.include(snap!.answerMarkdown, '1610');
      const reasoningParts = snap!.message.parts.filter((p) => p.type === 'reasoning');
      assert.isAbove(reasoningParts.length, 0, 'deepseek-reasoner must produce reasoning part');
      await waitForDom(() => assistantRoot()?.querySelector('.chat-reasoning'));
      const reasoningEl = assistantRoot()!.querySelector('.chat-reasoning .tool-call-details')!;
      assert.isTrue(reasoningEl.classList.contains('max-h-0'), 'Reasoning card must collapse once complete');
    });
  });

  it('Codex subscription: Agent dynamic tool call, thread reuse, and structured translation', async function () {
    if (!isBackendEnabled('codex')) {
      this.skip();
      return;
    }
    await runLive(async () => {
      codexRuntime.sharedLogin = true;
      await codexRuntime.connect();
      assert.isDefined(codexRuntime.accountKey, 'Codex shared login must be connected');
      const model = codexRuntime.models.find((m) => /5\.6.*luna/i.test(m.model)) ?? codexRuntime.models[0];
      assert.isDefined(model);
      await publishCodexModels();
      const v2 = addon.data.userProviderConfigV2!;
      v2.active = { providerId: CODEX_PROVIDER_ID, modelId: model.model };
      await saveV2Config(v2);

      // 1) Agent turn with read-only dynamic tool `zotero_tree`.
      const session = await resetGlobalSession('agent');
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: 'Call zotero_tree once (read-only, no writes), then reply in one short sentence containing CODEX_TREE_OK.',
        isFromPopup: true,
      });
      const snap1 = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.include(snap1?.answerMarkdown || '', 'CODEX_TREE_OK');
      assert.isDefined(session.codex?.threadId);
      const threadId1 = session.codex!.threadId;

      // 2) Turn 2 reuses the same Codex thread without losing context.
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: 'Reply only: CODEX_T2_OK. Do not call any tools.',
        isFromPopup: true,
      });
      const snap2 = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.include(snap2?.answerMarkdown || '', 'CODEX_T2_OK');
      assert.equal(session.codex?.threadId, threadId1, 'Codex follow-up turn must reuse threadId');

      // 3) Dedicated structured translation via Codex ephemeral thread.
      await resetGlobalSession('normal');
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: buildStructuredTranslationPrompt('zh-CN', 'depletion') + '\n\n<selection>\ndepletion\n</selection>',
        isFromPopup: true,
        translationRequest: {
          selectedText: 'depletion',
          targetLanguage: 'zh-CN',
          modelKey: `${CODEX_PROVIDER_ID}::${model.model}`,
        },
      });
      const trSnap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.match(trSnap?.answerMarkdown || '', /[\u4e00-\u9fff]/, 'Codex translation must return Chinese');
      await waitForDom(() => assistantRoot()?.querySelector('.translate-result'));
      assert.lengthOf(assistantRoot()!.querySelectorAll('.translate-result'), 1);
    });
  });

  it('Claude Code subscription: streaming reply, Agent MCP tool call, and structured translation', async function () {
    if (!isBackendEnabled('claude')) {
      this.skip();
      return;
    }
    const prevAllowCustom = getPref('claudeCode.allowCustomSettings' as any);
    let check: Awaited<ReturnType<typeof checkClaudeCode>>;
    try {
      check = await checkClaudeCode();
    } catch {
      try {
        setPref('claudeCode.allowCustomSettings' as any, true);
        check = await checkClaudeCode(undefined, undefined, true);
      } catch (err: any) {
        if (prevAllowCustom === undefined) clearPref('claudeCode.allowCustomSettings');
        else setPref('claudeCode.allowCustomSettings' as any, prevAllowCustom);
        Zotero.debug('[zaibar-live] Claude Code unavailable: ' + String(err?.message || err));
        this.skip();
        return;
      }
    }
    try {
      await runLive(async () => {
        const models = await listClaudeCodeModels(check.path).catch(() => undefined);
        await publishClaudeCodeModels(models);
        const modelId = models?.find((m) => /haiku/i.test(m.id))?.id ?? models?.[0]?.id ?? 'haiku';
        const v2 = addon.data.userProviderConfigV2!;
        v2.active = { providerId: CLAUDE_CODE_PROVIDER_ID, modelId };
        await saveV2Config(v2);

        // 1) Normal streaming reply.
        await resetGlobalSession('normal');
        await addon.chatManager.sendChatRequest({
          sessionId: SID,
          sessionKind: 'global-agent',
          userPrompt: 'Reply only: CLAUDE_OK',
          isFromPopup: true,
        });
        const snap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
        assert.include(snap?.answerMarkdown || '', 'CLAUDE_OK');
        await waitForDom(() => assistantRoot()?.textContent?.includes('CLAUDE_OK'));

        // 2) Agent MCP read-only tool call (`tree`).
        await resetGlobalSession('agent');
        await addon.chatManager.sendChatRequest({
          sessionId: SID,
          sessionKind: 'global-agent',
          userPrompt: 'Call the Zotero tree tool once (read-only), then reply in one sentence containing CLAUDE_TOOL_OK.',
          isFromPopup: true,
        });
        const agentSnap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
        assert.include(agentSnap?.answerMarkdown || '', 'CLAUDE_TOOL_OK');
        assert.isTrue(
          agentSnap!.message.parts.some((p: any) => p.type === 'tool-tree' || (p.type === 'dynamic-tool' && p.toolName === 'tree')),
          'Claude Code Agent must invoke MCP tree tool'
        );

        // 3) Structured translation via Claude Code.
        await resetGlobalSession('normal');
        await addon.chatManager.sendChatRequest({
          sessionId: SID,
          sessionKind: 'global-agent',
          userPrompt: buildStructuredTranslationPrompt('zh-CN', 'gradient') + '\n\n<selection>\ngradient\n</selection>',
          isFromPopup: true,
          translationRequest: {
            selectedText: 'gradient',
            targetLanguage: 'zh-CN',
            modelKey: `${CLAUDE_CODE_PROVIDER_ID}::${modelId}`,
          },
        });
        const trSnap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
        assert.match(trSnap?.answerMarkdown || '', /梯度|坡度|[\u4e00-\u9fff]/);
        await waitForDom(() => assistantRoot()?.querySelector('.translate-result'));
      });
    } finally {
      if (prevAllowCustom === undefined) clearPref('claudeCode.allowCustomSettings');
      else setPref('claudeCode.allowCustomSettings' as any, prevAllowCustom);
    }
  });

  it('Antigravity (ACP) subscription: streaming reply, Agent MCP tool call, and structured translation', async function () {
    if (!isBackendEnabled('agy')) {
      this.skip();
      return;
    }
    let check: Awaited<ReturnType<typeof checkAgy>>;
    try {
      check = await checkAgy();
    } catch (err: any) {
      Zotero.debug('[zaibar-live] Antigravity unavailable: ' + String(err?.message || err));
      this.skip();
      return;
    }
    await runLive(async () => {
      await publishAgyModels(check.models, check.contextWindow);
      const model = check.models.find((m) => /flash|lite|neon/i.test(m.id)) ?? check.models[0];
      const v2 = addon.data.userProviderConfigV2!;
      v2.active = { providerId: AGY_PROVIDER_ID, modelId: model.id };
      await saveV2Config(v2);

      // 1) Normal streaming reply.
      await resetGlobalSession('normal');
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: 'Reply only: AGY_OK',
        isFromPopup: true,
      });
      const snap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.include(
        snap?.answerMarkdown || '',
        'AGY_OK',
        `model=${model.id} error=${snap?.message?.metadata?.error || ''} aborted=${snap?.aborted} parts=${JSON.stringify(snap?.message?.parts ?? [])}`
      );
      await waitForDom(() => assistantRoot()?.textContent?.includes('AGY_OK'));

      // 2) Structured translation via Antigravity.
      await resetGlobalSession('normal');
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt: buildStructuredTranslationPrompt('zh-CN', 'entropy') + '\n\n<selection>\nentropy\n</selection>',
        isFromPopup: true,
        translationRequest: {
          selectedText: 'entropy',
          targetLanguage: 'zh-CN',
          modelKey: `${AGY_PROVIDER_ID}::${model.id}`,
        },
      });
      const trSnap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      assert.match(trSnap?.answerMarkdown || '', /熵|[\u4e00-\u9fff]/, `model=${model.id} error=${trSnap?.message?.metadata?.error || ''}`);
      await waitForDom(() => assistantRoot()?.querySelector('.translate-result'));

      // 3) Agent MCP read-only tool call (`tree`).
      await resetGlobalSession('agent');
      await addon.chatManager.sendChatRequest({
        sessionId: SID,
        sessionKind: 'global-agent',
        userPrompt:
          'Call the Zotero `tree` MCP tool (read-only) to list the library root, and after you receive its tool result, respond in one sentence that includes AGY_TOOL_OK.',
        isFromPopup: true,
      });
      const agentSnap = addon.chatManager.streamStore.getLatestAssistantSnapshot(SID);
      const partSummary = JSON.stringify(
        (agentSnap?.message.parts ?? []).map((p: any) => ({
          type: p.type,
          toolName: p.toolName,
          state: p.state,
          text: typeof p.text === 'string' ? p.text.slice(0, 140) : undefined,
        }))
      );
      assert.include(
        agentSnap?.answerMarkdown || '',
        'AGY_TOOL_OK',
        `model=${model.id} error=${agentSnap?.message?.metadata?.error || ''} parts=${partSummary}`
      );
      assert.isTrue(
        agentSnap!.message.parts.some((p: any) => p.type === 'tool-tree' || (p.type === 'dynamic-tool' && p.toolName === 'tree')),
        `Antigravity Agent must invoke MCP tree tool, model=${model.id} parts=${partSummary}`
      );
    });
  });
});
