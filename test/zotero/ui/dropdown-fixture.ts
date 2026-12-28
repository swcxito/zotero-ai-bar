import { getChatUI } from '../../../src/runtime/chatRuntime';
import type { MenuOptions } from '../../../src/ui/shared/contract';

// Use the same trigger and dropdown as the reader and composer, including their normal teardown.
export function mountTestMenu(
  target: HTMLElement,
  hover = false,
  options: MenuOptions = { menuId: 'menu-fixture', groups: [{ items: [{ id: 'item', label: 'Item' }] }] }
) {
  const view = getChatUI(target.ownerDocument).mountMenu!(target, { label: 'Menu', hover, options: () => options });
  const anchor = target.querySelector<HTMLButtonElement>('button[aria-haspopup]')!;
  return { anchor, open: view.open, destroy: view.destroy, menu: () => target.querySelector<HTMLElement>('#' + options.menuId) };
}
