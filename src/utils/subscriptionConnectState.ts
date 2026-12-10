export const SUBSCRIPTION_CONNECT_ORDER = ['codex', 'agy', 'claude-code'] as const;
export type SubscriptionConnectKey = (typeof SUBSCRIPTION_CONNECT_ORDER)[number];

export interface SubscriptionConnectStatus {
  connected: boolean;
  busy: boolean;
}

export interface HoverExpandSnapshot {
  expandedAt: number;
  x: number;
  y: number;
}

export const SUBSCRIPTION_EXPAND_GUARD_MS = 420;
export const SUBSCRIPTION_EXPAND_GUARD_PX = 3;

/**
 * Picks the initial expanded button in display order (ChatGPT -> Antigravity -> Claude Code):
 * expands the first connected button, or ChatGPT when none is connected.
 */
export function resolveInitialExpandedSubscription(
  states: Record<SubscriptionConnectKey, Pick<SubscriptionConnectStatus, 'connected'>>
): SubscriptionConnectKey {
  for (const key of SUBSCRIPTION_CONNECT_ORDER) {
    if (states[key]?.connected) return key;
  }
  return 'codex';
}

/**
 * Guards against synthetic layout-shift mouseenter events firing on an adjacent button
 * while the pointer remains stationary during the expand/collapse width transition.
 */
export function shouldIgnoreLayoutShiftHover(
  last: HoverExpandSnapshot | undefined,
  event: { isTrusted: boolean; clientX: number; clientY: number },
  now: number
): boolean {
  if (!last || !event.isTrusted) return false;
  if (now - last.expandedAt > SUBSCRIPTION_EXPAND_GUARD_MS) return false;
  return Math.hypot(event.clientX - last.x, event.clientY - last.y) <= SUBSCRIPTION_EXPAND_GUARD_PX;
}
