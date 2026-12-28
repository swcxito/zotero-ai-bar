import type { FluentMessageId } from '../../../typings/i10n';

export interface WindowServices {
  t: { (id: FluentMessageId): string; (id: FluentMessageId, options: { args: Record<string, unknown> }): string };
}

export type View<T> = { update: (next: T) => void; destroy: () => void };
export type Render<T> = (target: HTMLElement, initial: T) => View<T>;

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
  title?: string;
  disabled?: boolean;
}

export interface DropdownMenuItem {
  id: string;
  label: string;
  selected?: boolean;
  disabled?: boolean;
  title?: string;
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
  close: () => void;
}

export type MenuOptions = Omit<DropdownData, 'anchor' | 'close'>;
