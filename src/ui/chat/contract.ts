import type { ChatTurnNodes } from '../../utils/turnNavigation';
import type { ContextTokenInfo } from '../../utils/tokenCount';
import type { Render, WindowServices } from '../shared/contract';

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

export interface NavigatorProps {
  shell: HTMLElement;
  messageContainer: HTMLElement;
  label: string;
  turnLabel: (index: number) => string;
  userPreview: (turn: ChatTurnNodes) => string;
  assistantPreview: (turn: ChatTurnNodes) => string;
}
export interface ChatUI {
  mountSkinPreview: (target: HTMLElement, messages: HTMLElement[]) => () => void;
  mountNavigator: (target: HTMLElement, props: NavigatorProps) => { refresh: () => void; destroy: () => void };
  mountToolbar: (target: HTMLElement, props: ReaderToolbarProps) => { disable: () => void; destroy: () => void };
  viewer: Render<ImageViewerData>;

  dropdown: (target: HTMLElement, props: DropdownData) => { element: HTMLElement; destroy: () => void };

  header: Render<HeaderData>;

  tool: Render<ToolData>;
  activity: (target: HTMLElement, title: string) => ActivityView;
  ask: Render<AskData>;
  translation: Render<TranslationData>;

  mountHistory: MountHistory;
  mountEmpty: (target: HTMLElement, props: EmptyProps) => { update: (poem?: Poem, options?: EmptyDisplay) => void; destroy: () => void };
  mountMessage: (target: HTMLElement, props: MessageProps) => MessageView;
  mountComposer: (target: HTMLElement, props: ComposerProps) => ComposerView;
}

export interface ReplyUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}
export interface MessageView {
  finish: (usage?: ReplyUsage) => void;
  destroy: () => void;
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
  initialDraft: string;
  saveDraft: (text: string) => void;
  capture: () => void;
  send: (text: string) => void;
  stop: () => void;
  addImage: (source: string) => void;
  preview: Pick<ImageStripData, 'remove' | 'open'>;
  usageLine: (usage: string) => string;
  model: ModelSelectorBridge;
  modeIcon: (target: HTMLElement, mode: string) => void;
}

export interface ComposerControls {
  chatModeBtn: HTMLButtonElement;
  thinkingBtn: HTMLButtonElement;
}

export interface ComposerView {
  controls: ComposerControls;
  setHint: (text: string) => void;
  setCapture: (visible: boolean, available: boolean, full: boolean) => void;
  setMode: (key: string, label: string, adjustable: boolean) => void;
  setEffort: (label: string, visible: boolean) => void;
  setImages: (images: string[]) => void;
  setTokens: (info: ContextTokenInfo, limit?: number) => void;
  setStreaming: (active: boolean) => void;
  clearDraft: () => void;
  destroy: () => void;
}

export interface Poem {
  text: string;
  attribution: string;
  sourceUrl?: string;
}

export interface EmptyDisplay {
  showPoem: boolean;
  pending: boolean;
  animate: boolean;
  bounce: boolean;
  reset: boolean;
}

export interface EmptyProps extends Pick<WindowServices, 't'> {
  cursor: string;
  next: () => void;
  launch: (url: string) => void;
}

export interface Answer {
  question: string;
  selectedOptions: string[];
  customInput?: string;
}
export interface Question {
  question: string;
  options: { label: string; description?: string }[] | null;
  isOther: boolean;
  multiple?: boolean;
  isSecret: boolean;
}
export interface AskData extends Pick<WindowServices, 't'> {
  questions: Question[];
  submit: (answers: Answer[]) => void;
}
export type ToolDetails =
  | string
  | { kind: 'reasoning'; text: string }
  | { kind: 'grep'; params: string[]; results: string }
  | { kind: 'answers'; answers: Answer[] }
  | { kind: 'image'; src: string; open: () => void }
  | { kind: 'error'; message: string };
export interface ToolData extends WindowServices {
  name: string;
  summary: string;
  details: ToolDetails;
  expanded: boolean;
  drawIcon: (target: HTMLElement) => void;
}
export interface ActivityView {
  destroy: () => void;
  content: HTMLElement;
  setExpanded: (value: boolean) => void;
  openForProgress: () => void;
  setStatus: (text: string) => void;
}
export interface TranslationData {
  textType?: string;
  originalText?: string;
  translatedText?: string;
  pos?: string;
  pronunciation?: string;
  explanation?: string;
  fullForm?: string;
  otherMeanings: { pos: string; translatedText: string[] }[];
  examples: string[];
}

export type WorkspaceKind = 'article' | 'translation' | 'global-agent';
export interface HeaderData extends WindowServices {
  sidebar: boolean;
  tabs: { kind: WorkspaceKind; label: string; disabled: boolean }[];
  active: WorkspaceKind | 'preview';
  preview: boolean;
  blocked: boolean;
  contentUrl: string;
  select: (kind: WorkspaceKind | 'preview') => void;
  closeTranslation: () => void;
  history: () => void;
  newChat: () => void;
  switchHost: () => void;
  supportsHistory: boolean;
  actionsDisabled: boolean;
}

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
  detached: (element: HTMLElement) => void;
  groups: DropdownMenuGroup[];
  emptyText?: string;
  presentation?: { menu: string; title: string; item: string; list?: string; minWidth?: string };
  footer?: { label: string; action: () => void };
  icon: (target: HTMLElement, markup: string, model: boolean) => void;
  close: () => void;
}
export interface ImageStripData extends WindowServices {
  images: string[];
  remove: (index: number) => void;
  open: (index: number) => void;
}
export interface ImageViewerData extends Pick<WindowServices, 't'> {
  images: string[];
  startIndex: number;
  overlay?: HTMLElement;
  close: () => void;
}

export interface ModelSelectorBridge {
  read: () => { name: string; icon: string; version: string; type: string };
  bind: (anchor: HTMLElement, dropUp: boolean, refresh: () => void) => () => void;
  draw: (target: HTMLElement, markup: string, label: boolean) => void;
}
export interface ReaderToolbarProps extends Pick<WindowServices, 't'> {
  container: HTMLElement;
  model: ModelSelectorBridge;
  commands: { id: string; label: string; icon: string }[];
  draw: (target: HTMLElement, markup: string, size: number) => void;
  expandIcon: string;
  sendIcon: string;
  attachMenu: (button: HTMLButtonElement) => { close: () => void; destroy: () => void };
  send: (input: string) => void;
}
