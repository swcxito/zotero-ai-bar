/** Gecko 115 can discard clicks after removing inert until the next style flush. */
export function syncInert(node: HTMLElement, inert: boolean) {
  node.inert = inert;
  return {
    update(next: boolean) {
      if (node.inert === next) return;
      node.inert = next;
      if (!next) void node.ownerDocument.defaultView?.getComputedStyle(node)?.pointerEvents;
    },
  };
}
