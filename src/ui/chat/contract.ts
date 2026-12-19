import type { WindowServices } from '../shared/contract';

export interface HistoryItem {
  id: string;
  title: string;
  favorite: boolean;
  lastMessageAt: number;
  preview: string;
}

export interface HistoryState {
  items: HistoryItem[];
  currentId?: string;
  busy: boolean;
}

export interface HistoryProps extends Pick<WindowServices, 't'> {
  initial: HistoryState;
  contentUrl: string;
  close: () => void;
  activate: (id: string) => void;
  rename: (id: string, title: string) => void;
  toggleFavorite: (id: string) => void;
  remove: (id: string) => void;
}

export type MountHistory = (
  target: HTMLElement,
  props: HistoryProps
) => {
  update: (state: HistoryState) => void;
  destroy: () => void;
};

export interface ChatUI {
  mountHistory: MountHistory;
  mountEmpty: (target: HTMLElement, props: EmptyProps) => { update: (poem?: Poem) => void; destroy: () => void };
  mountMessage: (target: HTMLElement, props: MessageProps) => () => void;
  mountComposer: (target: HTMLElement, props: ComposerProps) => ComposerView;
}

export interface MessageProps extends WindowServices {
  user: boolean;
  source?: string;
  response?: 'saved' | 'streaming';
  text?: string;
  images?: string[];
  reference?: string;
  openImage?: (index: number) => void;
  retry?: () => void;
  copy: (markdown: boolean) => boolean;
}

export interface ComposerProps extends WindowServices {
  preview: HTMLElement;
  ring: HTMLElement;
  model: HTMLElement;
  modeIcon: (target: HTMLElement, mode: string) => void;
}

export interface ComposerControls {
  textarea: HTMLTextAreaElement;
  screenshotBtn: HTMLButtonElement;
  sendBtn: HTMLButtonElement;
  chatModeBtn: HTMLButtonElement;
  thinkingBtn: HTMLButtonElement;
}

export interface ComposerView {
  controls: ComposerControls;
  setHint: (text: string) => void;
  setCapture: (visible: boolean, available: boolean, full: boolean) => void;
  setMode: (key: string, label: string, adjustable: boolean) => void;
  setEffort: (label: string, visible: boolean) => void;
  setSend: (streaming: boolean, enabled: boolean) => void;
  destroy: () => void;
}

export interface Poem {
  text: string;
  attribution: string;
  sourceUrl?: string;
}

export interface EmptyProps extends Pick<WindowServices, 't'> {
  cursor: string;
  next: () => void;
  launch: (url: string) => void;
}
