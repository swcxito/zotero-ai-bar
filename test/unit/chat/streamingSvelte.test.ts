import { assert } from 'chai';
import {
  AskUserRegistry,
  CumulativeTextAdapter,
  DisplayPayloadStore,
  compactToolOutputForUI,
  createUnifiedStreamRunner,
  toTranslationData,
} from '../../../src/modules/uiMessageStream';
import { ChatStreamStore } from '../../../src/modules/chatStreamStore';
import { deriveMessagePresentation, resolveToolIcon } from '../../../src/utils/chatMessagePresentation';
import { TOOL_TEXT_INITIAL_CHARS, formatFigureIndexForUI, sliceToolText } from '../../../src/utils/toolCardDisplay';
import { Icons } from '../../../src/utils/icons';
import type { ChatMessageSnapshot } from '../../../src/types/chatUIMessage';
import { buildHugeToolOutputFixture, buildMultiToolInterleavedFixture, buildSmallDeltasFixture } from '../../fixtures/streamReplayFixtures';

const t = (key: string) => key;

describe('Stage 2 unified streaming pipeline and Svelte snapshot architecture', function () {
  it('orders thinking -> commentary -> 2 out-of-order concurrent tools -> final text with stable keys and zero text loss', async function () {
    const fixture = buildMultiToolInterleavedFixture();
    const snapshots: ChatMessageSnapshot[] = [];
    const runner = createUnifiedStreamRunner({
      sessionId: 's-interleaved',
      requestId: 1,
      messageId: 'm-1',
      backend: 'api',
      coalesceMs: 16,
      t,
      onSnapshot: (snap) => snapshots.push(snap),
    });

    for (const ev of fixture.events) {
      if (ev.kind === 'reasoning-start') runner.chunks.pushReasoningStart(ev.id!);
      else if (ev.kind === 'reasoning-delta') runner.chunks.pushReasoningDelta(ev.id!, ev.text!);
      else if (ev.kind === 'reasoning-end') runner.chunks.pushReasoningEnd(ev.id!);
      else if (ev.kind === 'text-delta') runner.chunks.pushTextDelta(ev.id!, ev.text!, ev.phase);
      else if (ev.kind === 'tool-call') {
        runner.chunks.push({ type: 'tool-input-available', toolCallId: ev.toolCallId!, toolName: ev.toolName!, input: ev.input, dynamic: true });
      } else if (ev.kind === 'tool-result') {
        runner.chunks.push({ type: 'tool-output-available', toolCallId: ev.toolCallId!, output: ev.output, dynamic: true });
      } else if (ev.kind === 'source-url') {
        runner.chunks.push({ type: 'source-url', sourceId: ev.id!, url: ev.url!, title: ev.title });
      }
    }
    runner.chunks.finish();
    const finalSnap = await runner.done;
    const pres = deriveMessagePresentation(finalSnap, t);

    assert.deepEqual(finalSnap.presentation, pres);
    assert.isTrue(finalSnap.complete);
    assert.isFalse(finalSnap.aborted);
    assert.isTrue(pres.hasActivity);
    assert.isTrue(pres.hasFinalAnswer);
    assert.equal(finalSnap.answerMarkdown, fixture.expectedAnswer);
    assert.equal(finalSnap.historyMarkdown, fixture.expectedAnswer);
    assert.notInclude(finalSnap.answerMarkdown, '我将同时检索方法与读取第 2 页');
    assert.notInclude(finalSnap.answerMarkdown, '<!-- zaibar:final -->');

    // Activity order must follow invocation order (reasoning -> commentary -> call-a -> call-b),
    // while each tool carries its own correlated output even though call-b returned before call-a.
    assert.deepEqual(
      pres.activityItems.map((i) => (i.kind === 'tool' ? `${i.kind}:${i.toolCallId}` : i.kind)),
      ['reasoning', 'text', 'tool:call-a', 'tool:call-b']
    );
    const toolA = pres.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'call-a') as any;
    const toolB = pres.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'call-b') as any;
    assert.include(String(toolA.details), 'experimental controls');
    assert.equal(toolB.details.kind, 'grep');
    assert.include(toolB.details.results, 'Self-attention scales cleanly.');

    // Part keys remain stable across snapshots (never content-based or random).
    const firstCallASnap = snapshots.find((s) =>
      deriveMessagePresentation(s, t).activityItems.some((i) => i.kind === 'tool' && i.toolCallId === 'call-a')
    )!;
    const keyBefore = deriveMessagePresentation(firstCallASnap, t).activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'call-a')!.key;
    assert.equal(keyBefore, toolA.key);

    // Sources preserved without duplicating or leaking into answerMarkdown.
    assert.lengthOf(pres.sources, 1);
    assert.equal(pres.sources[0].url, 'https://example.org/study');
  });

  it('handles Codex commentary, final_answer, single-submit ask_user, secret masking, and cross-window recovery', async function () {
    const askRegistry = new AskUserRegistry();
    const store = new ChatStreamStore();
    store.startAssistantTurn({ sessionId: 'codex-1', requestId: 7, backend: 'codex' });
    const runner = createUnifiedStreamRunner({
      sessionId: 'codex-1',
      requestId: 7,
      messageId: store.getLatestAssistantSnapshot('codex-1')!.message.id,
      backend: 'codex',
      t,
      onSnapshot: (snap) => store.updateAssistantSnapshot('codex-1', 7, snap),
    });

    // Commentary arrives first, then ask_user pauses the turn.
    runner.chunks.pushTextDelta('c-1', '先向用户确认目标范围与凭据。', 'commentary');
    runner.chunks.endText('c-1');

    const questions = [
      {
        question: 'Scope',
        options: [
          { label: 'Current', description: 'One paper' },
          { label: 'All', description: 'Whole library' },
        ],
        isOther: false,
        isSecret: false,
      },
      { question: 'Token', options: null, isOther: false, isSecret: true },
    ];
    const req = askRegistry.register({
      sessionId: 'codex-1',
      turnRequestId: 7,
      questions,
      onSettled: (status, maskedAnswers, summary) => {
        runner.chunks.pushAskUser(req.requestId, {
          requestId: req.requestId,
          questions,
          status,
          answers: maskedAnswers,
          summary,
        });
      },
    });
    runner.chunks.pushAskUser(req.requestId, {
      requestId: req.requestId,
      questions,
      status: 'pending',
    });

    // Window 1 subscribes, sees pending ask, then unmounts (must NOT cancel pending ask!).
    const win1States: any[] = [];
    const unsub1 = store.subscribe('codex-1', (s) => win1States.push(s));
    await new Promise((r) => setTimeout(r, 10));
    unsub1();
    assert.isTrue(askRegistry.has(req.requestId), 'unmounting one window must never cancel host ask_user');

    // Window 2 opens later and recovers the exact pending ask_user card from store snapshot.
    const win2States: any[] = [];
    const unsub2 = store.subscribe('codex-1', (s) => win2States.push(s));
    const recoveredPres = deriveMessagePresentation(win2States.at(-1).entries[0].snapshot, t);
    const pendingAsk = recoveredPres.activityItems.find((i) => i.kind === 'ask') as any;
    assert.exists(pendingAsk);
    assert.equal(pendingAsk.requestId, req.requestId);

    // Submitting twice resolves once, masks secret automatically in UI part, and returns real secret to host caller.
    const firstSubmit = askRegistry.submit(req.requestId, [
      { question: 'Scope', selectedOptions: ['All'] },
      { question: 'Token', selectedOptions: [], customInput: 'super-secret-value' },
    ]);
    const duplicateSubmit = askRegistry.submit(req.requestId, [{ question: 'Scope', selectedOptions: ['Current'] }]);
    assert.isTrue(firstSubmit);
    assert.isFalse(duplicateSubmit, 'approval/ask must only accept one submission');
    const hostAnswers = await req.promise;
    assert.equal(hostAnswers[1].customInput, 'super-secret-value');

    runner.chunks.pushTextDelta('f-1', '已完成范围确认并整理结论。', 'final_answer');
    runner.chunks.endText('f-1');
    runner.chunks.finish();
    const finalSnap = await runner.done;
    unsub2();

    assert.equal(finalSnap.answerMarkdown, '已完成范围确认并整理结论。');
    assert.equal(finalSnap.historyMarkdown, '已完成范围确认并整理结论。');
    assert.notInclude(finalSnap.answerMarkdown, '先向用户确认');
    assert.notInclude(JSON.stringify(finalSnap.message.parts), 'super-secret-value');
    assert.include(JSON.stringify(finalSnap.message.parts), '••••');
    assert.equal(store.subscriberCount('codex-1'), 0);
  });

  it('handles Claude Code / ACP CumulativeTextAdapter growth, duplicates, empty rollback, mid-string correction, and tool split', async function () {
    const runner = createUnifiedStreamRunner({
      sessionId: 'cum-1',
      requestId: 2,
      messageId: 'm-cum',
      backend: 'claude-code',
      t,
    });
    const adapter = new CumulativeTextAdapter(runner.chunks, 'cc');

    // Incremental prefix growth + duplicate snapshot -> single segment, no duplication.
    adapter.pushSnapshot('Reading ');
    adapter.pushSnapshot('Reading '); // duplicate no-op
    adapter.pushSnapshot('Reading paper.');
    // Mid-string correction -> supersedes first block cleanly, emits corrected block.
    adapter.pushSnapshot('Re-reading paper!');
    // Tool boundary splits segment so post-tool text goes into a fresh segment below the tool card.
    adapter.splitSegment();
    runner.chunks.push({ type: 'tool-input-available', toolCallId: 't1', toolName: 'read', input: { pageNumber: 1 }, dynamic: true });
    runner.chunks.push({ type: 'tool-output-available', toolCallId: 't1', output: { text: 'page 1' }, dynamic: true });
    // Post-tool text with rollback to empty then final text.
    adapter.pushSnapshot('Draft');
    adapter.pushSnapshot(''); // empty rollback supersedes Draft
    adapter.pushSnapshot('Final answer.');
    adapter.pushSnapshot('Final answer.');
    runner.chunks.finish();

    const finalSnap = await runner.done;
    const pres = deriveMessagePresentation(finalSnap, t);
    const activityTexts = pres.activityItems.filter((i) => i.kind === 'text').map((i: any) => i.text);
    const visibleTexts = pres.visibleItems.filter((i) => i.kind === 'text').map((i: any) => i.text);

    assert.deepEqual(activityTexts, ['Re-reading paper!'], 'superseded pre-tool draft must not remain visible');
    assert.deepEqual(visibleTexts, ['Final answer.'], 'superseded post-tool draft must not duplicate');
    assert.equal(finalSnap.answerMarkdown, 'Final answer.');
  });

  it('updates one translation card by stable ID and keeps transient data-progress out of parts and history', async function () {
    const snapshots: ChatMessageSnapshot[] = [];
    const runner = createUnifiedStreamRunner({
      sessionId: 'tr-1',
      requestId: 3,
      messageId: 'm-tr',
      backend: 'api',
      t,
      onSnapshot: (s) => snapshots.push(s),
    });

    runner.chunks.pushTransientProgress({ status: '正在解析术语…', running: true });
    runner.chunks.pushTranslation('tr:3', {
      data: toTranslationData({ textType: 'word', originalText: 'kernel', translatedText: '核' }),
      isToolTranslation: false,
      final: false,
    });
    runner.chunks.pushTranslation('tr:3', {
      data: toTranslationData({ textType: 'word', originalText: 'kernel', translatedText: '内核', pos: 'n.', examples: ['Linux kernel'] }),
      isToolTranslation: false,
      final: true,
      markdown: '内核',
    });
    assert.isTrue(
      snapshots.some((s) => s.transientStatus === '正在解析术语…'),
      'transient status should surface while streaming'
    );

    runner.chunks.finish();
    const finalSnap = await runner.done;
    const pres = deriveMessagePresentation(finalSnap, t);

    assert.isUndefined(finalSnap.transientStatus, 'transient status must clear on completion');
    assert.isFalse(
      finalSnap.message.parts.some((p: any) => p.type === 'data-progress'),
      'transient progress must never enter UIMessage.parts'
    );
    const trCards = pres.visibleItems.filter((i) => i.kind === 'translation');
    assert.lengthOf(trCards, 1, 'same-ID translation updates must produce exactly one Translation card');
    assert.equal((trCards[0] as any).data.translatedText, '内核');
    assert.equal(finalSnap.answerMarkdown, '内核');
    assert.equal(finalSnap.historyMarkdown, '内核');
  });

  it('handles abort, error, reset-step, running tool error transition, and stale request isolation', async function () {
    const store = new ChatStreamStore();
    const { messageId } = store.startAssistantTurn({ sessionId: 'err-sess', requestId: 10, backend: 'api' });
    const runner = createUnifiedStreamRunner({
      sessionId: 'err-sess',
      requestId: 10,
      messageId,
      backend: 'api',
      t,
      onSnapshot: (s) => store.updateAssistantSnapshot('err-sess', 10, s),
    });

    runner.chunks.pushReasoningStart('r-open');
    runner.chunks.pushReasoningDelta('r-open', 'Still thinking');
    runner.chunks.push({ type: 'tool-input-available', toolCallId: 'running-tool', toolName: 'read', input: {}, dynamic: true });
    runner.chunks.pushTextDelta('t-open', 'Partial text');
    // Abort while reasoning, tool, and text are all open/running.
    runner.chunks.abort();
    // Late chunks pushed after abort must be ignored.
    runner.chunks.pushTextDelta('t-open', ' LATE_IGNORED');
    const abortedSnap = await runner.done;
    const abortedPres = deriveMessagePresentation(abortedSnap, t);

    assert.isTrue(abortedSnap.aborted);
    assert.isTrue(abortedSnap.complete);
    assert.notInclude(abortedSnap.answerMarkdown, 'LATE_IGNORED');
    const reasoningItem = abortedPres.activityItems.find((i) => i.kind === 'reasoning') as any;
    assert.isFalse(reasoningItem.streaming, 'open reasoning must close on abort');
    assert.isTrue(reasoningItem.aborted);
    const toolItem = abortedPres.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'running-tool') as any;
    assert.isFalse(toolItem.running, 'running tool must stop on abort');
    assert.isTrue(toolItem.isError, 'aborted running tool must never appear as succeeded');

    // Start replacement request 11; stale snapshots from request 10 must be rejected by ChatStreamStore.
    store.startAssistantTurn({ sessionId: 'err-sess', requestId: 11, backend: 'api' });
    const acceptedStale = store.updateAssistantSnapshot('err-sess', 10, {
      ...abortedSnap,
      revision: 999,
      message: { ...abortedSnap.message, id: 'wrong-id' },
    });
    assert.isFalse(acceptedStale);
    assert.isTrue(
      store.getState('err-sess').entries[0].kind === 'assistant' && store.getState('err-sess').entries[0].snapshot.retryDisabled === true
    );

    // reset-step truncates current step cleanly without corrupting prior steps.
    const stepRunner = createUnifiedStreamRunner({
      sessionId: 'step-sess',
      requestId: 1,
      messageId: 'm-step',
      backend: 'api',
      t,
    });
    stepRunner.chunks.push({ type: 'start-step' });
    stepRunner.chunks.pushTextDelta('s1', 'Step 1 kept.');
    stepRunner.chunks.endText('s1');
    stepRunner.chunks.push({ type: 'finish-step' });
    stepRunner.chunks.push({ type: 'start-step' });
    stepRunner.chunks.pushTextDelta('s2-bad', 'Discarded draft');
    stepRunner.chunks.push({ type: 'reset-step' } as any);
    stepRunner.chunks.pushTextDelta('s2-good', 'Step 2 clean.');
    stepRunner.chunks.endText('s2-good');
    stepRunner.chunks.finish();
    const stepSnap = await stepRunner.done;
    assert.include(stepSnap.answerMarkdown, 'Step 1 kept.');
    assert.include(stepSnap.answerMarkdown, 'Step 2 clean.');
    assert.notInclude(stepSnap.answerMarkdown, 'Discarded draft');
  });

  it('compacts 65,536-CJK tool outputs into DisplayPayloadStore without mutating model output and deduplicates safe sources', async function () {
    const payloadStore = new DisplayPayloadStore(4, 256 * 1024);
    const fixture = buildHugeToolOutputFixture(65536, 50);
    const originalOutput = { itemId: 42, pageNumber: 1, text: fixture.hugeText };
    const compacted = compactToolOutputForUI({
      toolName: 'read',
      input: { itemId: 42, pageNumber: 1 },
      output: originalOutput,
      payloadStore,
      payloadKey: 'huge-1',
    });

    // Original model output is completely unmutated.
    assert.equal(originalOutput.text.length, 65536);
    // Compacted display payload stored inside UIMessage.parts stays tiny (< 1 KiB).
    assert.isBelow(JSON.stringify(compacted).length, 1024);
    assert.equal((compacted.details as any).kind, 'deferred-text');
    assert.equal(payloadStore.get((compacted.details as any).payloadRef), fixture.hugeText);

    // Bounded LRU evicts oldest entries cleanly when exceeding capacity.
    for (let i = 0; i < 6; i++) payloadStore.put(`k-${i}`, 'x'.repeat(100));
    assert.isAtMost(payloadStore.size, 4);

    // Source deduplication + protocol filtering.
    const srcRunner = createUnifiedStreamRunner({
      sessionId: 'src-sess',
      requestId: 1,
      messageId: 'm-src',
      backend: 'api',
      t,
    });
    srcRunner.chunks.push({ type: 'source-url', sourceId: 'u1', url: 'https://example.org/a', title: 'Paper A' });
    srcRunner.chunks.push({ type: 'source-url', sourceId: 'u2', url: 'https://example.org/a', title: 'Paper A dup' });
    srcRunner.chunks.push({ type: 'source-url', sourceId: 'u-bad', url: 'javascript:alert(1)', title: 'Bad JS' });
    srcRunner.chunks.push({ type: 'source-url', sourceId: 'u-file', url: 'file:///etc/passwd', title: 'Bad File' });
    srcRunner.chunks.push({ type: 'source-document', sourceId: 'd1', mediaType: 'application/pdf', title: 'Local PDF', filename: 'paper.pdf' });
    srcRunner.chunks.push({ type: 'source-document', sourceId: 'd1', mediaType: 'application/pdf', title: 'Local PDF', filename: 'paper.pdf' });
    srcRunner.chunks.pushTextDelta('ans', 'Answer body.');
    srcRunner.chunks.finish();
    const srcSnap = await srcRunner.done;
    const srcPres = deriveMessagePresentation(srcSnap, t);
    assert.deepEqual(
      srcPres.sources.map((s) => `${s.kind}:${s.url ?? s.filename}`),
      ['url:https://example.org/a', 'document:paper.pdf']
    );
    assert.equal(srcSnap.answerMarkdown, 'Answer body.');
  });

  it('coalesces 500 small deltas in order without losing a single character', async function () {
    const small = buildSmallDeltasFixture(500);
    let snapshotCount = 0;
    const runner = createUnifiedStreamRunner({
      sessionId: 'small-500',
      requestId: 1,
      messageId: 'm-500',
      backend: 'api',
      coalesceMs: 16,
      t,
      onSnapshot: () => snapshotCount++,
    });
    for (const ev of small.events) {
      runner.chunks.pushTextDelta(ev.id!, ev.text!);
    }
    runner.chunks.finish();
    const finalSnap = await runner.done;
    assert.equal(finalSnap.answerMarkdown, small.expectedText.trim());
    assert.isBelow(snapshotCount, 30, '500 synchronous small deltas must coalesce dramatically before readUIMessageStream');
  });

  it('supports multi-window subscription, background progress, rapid session switch, and zero leaked listeners', function () {
    const store = new ChatStreamStore();
    const receivedA: number[] = [];
    const receivedB: number[] = [];

    const unsubA1 = store.subscribe('sess-A', (s) => receivedA.push(s.entries.length));
    const unsubA2 = store.subscribe('sess-A', (s) => receivedA.push(s.entries.length));
    const unsubB1 = store.subscribe('sess-B', (s) => receivedB.push(s.entries.length));
    assert.equal(store.subscriberCount('sess-A'), 2);
    assert.equal(store.subscriberCount('sess-B'), 1);

    // Background session A receives turn while window A1 unsubscribes.
    unsubA1();
    assert.equal(store.subscriberCount('sess-A'), 1);
    store.appendUserEntry('sess-A', { text: 'Hello A' });
    store.startAssistantTurn({ sessionId: 'sess-A', requestId: 1, backend: 'api' });

    // Session B stays completely isolated (no cross-talk).
    assert.deepEqual(receivedB, [0]);
    assert.equal(store.getState('sess-A').entries.length, 2);

    // New window subscribing late immediately catches up to full live state.
    let lateCatchup = 0;
    const unsubLate = store.subscribe('sess-A', (s) => {
      lateCatchup = s.entries.length;
    });
    assert.equal(lateCatchup, 2);

    unsubA2();
    unsubB1();
    unsubLate();
    assert.equal(store.subscriberCount('sess-A'), 0);
    assert.equal(store.subscriberCount('sess-B'), 0);
  });

  it('discards tool state on step reset so that abort never finishes a removed tool', async function () {
    const runner = createUnifiedStreamRunner({ sessionId: 'reset', messageId: 'm', requestId: 1, backend: 'api', t });
    const c = runner.chunks;
    c.push({ type: 'start-step' });
    c.push({ type: 'tool-input-available', toolCallId: 'c', toolName: 'read', input: {}, dynamic: true });
    c.push({ type: 'reset-step' });
    c.pushTextDelta('new', 'Hi');
    c.abort();
    const snap = await runner.done;
    assert.isUndefined(snap.error);
    assert.isTrue(snap.aborted);
    assert.deepEqual(
      snap.message.parts.map((part) => part.type),
      ['step-start', 'text']
    );
  });

  it('rebuilds translation and text keys on reuse of a reset data ID', async function () {
    const runner = createUnifiedStreamRunner({ sessionId: 'reset-data', messageId: 'm', requestId: 1, backend: 'api', t });
    const c = runner.chunks;
    const data = { data: toTranslationData({ translatedText: 'A', textType: 'text' }), isToolTranslation: false };
    c.push({ type: 'start-step' });
    c.pushTranslation('tr', data);
    c.push({ type: 'reset-step' });
    c.pushTranslation('tr', data);
    c.pushTextDelta('new', 'Hi');
    c.finish();
    const snap = await runner.done;
    assert.deepEqual(
      snap.message.parts.map((p) => p.type),
      ['step-start', 'data-translation', 'text']
    );
    assert.equal(snap.presentation?.visibleItems[0].key, 'translation:tr');
    assert.equal(snap.answerMarkdown, 'A');
  });

  it('keeps different steps distinct when a tool call ID is reused', async function () {
    const runner = createUnifiedStreamRunner({ sessionId: 'repeat', messageId: 'm', requestId: 1, backend: 'api', t });
    const c = runner.chunks;
    for (let i = 0; i < 2; i++) {
      c.push({ type: 'start-step' });
      c.push({ type: 'tool-input-available', toolCallId: 'c', toolName: 'read', dynamic: true, input: {} });
      c.push({ type: 'tool-output-available', toolCallId: 'c', dynamic: true, output: { text: 'ok' } });
      c.push({ type: 'finish-step' });
    }
    c.finish();
    const snap = await runner.done;
    const items = snap.presentation!.activityItems.filter((p) => p.kind === 'tool');
    assert.lengthOf(items, 2);
    assert.notEqual(items[0].key, items[1].key);
  });

  it('resolves oversized input after tool-input-start without exposing internal refs as JSON', async function () {
    const payloadStore = new DisplayPayloadStore();
    const runner = createUnifiedStreamRunner({ sessionId: 'large', messageId: 'm', requestId: 1, backend: 'api', payloadStore, t });
    const c = runner.chunks;
    const input = { q: 'x'.repeat(3000) };
    c.push({ type: 'tool-input-start', toolCallId: 'c', toolName: 'read', dynamic: true });
    c.push({ type: 'tool-input-available', toolCallId: 'c', toolName: 'read', dynamic: true, input });
    c.finish();
    const snap = await runner.done;
    const item = snap.presentation!.activityItems[0];
    if (item.kind !== 'tool' || typeof item.details === 'string' || item.details.kind !== 'deferred-text') throw new Error('Missing deferred input');
    assert.deepEqual(JSON.parse(payloadStore.get(item.details.payloadRef)!), input);
  });

  it('rejects backwards revisions and late updates to an existing previous assistant entry', function () {
    const store = new ChatStreamStore();
    const { snapshot } = store.startAssistantTurn({ sessionId: 's', requestId: 1, backend: 'api' });
    store.updateAssistantSnapshot('s', 1, { ...snapshot, revision: 3, answerMarkdown: 'new' });
    assert.isFalse(store.updateAssistantSnapshot('s', 1, { ...snapshot, revision: 2, answerMarkdown: 'old' }));
    store.startAssistantTurn({ sessionId: 's', requestId: 2, backend: 'api' });
    assert.isFalse(store.updateAssistantSnapshot('s', 1, { ...snapshot, revision: 4, answerMarkdown: 'late' }));
    const first = store.getState('s').entries[0];
    assert.equal(first.kind === 'assistant' && first.snapshot.answerMarkdown, 'new');
  });

  it('keeps queued pre-reset commentary separate from the replacement even when transport IDs match', async function () {
    const snapshots: ChatMessageSnapshot[] = [];
    const r = createUnifiedStreamRunner({
      sessionId: 'queued',
      requestId: 1,
      messageId: 'q',
      backend: 'codex',
      t,
      onSnapshot: (s) => snapshots.push(s),
    });
    r.chunks.push({ type: 'start-step' });
    r.chunks.pushTextDelta('same', 'Draft', 'commentary');
    r.chunks.push({ type: 'reset-step' });
    r.chunks.pushTextDelta('same', 'Answer', 'final_answer');
    r.chunks.finish();
    const result = await r.done;
    assert.isFalse(snapshots.some((s) => s.answerMarkdown.includes('Draft')));
    assert.equal(result.answerMarkdown, 'Answer');
    assert.equal(result.historyMarkdown, 'Answer');
    assert.notProperty(result, 'partMeta');
  });

  it('uses a late Codex phase and retains reasoning duration without an index mapping', async function () {
    let time = 10;
    const r = createUnifiedStreamRunner({ sessionId: 'late', requestId: 3, messageId: 'q', backend: 'codex', t, now: () => time });
    r.chunks.pushReasoningStart('r');
    r.chunks.pushReasoningDelta('r', 'thinking');
    time = 1510;
    r.chunks.pushReasoningEnd('r');
    r.chunks.pushTextDelta('a', 'Work');
    r.chunks.endText('a', 'commentary');
    r.chunks.pushTextDelta('b', 'Answer', 'final_answer');
    r.chunks.finish();
    const result = await r.done;
    const first = result.presentation!.visibleItems[0];
    assert.equal(first.kind === 'reasoning' && first.durationMs, 1500);
    assert.equal(result.historyMarkdown, 'Answer');
    assert.notInclude(JSON.stringify(result.message.parts), 'metaIndex');
  });

  it('applies late Codex commentary even when reasoning already closed its text block', async function () {
    const r = createUnifiedStreamRunner({ sessionId: 'late-closed', requestId: 1, messageId: 'm', backend: 'codex', t });
    const c = r.chunks;
    c.pushTextDelta('a', 'Work');
    c.pushReasoningStart('r');
    c.pushReasoningEnd('r');
    c.endText('a', 'commentary');
    c.pushTextDelta('b', 'Final', 'final_answer');
    c.finish();
    const snap = await r.done;
    assert.equal(snap.answerMarkdown, 'Final');
    assert.equal(snap.historyMarkdown, 'Final');
    assert.notInclude(snap.historyMarkdown!, 'zaibarUI');
  });

  it('retains multiple corrections and does not carry a replaced ID through reset', async function () {
    const r = createUnifiedStreamRunner({ sessionId: 'correct', requestId: 4, messageId: 'q', backend: 'claude-code', t });
    const c = r.chunks;
    const a = new CumulativeTextAdapter(c, 'c');
    c.push({ type: 'start-step' });
    a.pushSnapshot('draft');
    a.pushSnapshot('patched');
    a.pushSnapshot('clean');
    a.splitSegment();
    c.push({ type: 'start-step' });
    c.pushTextDelta('repeat', 'discard');
    c.endText('repeat');
    c.markTextSuperseded('repeat');
    c.push({ type: 'reset-step' });
    c.pushTextDelta('repeat', 'fresh');
    c.finish();
    const snap = await r.done;
    assert.equal(snap.historyMarkdown, 'clean\n\nfresh');
    assert.equal(snap.presentation!.visibleItems.length, 2);
  });

  it('resolves different payloads for reused tool IDs across steps', async function () {
    const payloadStore = new DisplayPayloadStore();
    const r = createUnifiedStreamRunner({ sessionId: 'step-files', requestId: 5, messageId: 'm', backend: 'api', payloadStore, t });
    for (const char of ['a', 'b']) {
      r.chunks.push({ type: 'start-step' });
      r.chunks.push({ type: 'tool-input-available', toolCallId: 'same', toolName: 'read', input: {} });
      r.chunks.push({ type: 'tool-output-available', toolCallId: 'same', output: { text: char.repeat(3000) } });
      r.chunks.push({ type: 'finish-step' });
    }
    r.chunks.finish();
    const items = (await r.done).presentation!.activityItems;
    assert.deepEqual(
      items.map((item) => {
        if (item.kind !== 'tool' || typeof item.details === 'string' || item.details.kind !== 'deferred-text') throw new Error('no payload');
        return payloadStore.get(item.details.payloadRef)?.[0];
      }),
      ['a', 'b']
    );
  });

  it('maps all 17 card states to unique Icons entries, unifies get_items, and reflects live progress phases', async function () {
    const cases: Array<[string, string | undefined, 'index' | 'figures' | 'read' | undefined, string]> = [
      ['read', 'full', undefined, 'BookOpenText'],
      ['read', 'text', undefined, 'FileText'],
      ['read', 'read', undefined, 'LayoutList'],
      ['read', 'scan', undefined, 'ImageSearch'],
      ['read', 'read', 'index', 'DatabaseZap'],
      ['get_items', 'items', undefined, 'CatalogCard'],
      ['glob', 'glob', undefined, 'FolderOpen'],
      ['grep', undefined, undefined, 'TextSearch'],
      ['get_figure', 'figure', undefined, 'Figures'],
      ['capture_page', undefined, undefined, 'Crop'],
      ['tree', undefined, undefined, 'Tree'],
      ['search_papers', undefined, undefined, 'DatabaseSearch'],
      ['add_paper', undefined, undefined, 'FilePlus'],
      ['web_search', undefined, undefined, 'Earth'],
      ['unknown_mcp_tool', undefined, undefined, 'Wrench'],
      ['ask_user', undefined, undefined, 'CircleQuestion'],
      ['thinking', undefined, undefined, 'Brain'],
    ];

    const resolved = cases.map(([tool, labelKey, phase]) => resolveToolIcon(tool, labelKey, phase));
    assert.deepEqual(
      resolved,
      cases.map(([, , , expected]) => expected)
    );
    assert.equal(new Set(resolved).size, 17, 'all 17 card states must have unique icons');
    for (const key of resolved) {
      assert.isTrue(Object.hasOwn(Icons, key), `Icons.${key} must exist`);
    }
    assert.equal(resolveToolIcon('google_search'), 'Earth');
    assert.equal(resolveToolIcon('get_selected_items'), 'CatalogCard');

    const snapshots: ChatMessageSnapshot[] = [];
    const runner = createUnifiedStreamRunner({
      sessionId: 'icon-phases',
      requestId: 6,
      messageId: 'm-icons',
      backend: 'api',
      t,
      onSnapshot: (snap) => snapshots.push(snap),
    });

    runner.chunks.push({ type: 'tool-input-available', toolCallId: 'c-sel', toolName: 'get_items', input: { source: 'selected' }, dynamic: true });
    runner.chunks.push({ type: 'tool-input-available', toolCallId: 'c-read', toolName: 'read', input: { fullText: true }, dynamic: true });
    runner.chunks.pushTransientProgress({ status: 'tool-call-index · 2 / 5', toolCallId: 'c-read', phase: 'index' });
    await new Promise((r) => setTimeout(r, 25));

    const indexingSnap = snapshots.at(-1)!;
    const selItem = indexingSnap.presentation!.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'c-sel') as any;
    const readItemIndexing = indexingSnap.presentation!.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'c-read') as any;
    assert.equal(selItem.label, 'tool-call-items', 'get_items(selected) shares tool-call-items label');
    assert.equal(selItem.icon, 'CatalogCard');
    assert.equal(readItemIndexing.icon, 'DatabaseZap', 'running read tool switches to DatabaseZap during index phase');

    runner.chunks.pushTransientProgress({ status: '', toolCallId: 'c-read' });
    runner.chunks.push({ type: 'tool-output-available', toolCallId: 'c-sel', output: { items: [] }, dynamic: true });
    runner.chunks.push({ type: 'tool-output-available', toolCallId: 'c-read', output: { text: 'full text' }, dynamic: true });
    runner.chunks.finish();

    const finalSnap = await runner.done;
    const readItemDone = finalSnap.presentation!.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'c-read') as any;
    assert.equal(readItemDone.icon, 'BookOpenText', 'completed read(fullText) restores BookOpenText');
    assert.isUndefined(finalSnap.toolProgressPhase);
  });

  it('expands get_figure when images arrive and auto-collapses once the final answer completes', async function () {
    const payloadStore = new DisplayPayloadStore();
    const snapshots: ChatMessageSnapshot[] = [];
    const runner = createUnifiedStreamRunner({
      sessionId: 'fig-fold',
      requestId: 7,
      messageId: 'm-fig',
      backend: 'api',
      payloadStore,
      t,
      onSnapshot: (snap) => snapshots.push(snap),
    });

    runner.chunks.push({ type: 'tool-input-available', toolCallId: 'fig-1', toolName: 'get_figure', input: { figureNumber: '1' }, dynamic: true });
    await new Promise((r) => setTimeout(r, 25));
    const runningFig = snapshots.at(-1)!.presentation!.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'fig-1') as any;
    assert.isFalse(runningFig.defaultExpanded, 'get_figure stays collapsed while running without images');

    runner.chunks.push({
      type: 'tool-output-available',
      toolCallId: 'fig-1',
      output: compactToolOutputForUI({
        toolName: 'get_figure',
        input: { figureNumber: '1' },
        output: {
          figureNumber: '1',
          pageNumbers: [3],
          attachmentId: 42,
          title: 'Attention Is All You Need',
          caption: 'Figure 1: The Transformer - model architecture.',
          images: [{ pageNumber: 3, dataUrl: 'data:image/png;base64,AAAA' }],
        },
        payloadStore,
        payloadKey: 'fig-1',
      }),
      dynamic: true,
    });
    await new Promise((r) => setTimeout(r, 25));
    const loadedFig = snapshots.at(-1)!.presentation!.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'fig-1') as any;
    assert.isTrue(loadedFig.defaultExpanded, 'get_figure expands once figures arrive before final answer');
    assert.equal(loadedFig.details.kind, 'figures');
    assert.equal(loadedFig.details.title, 'Attention Is All You Need');
    assert.equal(loadedFig.details.caption, 'Figure 1: The Transformer - model architecture.');

    runner.chunks.pushTextDelta('ans-1', '如图 1 所示。', 'final_answer');
    runner.chunks.endText('ans-1');
    runner.chunks.finish();
    const finalSnap = await runner.done;
    const doneFig = finalSnap.presentation!.activityItems.find((i) => i.kind === 'tool' && i.toolCallId === 'fig-1') as any;
    assert.isFalse(doneFig.defaultExpanded, 'get_figure auto-collapses once final answer completes');
  });

  it('slices huge tool text at newline boundaries, formats figure indexes compactly, and keeps figure dimensions', function () {
    const line = '0123456789'.repeat(10) + '\n'; // 101 chars per line
    const huge = line.repeat(300); // 30,300 chars
    const first = sliceToolText(huge, TOOL_TEXT_INITIAL_CHARS);
    assert.isTrue(first.truncated);
    assert.equal(first.total, huge.length);
    assert.isAtMost(first.shown, TOOL_TEXT_INITIAL_CHARS);
    assert.isTrue(huge[first.shown] === '\n', 'should snap cleanly to a newline boundary');

    const noBreaks = 'x'.repeat(20_000);
    const hardCut = sliceToolText(noBreaks, TOOL_TEXT_INITIAL_CHARS);
    assert.isTrue(hardCut.truncated);
    assert.equal(hardCut.shown, TOOL_TEXT_INITIAL_CHARS);

    const short = sliceToolText('short output', TOOL_TEXT_INITIAL_CHARS);
    assert.isFalse(short.truncated);
    assert.equal(short.visible, 'short output');

    const payloadStore = new DisplayPayloadStore();
    const figures = Array.from({ length: 120 }, (_, i) => ({
      figureNumber: `1.${i + 1}`,
      pageNumber: i + 10,
      caption: `Sample caption for figure 1.${i + 1}`,
    }));
    const readCompacted = compactToolOutputForUI({
      toolName: 'read',
      input: { figures: true },
      output: { figures, figureCount: figures.length },
      payloadStore,
      payloadKey: 'read-figs',
    });
    assert.equal((readCompacted.details as any).kind, 'deferred-text');
    const storedIndex = payloadStore.get((readCompacted.details as any).payloadRef)!;
    assert.equal(storedIndex, formatFigureIndexForUI(figures));
    assert.include(storedIndex, 'Fig. 1.1 (p. 10) — Sample caption for figure 1.1');
    assert.notInclude(storedIndex, '"figureNumber"');

    const figCompacted = compactToolOutputForUI({
      toolName: 'get_figure',
      input: { figureNumber: '2.11' },
      output: {
        figureNumber: '2.11',
        pageNumbers: [33],
        attachmentId: 7,
        caption: 'Figure 2.11 MOSFET symbol.',
        images: [{ pageNumber: 33, width: 1248, height: 954, dataUrl: 'data:image/png;base64,AAAA' }],
      },
      payloadStore,
      payloadKey: 'fig-dims',
    });
    assert.equal((figCompacted.details as any).kind, 'figures');
    assert.equal((figCompacted.details as any).pages[0].width, 1248);
    assert.equal((figCompacted.details as any).pages[0].height, 954);
  });
});
