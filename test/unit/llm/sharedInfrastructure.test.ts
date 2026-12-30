import { assert } from 'chai';
import { resolveModelCapabilities } from '../../../src/utils/modelCapabilities';
import { installWebGlobals } from '../../../src/utils/installWebGlobals';
import { createImageNavigation } from '../../../src/utils/imageNavigation';
import { createUnifiedStreamRunner } from '../../../src/modules/uiMessageStream';
import { nativeLiteratureRequest, searchCrossrefPapers } from '../../../src/modules/literatureTools';
import { translationResultSchema, translationWireSchema } from '../../../src/utils/translation';

describe('shared model and platform infrastructure', function () {
  it('prefers live capability fields while preserving saved identity and explicit false', function () {
    const saved: any = {
      id: 'm',
      providerId: 'p',
      name: 'My model',
      structured_output: true,
      reasoning: true,
      temperature: false,
      limit: { context: 100 },
      modalities: { input: ['image'] },
    };
    const catalog: any = {
      p: { models: { m: { name: 'Catalog name', structured_output: false, modalities: { input: ['text'] }, limit: { output: 50 } } } },
      other: { models: { unknown: { reasoning: true } } },
    };
    const model = resolveModelCapabilities({ providerId: 'p', modelId: 'm' }, { added: [saved], live: catalog });
    assert.equal(model?.name, 'My model');
    assert.isFalse(model?.structured_output);
    assert.isFalse(model?.temperature);
    assert.equal(model?.limit.context, 100);
    assert.equal(model?.limit.output, 50);
    assert.deepEqual(model?.modalities.input, ['text']);
    assert.isUndefined(resolveModelCapabilities({ providerId: 'p', modelId: 'unknown' }, { live: catalog }));
    assert.isUndefined(resolveModelCapabilities({ providerId: 'codex-subscription', modelId: 'm' }, { live: catalog }));
    const fallback = resolveModelCapabilities(
      { providerId: 'p', modelId: 'm' },
      {
        added: [saved],
        common: { p: { models: { m: { reasoning: false, attachment: true } } } } as any,
      }
    );
    assert.isTrue(fallback?.reasoning, 'saved fields precede bundled fields');
    assert.isTrue(fallback?.attachment, 'bundled fields fill missing capabilities');
    assert.isUndefined(fallback?.interleaved, 'missing capabilities remain unknown');
  });

  it('fills partial global environments independently without overwriting native values', function () {
    const stream = {};
    const encoder = {};
    const target: any = { TransformStream: stream };
    installWebGlobals(target, { TransformStream: {}, ReadableStream: stream, TextEncoder: encoder });
    assert.strictEqual(target.TransformStream, stream);
    assert.strictEqual(target.ReadableStream, stream);
    assert.strictEqual(target.TextEncoder, encoder);
    assert.doesNotThrow(() => installWebGlobals({}, undefined));
  });

  it('binds structuredClone safely across main window close and polyfills AbortSignal.any for Firefox 115', function () {
    const calls: string[] = [];
    const win1: any = {
      closed: false,
      structuredClone: (value: any) => {
        calls.push('win1');
        return JSON.parse(JSON.stringify(value));
      },
    };
    const win2: any = {
      closed: false,
      structuredClone: (value: any) => {
        calls.push('win2');
        return JSON.parse(JSON.stringify(value));
      },
    };
    const FakeSignal: any = function () {};
    const target: any = { AbortSignal: FakeSignal, AbortController };
    const scope = globalThis as any;
    const prevZotero = scope.Zotero;
    let activeMain: any = win1;
    scope.Zotero = { getMainWindow: () => activeMain, getMainWindows: () => (activeMain ? [activeMain] : []) };
    try {
      installWebGlobals(target, win1);
      assert.deepEqual(target.structuredClone({ a: 1 }), { a: 1 });
      assert.deepEqual(calls, ['win1']);

      // Closing win1 and switching to win2 must route to win2 without dead-object errors.
      win1.closed = true;
      activeMain = win2;
      assert.deepEqual(target.structuredClone({ b: 2 }), { b: 2 });
      assert.deepEqual(calls, ['win1', 'win2']);

      // When no window is open, safe fallback still clones cleanly without throwing.
      win2.closed = true;
      activeMain = undefined;
      assert.deepEqual(target.structuredClone({ c: [1, 2], d: new Date(1000) }), { c: [1, 2], d: new Date(1000) });

      // AbortSignal.any polyfill fires when any input signal aborts.
      assert.isFunction(target.AbortSignal.any);
      const a = new AbortController();
      const b = new AbortController();
      const combined = target.AbortSignal.any([a.signal, b.signal]);
      assert.isFalse(combined.aborted);
      b.abort('timeout');
      assert.isTrue(combined.aborted);
      assert.equal(combined.reason, 'timeout');
    } finally {
      scope.Zotero = prevZotero;
    }
  });

  it('keeps both image viewers within the same navigation bounds', function () {
    const indices: number[] = [];
    let closed = false;
    const navigation = createImageNavigation(
      2,
      99,
      (index) => indices.push(index),
      () => {
        closed = true;
      }
    );
    navigation.next();
    navigation.key('ArrowLeft');
    navigation.previous();
    navigation.key('Escape');
    assert.deepEqual(indices, [1, 1, 0, 0]);
    assert.isTrue(closed);
  });

  it('shares translation fields while accepting strict empty wire fields only where inapplicable', function () {
    assert.isTrue(translationResultSchema.safeParse({ textType: 'word', translatedText: '词' }).success);
    assert.isFalse(translationResultSchema.safeParse({ textType: 'abbreviation', translatedText: '缩略语' }).success);
    assert.isTrue(
      translationWireSchema.safeParse({
        textType: 'text',
        translatedText: '译文',
        originalText: 'text',
        pos: '',
        pronunciation: '',
        fullForm: '',
        explanation: '',
        otherMeanings: [],
      }).success
    );
  });

  it('coalesces text within each item and flushes before intervening tool/reasoning events', async function () {
    const snapshots: number[] = [];
    const runner = createUnifiedStreamRunner({
      sessionId: 'infra-coalesce',
      requestId: 1,
      messageId: 'msg-1',
      backend: 'codex',
      onSnapshot: () => {
        snapshots.push(1);
      },
    });
    runner.chunks.push({ type: 'text-start', id: 'a' });
    for (let i = 1; i <= 100; i++) runner.chunks.push({ type: 'text-delta', id: 'a', delta: `${i},` });
    runner.chunks.push({ type: 'text-end', id: 'a' });
    runner.chunks.push({ type: 'tool-input-available', toolCallId: 'tc-1', toolName: 'read', input: {}, dynamic: true });
    runner.chunks.push({ type: 'tool-output-available', toolCallId: 'tc-1', output: { text: 'ok' }, dynamic: true });
    runner.chunks.push({ type: 'text-start', id: 'b' });
    runner.chunks.push({ type: 'text-delta', id: 'b', delta: 'tail' });
    runner.chunks.push({ type: 'text-end', id: 'b' });
    runner.chunks.finish();
    const finalSnapshot = await runner.done;
    assert.deepEqual(
      finalSnapshot.message.parts.map((part) => part.type),
      ['text', 'dynamic-tool', 'text']
    );
    assert.equal((finalSnapshot.message.parts[0] as any).text.endsWith('100,'), true);
    assert.equal((finalSnapshot.message.parts[2] as any).text, 'tail');
    assert.isBelow(snapshots.length, 15, 'burst deltas must coalesce before readUIMessageStream');
  });

  it('closes cleanly on abort and ignores late events pushed after stop', async function () {
    const runner = createUnifiedStreamRunner({
      sessionId: 'infra-abort',
      requestId: 2,
      messageId: 'msg-2',
      backend: 'codex',
    });
    runner.chunks.push({ type: 'text-start', id: 'a' });
    runner.chunks.push({ type: 'text-delta', id: 'a', delta: 'before' });
    runner.chunks.abort();
    runner.chunks.push({ type: 'text-delta', id: 'a', delta: 'late' });
    const finalSnapshot = await runner.done;
    assert.isTrue(finalSnapshot.aborted);
    assert.equal(finalSnapshot.answerMarkdown, 'before');
  });

  it('uses native whole-response timeout with no implicit retries and cancels the underlying request', async function () {
    const scope = globalThis as any;
    const original = scope.Zotero;
    let options: any;
    let cancelled = false;
    scope.Zotero = {
      HTTP: {
        request: (_method: string, _url: string, value: any) => {
          options = value;
          value.cancellerReceiver(() => {
            cancelled = true;
          });
          return new Promise(() => {});
        },
      },
    };
    try {
      const controller = new AbortController();
      const work = nativeLiteratureRequest('http://localhost/synthetic', { timeoutMs: 15000, signal: controller.signal });
      controller.abort();
      let error: any;
      try {
        await work;
      } catch (caught) {
        error = caught;
      }
      assert.equal(options.timeout, 15000);
      assert.equal(options.errorDelayMax, 0);
      assert.equal(options.responseType, 'text');
      assert.isTrue(cancelled);
      assert.equal(error?.name, 'AbortError');
    } finally {
      scope.Zotero = original;
    }
  });

  it('cancels retry waits without starting another Crossref request', async function () {
    let calls = 0;
    const controller = new AbortController();
    const work = searchCrossrefPapers(
      { title: 'Synthetic' },
      {
        signal: controller.signal,
        requestImpl: async () => {
          calls++;
          return { ok: false, status: 503, json: async () => ({}) };
        },
        delay: async () => {
          controller.abort();
        },
      }
    );
    let error: any;
    try {
      await work;
    } catch (caught) {
      error = caught;
    }
    assert.equal(calls, 1);
    assert.equal(error?.name, 'AbortError');
  });
});
