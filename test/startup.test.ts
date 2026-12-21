import { assert } from 'chai';
import { config } from '../package.json';

describe('startup', function () {
  it('should have plugin instance defined', function () {
    assert.isNotEmpty(Zotero[config.addonInstance]);
  });

  it('exposes structuredClone and AbortSignal.any in the plugin sandbox', function () {
    assert.equal(typeof globalThis.structuredClone, 'function');
    const cloned = globalThis.structuredClone({ nested: [1, { ok: true }] });
    assert.deepEqual(cloned, { nested: [1, { ok: true }] });
    assert.equal(typeof (AbortSignal as any).any, 'function');
    const ac = new AbortController();
    const combined = (AbortSignal as any).any([ac.signal]);
    assert.isFalse(combined.aborted);
    ac.abort('done');
    assert.isTrue(combined.aborted);
  });
});
