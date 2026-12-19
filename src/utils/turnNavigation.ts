export const CHAT_TURN_NAVIGATOR_MIN_WIDTH = 520;
export const CHAT_INPUT_MAX_WIDTH_REM = 48;

export type ChatTurnRole = 'user' | 'assistant';

export interface PairedTurnIndexes {
  userIndex?: number;
  assistantIndex?: number;
}

export interface MarkerGroupMaskBounds {
  top: number;
  height: number;
}

export interface ChatTurnNodes {
  user?: HTMLElement;
  assistant?: HTMLElement;
  anchor: HTMLElement;
}

const NAVIGATOR_INSET = 16;
const MARKER_GAP = 10;
const MASK_VERTICAL_PADDING = 18;
const ACTIVE_PROBE_RATIO = 0.28;

export function getChatInputMaxWidth(rootFontSizePx: number): number {
  return Math.max(0, rootFontSizePx) * CHAT_INPUT_MAX_WIDTH_REM;
}

export function shouldUseCompactNavigator(containerWidth: number, rootFontSizePx: number): boolean {
  return containerWidth < getChatInputMaxWidth(rootFontSizePx);
}

export function pairChatTurnRoles(roles: ChatTurnRole[]): PairedTurnIndexes[] {
  const turns: PairedTurnIndexes[] = [];
  let pendingUserTurn = -1;

  roles.forEach((role, index) => {
    if (role === 'user') {
      turns.push({ userIndex: index });
      pendingUserTurn = turns.length - 1;
      return;
    }

    if (pendingUserTurn >= 0 && turns[pendingUserTurn].assistantIndex === undefined) {
      turns[pendingUserTurn].assistantIndex = index;
      pendingUserTurn = -1;
    } else {
      turns.push({ assistantIndex: index });
    }
  });

  return turns;
}

export function getCenteredMarkerPositions(count: number, height: number, preferredGap = MARKER_GAP, inset = NAVIGATOR_INSET): number[] {
  if (count <= 0 || height <= 0) return [];
  const safeInset = Math.max(0, Math.min(inset, height / 2));
  if (count === 1) return [height / 2];
  const usableHeight = Math.max(0, height - safeInset * 2);
  const gap = Math.min(Math.max(0, preferredGap), usableHeight / (count - 1));
  const groupHeight = gap * (count - 1);
  const start = (height - groupHeight) / 2;
  return Array.from({ length: count }, (_value, index) => start + gap * index);
}

export function getHoverMarkerWidth(index: number, hoveredIndex: number): number {
  return Math.max(8, 26 - Math.abs(index - hoveredIndex) * 6);
}

export function getMarkerGroupMaskBounds(
  positions: number[],
  containerHeight: number,
  padding = MASK_VERTICAL_PADDING
): MarkerGroupMaskBounds | undefined {
  if (!positions.length || containerHeight <= 0) return undefined;
  const safePadding = Math.max(0, padding);
  const top = Math.max(0, positions[0] - safePadding);
  const bottom = Math.min(containerHeight, positions[positions.length - 1] + safePadding);
  return { top, height: Math.max(0, bottom - top) };
}

export function getActiveTurnIndex(
  anchorOffsets: number[],
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  probeRatio = ACTIVE_PROBE_RATIO
): number {
  if (!anchorOffsets.length) return -1;
  if (scrollHeight - scrollTop - clientHeight <= 2) return anchorOffsets.length - 1;

  const probe = scrollTop + clientHeight * probeRatio;
  let activeIndex = 0;
  for (let index = 0; index < anchorOffsets.length; index++) {
    if (anchorOffsets[index] > probe) break;
    activeIndex = index;
  }
  return activeIndex;
}

export function getDirectTurnNodes(container: HTMLElement): ChatTurnNodes[] {
  const roleNodes = Array.from(container.children)
    .map((element) => ({ element: element as HTMLElement, role: (element as HTMLElement).dataset.chatRole }))
    .filter((entry): entry is { element: HTMLElement; role: ChatTurnRole } => entry.role === 'user' || entry.role === 'assistant');
  const pairs = pairChatTurnRoles(roleNodes.map((entry) => entry.role));
  return pairs.map((pair) => {
    const user = pair.userIndex === undefined ? undefined : roleNodes[pair.userIndex].element;
    const assistant = pair.assistantIndex === undefined ? undefined : roleNodes[pair.assistantIndex].element;
    return { user, assistant, anchor: user ?? assistant! };
  });
}

export function elementsMatch(left: ChatTurnNodes[], right: ChatTurnNodes[]): boolean {
  return (
    left.length === right.length &&
    left.every((turn, index) => turn.user === right[index].user && turn.assistant === right[index].assistant && turn.anchor === right[index].anchor)
  );
}

export function getAnchorOffset(anchor: HTMLElement, container: HTMLElement): number {
  const containerRect = container.getBoundingClientRect();
  return anchor.getBoundingClientRect().top - containerRect.top + container.scrollTop;
}

export function getMarkerHitIndex(positions: number[], pointerY: number, edgeTolerance = 4): number {
  if (!positions.length) return -1;
  if (pointerY < positions[0] - edgeTolerance || pointerY > positions[positions.length - 1] + edgeTolerance) return -1;
  let nearestIndex = 0;
  let nearestDistance = Math.abs(positions[0] - pointerY);
  for (let index = 1; index < positions.length; index++) {
    const distance = Math.abs(positions[index] - pointerY);
    if (distance < nearestDistance) {
      nearestIndex = index;
      nearestDistance = distance;
    }
  }
  return nearestIndex;
}
