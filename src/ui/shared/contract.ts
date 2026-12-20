import type { FluentMessageId } from '../../../typings/i10n';

export interface WindowServices {
  t: (id: FluentMessageId) => string;
  icon: (target: HTMLElement, key: string) => void;
}

export type View<T> = { update: (next: T) => void; destroy: () => void };
export type Render<T> = (target: HTMLElement, initial: T) => View<T>;

export interface DropdownMenuItem {
  id: string;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  iconText?: string;
  iconMarkup?: string;
  modelIcon?: string;
  onClick?: () => void;
}

export interface DropdownMenuGroup {
  title?: string;
  items: DropdownMenuItem[];
}

export interface DropdownData {
  menuId: string;
  anchor: HTMLElement;
  align?: 'left' | 'center' | 'right';
  dropUp?: boolean;
  groups: DropdownMenuGroup[];
  emptyText?: string;
  presentation?: { menu: string; title: string; item: string; list?: string; minWidth?: string };
  footer?: { label: string; action: () => void };
  icon?: (target: HTMLElement, markup: string, model: boolean) => void;
  close: () => void;
}

export type MenuOptions = Omit<DropdownData, 'anchor' | 'close'>;
