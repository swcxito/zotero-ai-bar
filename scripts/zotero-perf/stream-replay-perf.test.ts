import { assert } from 'chai';
import { readUIMessageStream, type UIMessageChunk } from 'ai';
import { ChatBox, disposeChatMessage } from '../../src/ui/hosts/chat/messages';
import { Session } from '../../src/modules/chatManager';
import { beginTurnDisplay, createChatViewCommands } from '../../src/ui/hosts/chat/chatUI';
import { createUnifiedStreamRunner } from '../../src/modules/uiMessageStream';
import { chatStreamStore } from '../../src/modules/chatStreamStore';
import {
  buildHugeToolOutputFixture,
  buildLongMarkdownFixture,
  buildMultiToolInterleavedFixture,
  buildSmallDeltasFixture,
  type ReplayChunkEvent,
} from '../../test/fixtures/streamReplayFixtures';

/**
 * Repeatable offline streaming replay benchmark in isolated Gecko DOM.
 * Opt in with: pnpm test:zotero:perf. No network or paid API calls.
 *
 * Separately measures:
 *   1) Host event assembly only (`createOrderedUIChunkStream` -> `readUIMessageStream` -> `deriveMessagePresentation`)
 *   2) Full Gecko DOM rendering (`beginTurnDisplay` -> `Message.svelte` -> `MarkdownBlock` -> layout)
 *   3) 65,536-CJK-char `DisplayPayloadStore` compaction vs raw `readUIMessageStream` cloning
 */
describe('Streaming replay benchmark in isolated Gecko', function () {
  function median(values: number[]): number {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  }

  function pushReplayEvent(chunks: ReturnType<typeof createUnifiedStreamRunner>['chunks'], e: ReplayChunkEvent) {
    switch (e.kind) {
      case 'reasoning-start':
        chunks.pushReasoningStart(e.id || 'r-1');
        break;
      case 'reasoning-delta':
        chunks.pushReasoningDelta(e.id || 'r-1', e.text ?? '');
        break;
      case 'reasoning-end':
        chunks.pushReasoningEnd(e.id || 'r-1');
        break;
      case 'text-delta':
        chunks.pushTextDelta(e.id || 't-1', e.text ?? '', e.phase);
        break;
      case 'tool-call':
        chunks.push({
          type: 'tool-input-available',
          toolCallId: e.toolCallId!,
          toolName: e.toolName!,
          input: e.input ?? {},
          dynamic: true,
        });
        break;
      case 'tool-result':
        chunks.push({
          type: 'tool-output-available',
          toolCallId: e.toolCallId!,
          output: e.output,
          dynamic: true,
        });
        break;
      case 'tool-error':
        chunks.push({
          type: 'tool-output-error',
          toolCallId: e.toolCallId!,
          errorText: e.error ?? 'error',
          dynamic: true,
        });
        break;
      case 'source-url':
        chunks.push({
          type: 'source-url',
          sourceId: e.id || 'src-1',
          url: e.url!,
          title: e.title,
        });
        break;
    }
  }

  it('measures 500 small deltas, long Markdown, multi-tool interleaved, and 65536-CJK tool output', async function () {
    this.timeout(180000);
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = addon.data.ztoolkit;
    const doc = Zotero.getMainWindow().document;
    const win = doc.defaultView!;
    const now = () => win.performance.now();

    const host = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div') as HTMLElement;
    host.style.cssText = 'position:fixed;top:60px;left:50px;width:540px;height:540px;z-index:99999;overflow:auto';
    doc.documentElement.appendChild(host);

    const scenarios: Array<{ name: string; events: ReplayChunkEvent[]; delayMs: number; expectedFinalSnippet: string }> = [
      { name: '500-small-deltas', events: buildSmallDeltasFixture(500).events, delayMs: 0, expectedFinalSnippet: '稳定表现' },
      { name: 'long-markdown', events: buildLongMarkdownFixture(120).events, delayMs: 2, expectedFinalSnippet: '参考链接' },
      { name: 'multi-tool-interleaved', events: buildMultiToolInterleavedFixture().events, delayMs: 1, expectedFinalSnippet: '对照组设计' },
      { name: 'huge-tool-65k-cjk', events: buildHugeToolOutputFixture(65536, 200).events, delayMs: 0, expectedFinalSnippet: '摘要片段' },
    ];

    const RUNS = 5;
    const results: Record<string, any> = {};

    try {
      for (const scenario of scenarios) {
        // 1) Pure host event assembly benchmark (no DOM, delayMs=0).
        const assemblyMs: number[] = [];
        const assemblySnapshots: number[] = [];
        for (let run = 0; run < RUNS; run++) {
          let snaps = 0;
          const runner = createUnifiedStreamRunner({
            sessionId: `perf-asm-${scenario.name}-${run}`,
            requestId: run + 1,
            messageId: `m-asm-${run}`,
            backend: 'api',
            coalesceMs: 16,
            onSnapshot: () => {
              snaps++;
            },
          });
          const t0 = now();
          for (const ev of scenario.events) pushReplayEvent(runner.chunks, ev);
          runner.chunks.finish();
          await runner.done;
          assemblyMs.push(now() - t0);
          assemblySnapshots.push(snaps);
        }

        // 2) Full Gecko DOM rendering benchmark (same fixture + delayMs as baseline).
        const totalDomMs: number[] = [];
        const firstCharMs: number[] = [];
        const domSnapshots: number[] = [];
        const mdParses: number[] = [];
        const domMutations: number[] = [];
        const remountCounts: number[] = [];
        const toolCardRemountCounts: number[] = [];

        for (let run = 0; run < RUNS; run++) {
          const session = new Session(`perf-after-${scenario.name}-${run}`, { kind: 'translation' });
          let parses = 0;
          const baseCommands = createChatViewCommands({ sessionId: session.id, getSession: () => session, getContainer: () => host });
          const commands = {
            ...baseCommands,
            renderMarkdown: (text: string, itemId?: number, ctx?: any) => {
              parses++;
              return baseCommands.renderMarkdown(text, itemId, ctx);
            },
          };
          const pop = ChatBox({ doc, response: 'streaming', commands });
          host.appendChild(pop);
          session.pending = {
            messagePop: pop,
            isAgentMode: true,
            abortController: new AbortController(),
          };

          let firstVisibleTime: number | undefined;
          let firstTextEmitTime: number | undefined;
          let mutations = 0;
          let remounts = 0;
          let toolCardRemounts = 0;
          const seenToolBoxes = new Set<Element>();
          const observer = new win.MutationObserver((records) => {
            mutations += records.length;
            if (firstVisibleTime === undefined && firstTextEmitTime !== undefined) {
              const txt = pop.querySelector('.chat-message-content')?.textContent?.trim();
              if (txt) firstVisibleTime = now();
            }
            for (const rec of records) {
              for (const removed of Array.from(rec.removedNodes)) {
                if (removed.nodeType === 1 && (removed as Element).classList.contains('tool-call-box') && seenToolBoxes.has(removed as Element)) {
                  remounts++;
                  if (!(removed as Element).classList.contains('chat-reasoning')) toolCardRemounts++;
                }
              }
              for (const added of Array.from(rec.addedNodes)) {
                if (added.nodeType === 1 && (added as Element).classList.contains('tool-call-box')) {
                  seenToolBoxes.add(added as Element);
                }
              }
            }
          });
          observer.observe(pop, { childList: true, subtree: true, characterData: true });

          const display = beginTurnDisplay(session, 'api', session.ensureRequestToken(), { coalesceMs: 16 });
          let snapCount = 0;
          const unsubSnap = chatStreamStore.subscribe(session.id, () => {
            snapCount++;
          });
          const start = now();
          try {
            for (const ev of scenario.events) {
              if (ev.kind === 'text-delta' && firstTextEmitTime === undefined) firstTextEmitTime = now();
              pushReplayEvent(display.runner.chunks, ev);
              if (scenario.delayMs > 0) await Zotero.Promise.delay(scenario.delayMs);
            }
            await display.finish({});
            // Wait until MarkdownBlock completes its final flush into DOM.
            for (let i = 0; i < 100 && !pop.textContent?.includes(scenario.expectedFinalSnippet); i++) {
              await Zotero.Promise.delay(4);
            }
            assert.include(pop.textContent ?? '', scenario.expectedFinalSnippet, scenario.name);
            pop.getBoundingClientRect();
          } finally {
            unsubSnap();
            observer.disconnect();
          }
          const end = now();
          totalDomMs.push(end - start);
          firstCharMs.push(firstVisibleTime !== undefined && firstTextEmitTime !== undefined ? Math.max(0, firstVisibleTime - firstTextEmitTime) : 0);
          domSnapshots.push(Math.max(0, snapCount - 1));
          mdParses.push(parses);
          domMutations.push(mutations);
          remountCounts.push(remounts);
          toolCardRemountCounts.push(toolCardRemounts);

          chatStreamStore.deleteSession(session.id);
          disposeChatMessage(pop);
          pop.remove();
        }

        results[scenario.name] = {
          pipeline: 'unified-ai-sdk7-svelte5',
          runs: RUNS,
          delayMs: scenario.delayMs,
          medianAssemblyMs: Number(median(assemblyMs).toFixed(2)),
          medianAssemblySnapshots: median(assemblySnapshots),
          medianTotalDomMs: Number(median(totalDomMs).toFixed(2)),
          medianFirstCharMs: Number(median(firstCharMs).toFixed(2)),
          medianDomSnapshots: median(domSnapshots),
          medianMarkdownParses: median(mdParses),
          medianDomMutations: median(domMutations),
          medianRemounts: median(remountCounts),
          medianToolCardRemounts: median(toolCardRemountCounts),
          rawTotalDomMs: totalDomMs.map((v) => Number(v.toFixed(2))),
        };
      }

      // 3) Direct comparison: 65,536-CJK-char tool output inside readUIMessageStream
      //    with DisplayPayloadStore compaction + coalescing vs raw uncompacted structuredClone per delta.
      const huge = buildHugeToolOutputFixture(65536, 200);
      const rawCloneMs: number[] = [];
      const compactedMs: number[] = [];
      for (let run = 0; run < RUNS; run++) {
        // Raw uncompacted: 65,536-CJK string stays directly in tool output while 200 deltas flow through readUIMessageStream.
        const rawStream = new ReadableStream<UIMessageChunk>({
          start(ctrl) {
            ctrl.enqueue({ type: 'start', messageId: `raw-${run}` });
            ctrl.enqueue({ type: 'tool-input-available', toolCallId: 'h1', toolName: 'read', input: { itemId: 42 }, dynamic: true });
            ctrl.enqueue({ type: 'tool-output-available', toolCallId: 'h1', output: { text: huge.hugeText }, dynamic: true });
            ctrl.enqueue({ type: 'text-start', id: 't1' });
            for (const ev of huge.events) {
              if (ev.kind === 'text-delta') ctrl.enqueue({ type: 'text-delta', id: 't1', delta: ev.text! });
            }
            ctrl.enqueue({ type: 'text-end', id: 't1' });
            ctrl.enqueue({ type: 'finish' });
            ctrl.close();
          },
        });
        const tRaw = now();
        let rawSnaps = 0;
        for await (const _msg of readUIMessageStream({ stream: rawStream })) rawSnaps++;
        rawCloneMs.push(now() - tRaw);
        assert.isAbove(rawSnaps, 100);

        // Compacted + coalesced (our unified pipeline).
        const tComp = now();
        const runner = createUnifiedStreamRunner({
          sessionId: `comp-${run}`,
          requestId: run + 1,
          messageId: `comp-${run}`,
          backend: 'api',
          coalesceMs: 16,
        });
        for (const ev of huge.events) pushReplayEvent(runner.chunks, ev);
        runner.chunks.finish();
        await runner.done;
        compactedMs.push(now() - tComp);
      }

      results['huge-tool-65k-clone-comparison'] = {
        runs: RUNS,
        medianRawUncompactedMs: Number(median(rawCloneMs).toFixed(2)),
        medianCompactedCoalescedMs: Number(median(compactedMs).toFixed(2)),
      };

      const outPath = PathUtils.join(PathUtils.profileDir, 'stream-replay-after.json');
      await IOUtils.writeJSON(outPath, results);
      Zotero.debug('[zaibar-perf-after] ' + JSON.stringify(results));

      // Guardrails: 0 tool-card remounts across interleaved updates (at most 1 one-time
      // standalone-reasoning -> ToolActivity move when the first tool opens the group),
      // and real renderMarkdown parse count recorded.
      assert.equal(results['multi-tool-interleaved'].medianToolCardRemounts, 0, 'keyed Svelte rendering must have 0 tool card remounts');
      assert.isAtMost(results['multi-tool-interleaved'].medianRemounts, 1, 'at most one one-time reasoning regrouping move');
      assert.isAbove(results['long-markdown'].medianMarkdownParses, 0, 'renderMarkdown instrumentation must record real parses');
    } finally {
      host.remove();
    }
  });
});
