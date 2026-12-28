import { assert } from 'chai';
import {
  SUBSCRIPTION_CONNECT_ORDER,
  SUBSCRIPTION_EXPAND_GUARD_MS,
  resolveInitialExpandedSubscription,
  shouldIgnoreLayoutShiftHover,
} from '../../../src/utils/subscriptionConnectState';

describe('subscriptionConnectState', function () {
  it('orders subscription buttons as ChatGPT, Antigravity, Claude Code', function () {
    assert.deepEqual([...SUBSCRIPTION_CONNECT_ORDER], ['codex', 'agy', 'claude-code']);
  });

  it('expands the first connected button in order, falling back to ChatGPT when none is connected', function () {
    assert.equal(
      resolveInitialExpandedSubscription({
        codex: { connected: false },
        agy: { connected: false },
        'claude-code': { connected: false },
      }),
      'codex'
    );
    assert.equal(
      resolveInitialExpandedSubscription({
        codex: { connected: false },
        agy: { connected: true },
        'claude-code': { connected: false },
      }),
      'agy'
    );
    assert.equal(
      resolveInitialExpandedSubscription({
        codex: { connected: false },
        agy: { connected: false },
        'claude-code': { connected: true },
      }),
      'claude-code'
    );
    assert.equal(
      resolveInitialExpandedSubscription({
        codex: { connected: false },
        agy: { connected: true },
        'claude-code': { connected: true },
      }),
      'agy'
    );
    assert.equal(
      resolveInitialExpandedSubscription({
        codex: { connected: true },
        agy: { connected: true },
        'claude-code': { connected: true },
      }),
      'codex'
    );
    assert.equal(
      resolveInitialExpandedSubscription({
        codex: { connected: true },
        agy: { connected: false },
        'claude-code': { connected: true },
      }),
      'codex'
    );
  });

  it('ignores stationary layout-shift mouseenter events during transition but allows real pointer moves and synthetic events', function () {
    const last = { expandedAt: 1000, x: 500, y: 40 };

    assert.isTrue(shouldIgnoreLayoutShiftHover(last, { isTrusted: true, clientX: 501, clientY: 41 }, 1100));
    assert.isFalse(shouldIgnoreLayoutShiftHover(last, { isTrusted: true, clientX: 510, clientY: 40 }, 1100));
    assert.isFalse(shouldIgnoreLayoutShiftHover(last, { isTrusted: true, clientX: 500, clientY: 40 }, 1000 + SUBSCRIPTION_EXPAND_GUARD_MS + 1));
    assert.isFalse(shouldIgnoreLayoutShiftHover(last, { isTrusted: false, clientX: 500, clientY: 40 }, 1050));
    assert.isFalse(shouldIgnoreLayoutShiftHover(undefined, { isTrusted: true, clientX: 500, clientY: 40 }, 1050));
  });
});
