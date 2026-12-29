import type { ChatImage } from '../../utils/chatImages';
import type { ContextTokenInfo } from '../../utils/tokenCount';
import type { Render, WindowServices, DropdownMenuItem, MenuOptions } from '../shared/contract';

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
  subscribe: (update: (state: HistoryState) => void) => () => void;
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
  destroy: () => void;
};

export interface NavigatorProps {
  shell: HTMLElement;
  messageContainer: HTMLElement;
  t: WindowServices['t'];
  translationLabel: (text: string) => string;
  turnLabel: (index: number) => string;
}
interface OverlayProps {
  skin: (node: HTMLElement) => void;
  close: () => void;
}
export interface SelectionProps extends OverlayProps {
  anchor: DOMRect;
  t: WindowServices['t'];
  copy: (markdown: boolean) => void;
}
export interface CitationProps extends OverlayProps {
  source: HTMLElement;
  metadata: () => { title: string; journal: string; authors: string };
}
export interface CodeHeaderProps extends WindowServices {
  language: string;
  copy: () => boolean;
}
export type CaptureRect = Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom'>;
export interface CaptureProps {
  viewer: HTMLElement;
  hint: string;
  skin: (node: HTMLElement) => void;
  cancel: () => void;
  capture: (rect: CaptureRect) => void;
}
export type WorkspaceMode = 'chat' | 'history' | 'preview';
export interface WorkspaceHistoryEntry {
  key: string;
  props: HistoryProps;
}
export interface WorkspaceProps {
  sidebar: boolean;
  stylesheets?: readonly string[];
  composerStylesheets?: readonly string[];
  skin?: (node: HTMLElement) => void;
  header?: HeaderData;
  composer?: ComposerProps;
  createPage?: (id: string) => SessionPageProps;
}
export interface WorkspaceView {
  header: HTMLElement;
  deck: HTMLElement;
  inputHost: HTMLElement;
  historyHost: HTMLElement;
  composer: () => ComposerView | undefined;
  pageView: (id: string) => SessionPageView | undefined;
  setHeader: (data: HeaderData) => void;
  setHistory: (entry: WorkspaceHistoryEntry | undefined) => void;
  select: (id: string) => HTMLElement;
  remove: (id: string) => void;
  show: (mode: WorkspaceMode, layout: () => void, done: () => void) => void;
  destroy: () => void;
}
export type EmptyConfig = Omit<EmptyProps, 't' | 'container'>;
export type SessionPageProps = Omit<NavigatorProps, 'shell' | 'messageContainer'> & { sidebar: boolean; empty?: EmptyConfig };
export interface SessionPageView {
  shell: HTMLElement;
  messageContainer: HTMLElement;
  refreshEmpty: () => void;
  insertMessages: (props: MessageProps[], position: 'start' | 'end') => { id: string; element: HTMLElement; view: MessageView }[];
  removeMessage: (id: string) => void;
  clearMessages: () => void;
  destroy: () => void;
}
export interface ModalAction {
  id: string;
  label: string;
  variant?: 'primary' | 'secondary' | 'cancel';
}
export type ModalDialogProps =
  | {
      mode: 'confirm';
      title: string;
      message: string;
      actions: ModalAction[];
      resolve: (actionId: string | undefined) => void;
    }
  | {
      mode: 'select';
      title: string;
      message: string;
      options: string[];
      defaultIndex: number;
      confirmLabel: string;
      cancelLabel: string;
      resolve: (index: number | undefined) => void;
    };
export interface FindProps extends WindowServices {
  move: (step: number) => void;
  search: () => void;
  close: () => void;
}
export interface ChatUI {
  mountFind: (
    target: HTMLElement,
    props: FindProps
  ) => {
    input: HTMLInputElement;
    update: (searching: boolean, index: number, count: number) => void;
    destroy: () => void;
  };
  workspace: (target: HTMLElement, options: boolean | WorkspaceProps) => WorkspaceView;
  sessionPage: (target: HTMLElement | ShadowRoot, props: SessionPageProps) => SessionPageView;
  dialog: (target: HTMLElement, props: ModalDialogProps) => () => void;
  capture: (target: HTMLElement, props: CaptureProps) => () => void;
  selection: (target: HTMLElement, props: SelectionProps) => { contains: (node: Node) => boolean; dismiss: () => void; destroy: () => void };
  citation: (target: HTMLElement, props: CitationProps) => () => void;
  codeHeader: (target: HTMLElement, props: CodeHeaderProps) => () => void;
  mountSkinPreview?: (target: HTMLElement, props: PreviewProps) => () => void;
  mountToolbar: (target: HTMLElement, props: ReaderToolbarProps) => { disable: () => void; destroy: () => void };
  viewer: (target: HTMLElement | ShadowRoot, props: ImageViewerData) => { element: () => HTMLElement | undefined; destroy: () => void };

  mountMenu?: (
    target: HTMLElement,
    props: { label: string; hover: boolean; options: () => MenuOptions }
  ) => { open: () => void; destroy: () => void };

  header: Render<HeaderData>;

  activity: (target: HTMLElement, title: string) => ActivityView;

  mountHistory: MountHistory;
  mountMessage: (target: HTMLElement, props: MessageProps) => MessageView;
  mountComposer: (target: HTMLElement | ShadowRoot, props: ComposerProps) => ComposerView;
}

export interface ReplyUsage {
  cachedTokens?: number;
  cacheWriteTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}
export interface MessageView {
  beginOutput: () => void;
  disableRetry: () => void;
  finish: (usage?: ReplyUsage, result?: { aborted?: boolean; error?: string }) => void;
  ensureTextSegment: () => HTMLDivElement;
  dropEmptyTextSegments: () => void;
  updateTextSegment: (segment: HTMLElement, options: { commentary?: boolean; isFinal?: boolean; text: string }) => void;
  addTool: (data: { name: string; summary: string; details: ToolDetails; expanded?: boolean; collect?: boolean }) => {
    id: string;
    element: HTMLElement;
  };
  updateTool: (id: string, summary: string, details?: ToolDetails, expanded?: boolean) => void;
  addReasoning: (summary: string) => { id: string; element: HTMLElement; textElement: HTMLElement };
  addAsk: (questions: Question[], submit: (answers: Answer[]) => void, onCleanup?: () => void) => string;
  resolveAsk: (id: string, summary: string, answers: Answer[]) => void;
  removeBlock: (id: string) => void;
  upsertTranslation: (data: TranslationData) => HTMLElement;
  clearTranslation: () => void;
  addToolTranslation: (data: TranslationData, markdown?: string) => void;
  setActivityStatus: (status: string, call?: { toolCallId: string; toolName: string }, running?: boolean) => void;
  foldActivity: () => string | undefined;
  destroy: () => void;
}

export interface PreviewProps extends WindowServices {
  markdown: (target: HTMLElement, text: string) => void;
  copy: (text: string) => boolean;
}
export interface MessageProps extends WindowServices {
  user: boolean;
  source?: string;
  response?: 'saved' | 'streaming';
  text?: string;
  images?: ChatImage[];
  reference?: string;
  references?: { text: string; comment?: string; locate?: MessageProps['locate'] }[];
  locate?: { title: string; highlight: () => () => void; open: () => void };
  savedUsage?: ReplyUsage;
  openImage?: (index: number) => void;
  retry?: () => void;
  copy: (markdown: boolean) => boolean;
}

export interface PdfFigure {
  filtered?: boolean;
  page: number;
  caption?: string;
  thumbnail: string;
  render: () => Promise<string>;
}

export interface FigureProgress {
  moreBelow: boolean;
  origin: number;
  scanned: number;
  total: number;
  failed: number;
  figures: PdfFigure[];
}

export interface ReferenceHint {
  key: string;
  text: string;
  comment?: string;
  pinned: boolean;
}

export interface ComposerProps extends WindowServices {
  initialSessionId: string;
  initialDraft: string;
  changeReference: (key: string, comment?: string) => void;
  saveDraft: (text: string) => void;
  capture: () => void;
  scanFigures: (publish: (progress: FigureProgress) => void, cancelled: () => boolean, cache: Map<number, PdfFigure[]>) => Promise<void>;
  send: (text: string) => void;
  stop: () => void;
  addImage: (source: string, caption?: string) => void;
  preview: Pick<ImageStripData, 'remove' | 'open'>;
  usageLine: (usage: string) => string;
  model: ModelSelectorBridge;
  skin?: (node: HTMLElement) => void;
  userSelectNone?: boolean;
  maxImages: number;
  replyStyle: {
    read: () => { id: string; name: string } | undefined;
    list: () => { id: string; name: string; description?: string }[];
    select: (id: string) => void;
    manage: () => void;
    subscribe: (refresh: () => void) => () => void;
  };
  selectMode: (mode: ChatMode) => ChatMode;
  selectEffort: (effort: string) => void;
  modelChanged: () => void;
}

export type ChatMode = 'normal' | 'full-text' | 'agent';
export interface ComposerContext {
  allowStyle?: boolean;
  sessionId?: string;
  mode: ChatMode;
  adjustable: boolean;
  captureVisible: boolean;
  captureAvailable: boolean;
  figureSource?: string;
  effort?: string;
  efforts: string[];
}
export interface ComposerView {
  element: () => HTMLElement;
  setHint: (hints: ReferenceHint[]) => void;
  setContext: (context: ComposerContext) => void;
  setImages: (images: ChatImage[]) => void;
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
  container: HTMLElement;
  read: () => { key: string; hasTurns: boolean; showPoem: boolean; poem?: Poem; pending: boolean; revision: number; clicked: boolean } | undefined;
  next: (manual: boolean) => void;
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
export type ToolDetails =
  | string
  | { kind: 'reasoning'; text: string }
  | { kind: 'grep'; params: string[]; results: string }
  | { kind: 'answers'; answers: Answer[] }
  | { kind: 'image'; src: string; open: () => void }
  | { kind: 'error'; message: string };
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
  hasArticle: boolean;
  translationVisible: boolean;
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

export interface ImageStripData extends WindowServices {
  images: ChatImage[];
  remove: (index: number) => void;
  open: (index: number) => void;
}
export interface ImageViewerData extends Pick<WindowServices, 't'> {
  images: ChatImage[];
  startIndex: number;
  overlay?: boolean;
  skin?: (node: HTMLElement) => void;
  close: () => void;
}

export interface ModelSelectorBridge {
  read: () => { name: string; icon: string; version: string; variants: string[]; types: string[] };
  list: () => { providerId: string; provider: string; id: string; name: string; selected: boolean; icon: string }[];
  select: (provider: string, id: string) => void;
  add: () => void;
  subscribe: (anchor: HTMLElement, refresh: () => void) => () => void;
}
export interface ReaderToolbarProps extends Pick<WindowServices, 't'> {
  container: HTMLElement;
  model: ModelSelectorBridge;
  commands: { id: string; label: string; icon: string }[];
  expandIcon: string;
  sendIcon: string;
  menuId: string;
  menuItems: DropdownMenuItem[];
  send: (input: string) => void;
  comment: (text: string) => void;
  commentDefault: boolean;
  hasLiveSelection: () => boolean;
}
