import { assert } from 'chai';
import { config } from '../../../package.json';

describe('startup', function () {
  it('should have plugin instance defined', function () {
    assert.isNotEmpty(Zotero[config.addonInstance]);
  });

  it('exposes structuredClone and AbortSignal.any in the plugin sandbox', function () {
    // The Mocha window has its own globals, separate from the add-on bundle.
    const host = Components.utils.getGlobalForObject((Zotero as any)[config.addonInstance].chatManager) as typeof globalThis;
    assert.equal(typeof host.structuredClone, 'function');
    const cloned = host.structuredClone({ nested: [1, { ok: true }] });
    assert.deepEqual(cloned, { nested: [1, { ok: true }] });
    assert.equal(typeof host.AbortSignal.any, 'function');
    const ac = new host.AbortController();
    const combined = host.AbortSignal.any([ac.signal]);
    assert.isFalse(combined.aborted);
    ac.abort('done');
    assert.isTrue(combined.aborted);
  });
});
