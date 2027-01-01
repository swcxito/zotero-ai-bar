import type { Render } from '../shared/contract';

export interface SkinOption {
  id: string;
  label: string;
}

export interface SkinPickerData {
  id: string;
  labelledBy: string;
  name: string;
  selected: string;
  options: readonly SkinOption[];
  select: (skin: string) => void;
}

export interface PromptPreviewItem {
  id: string;
  name: string;
  type: string;
  description: string;
}

export interface PromptPreviewData {
  items: readonly PromptPreviewItem[];
  nameLabel: string;
  typeLabel: string;
  descriptionLabel: string;
  emptyText: string;
}

export interface WebDavSyncForm {
  webdavUrl: string;
  username: string;
  remoteFolder: string;
  password: string;
  autoSync: boolean;
  includeApiKeys: boolean;
  includeActivity: boolean;
}

export type WebDavSyncAction = 'test' | 'sync' | 'push' | 'pull';

export interface WebDavSyncLabels {
  webdavUrl: string;
  username: string;
  remoteFolder: string;
  password: string;
  autoSync: string;
  includeApiKeys: string;
  includeActivity: string;
  testConnection: string;
  syncNow: string;
  push: string;
  pull: string;
}

export interface WebDavSyncStatus {
  text: string;
  isError: boolean;
}

export interface WebDavSyncProps {
  prefix: string;
  initial: WebDavSyncForm;
  initialStatus: WebDavSyncStatus;
  labels: WebDavSyncLabels;
  loadPassword: () => Promise<string>;
  saveField: <K extends Exclude<keyof WebDavSyncForm, 'password'>>(key: K, value: WebDavSyncForm[K]) => void;
  savePassword: (password: string) => Promise<void>;
  runAction: (action: WebDavSyncAction, form: WebDavSyncForm) => Promise<{ status: string; form?: Partial<WebDavSyncForm> }>;
  pendingStatus: (action: WebDavSyncAction) => string;
}

export interface WebDavSyncView {
  syncForm: (form: Partial<WebDavSyncForm>) => void;
  destroy: () => void;
}

export interface PreferencesUI {
  skinPicker: Render<SkinPickerData>;
  promptPreview: Render<PromptPreviewData>;
  webDavSync: (target: HTMLElement, props: WebDavSyncProps) => WebDavSyncView;
}
