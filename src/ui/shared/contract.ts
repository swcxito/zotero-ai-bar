import type { FluentMessageId } from '../../../typings/i10n';

export interface WindowServices {
  t: (id: FluentMessageId) => string;
  icon: (target: HTMLElement, key: string) => void;
}
