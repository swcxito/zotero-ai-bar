import type { WindowServices } from '../shared/contract';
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
  details: AccountDetails;
  apps?: AppsData;
  status: string;
  panelOpen: boolean;
  visible: boolean;
  collapsed: boolean;
  refreshing?: boolean;
  pending: boolean;
  models: ModelRow[];
}

export interface Subscription extends SubscriptionState {
  key: SubscriptionConnectKey;
  providerId: string;
  name: string;
  iconUrl: string;
  settings: RuntimeSettings;
  refresh: (path: string) => void;
}

export interface Choice {
  id: string;
  name: string;
  iconUrl?: string;
  family?: string;
}

export interface DialogProps extends WindowServices {
  initial: ProviderDraft[];
  subscriptions: Subscription[];
  providers: () => Choice[];
  models: (id: string) => Promise<Choice[]>;
  create: (id?: string) => Promise<ProviderDraft>;
  fallbackIcon: (id: string) => string;
  connect: (key: SubscriptionConnectKey) => void;
  enableModel: (providerId: string, id: string, enabled: boolean) => void;
}

export interface DialogView {
  read(): ProviderDraft[];
  updateSubscription(key: SubscriptionConnectKey, patch: Partial<SubscriptionState>): void;
  destroy(): void;
}

export type MountDialog = (props: DialogProps) => DialogView;

export interface AccountDetails {
  message?: string;
  email?: string;
  plan?: string;
  runtime?: string;
}
export interface RuntimeSettings {
  path: string;
  description: string;
  helpUrl: string;
  launchHelp: () => void;
  choose: () => Promise<string | undefined>;
  checkLogin: (path: string) => void;
  install?: () => void;
  disconnectOrCancel: () => void;
  allowCustom?: boolean;
  onAllowCustom?: (checked: boolean, path: string) => void;
}
export interface AppsData {
  rows: { id: string; name: string; description: string; selected: boolean; accessible: boolean; manage?: () => void }[];
  loading: boolean;
  status: string;
  more: string;
  load: () => void;
  refresh: () => void;
  select: (id: string, checked: boolean) => void;
}
