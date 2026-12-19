import type { FluentMessageId } from '../../../typings/i10n';
import type { SubscriptionConnectKey, SubscriptionConnectStatus } from '../../utils/subscriptionConnectState';

export interface ModelRow {
  id: string;
  name: string;
  enabled: boolean;
  family?: string;
}

export interface ProviderDraft {
  providerId: string;
  name: string;
  iconUrl: string;
  isCustom: boolean;
  baseUrl: string;
  envValues: Record<string, string>;
  models: ModelRow[];
}

export interface SubscriptionState extends SubscriptionConnectStatus {
  visible: boolean;
  collapsed: boolean;
  pending: boolean;
  models: ModelRow[];
}

export interface Subscription extends SubscriptionState {
  key: SubscriptionConnectKey;
  providerId: string;
  name: string;
  iconUrl: string;
  details: HTMLElement;
  settings: HTMLElement;
  refresh: () => void;
}

export interface Choice {
  id: string;
  name: string;
  iconUrl?: string;
  family?: string;
}

export interface DialogProps {
  t: (id: FluentMessageId) => string;
  initial: ProviderDraft[];
  subscriptions: Subscription[];
  apps: HTMLElement;
  providers: () => Choice[];
  models: (id: string) => Promise<Choice[]>;
  create: (id?: string) => Promise<ProviderDraft>;
  fallbackIcon: (id: string) => string;
  icon: (target: HTMLElement, key: string) => void;
  connect: (key: SubscriptionConnectKey) => void;
  enableModel: (providerId: string, id: string, enabled: boolean) => void;
}

export interface DialogView {
  read(): ProviderDraft[];
  updateSubscription(key: SubscriptionConnectKey, patch: Partial<SubscriptionState>): void;
  destroy(): void;
}

export type MountDialog = (props: DialogProps) => DialogView;
