import type { FluentMessageId } from '../../../typings/i10n';

export interface WindowServices {
  t: (id: FluentMessageId) => string;
  icon: (target: HTMLElement, key: string) => void;
}

export type View<T> = { update: (next: T) => void; destroy: () => void };
export type Render<T> = (target: HTMLElement, initial: T) => View<T>;
