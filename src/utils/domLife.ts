/** Closed Gecko windows can leave dead cross-compartment DOM wrappers. */
export function isUsableNode(node: Node): boolean {
  try {
    return typeof node.nodeType === 'number';
  } catch {
    return false;
  }
}

export function isConnectedNode(node: Node): boolean {
  try {
    return node.isConnected;
  } catch {
    return false;
  }
}

/**
 * Restore Gecko Xray vision on a DOM wrapper that crossed an Xray-waived
 * boundary (for example `event.detail.wrappedJSObject` in Zotero's reader
 * `customEvent` bridge). Safe no-op outside Gecko or on non-waived objects.
 */
export function unwaiveXrays<T>(value: T): T {
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return value;
  const cu = typeof Components !== 'undefined' ? Components.utils : undefined;
  return typeof cu?.unwaiveXrays === 'function' ? cu.unwaiveXrays(value) : value;
}
