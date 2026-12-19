import { getChatUI, chatContentUrl } from './chatRuntime';
import type { ChatUI, Poem } from '../ui/chat/contract';
import { getString } from '../utils/locale';
import { getPref, setPref } from '../utils/prefs';
import type { Session } from '../modules/chatManager';

interface PoemState {
  poem?: Poem;
  attempted: boolean;
  lastRequestClicked: boolean;
  revision: number;
  pending?: Promise<void>;
}

class PoemApiError extends Error {
  constructor(
    message: string,
    readonly code?: number
  ) {
    super(message);
  }
}

const poems = new Map<string, PoemState>();
const views = new Set<ChatEmptyState>();
const MAX_CACHED_CONVERSATIONS = 64;
const MAX_TODAY_REQUESTS = 5;
const REQUEST_GAP_MS = 650;
const REQUEST_TIMEOUT_MS = 5000;
// Count first loads and manual refreshes across global-assistant conversations in this plugin session.
let todayRequests = 0;
let nextRequestAt = 0;
let tokenRequest: Promise<string> | undefined;

function isChineseLocale(): boolean {
  return (Zotero.locale || '').toLowerCase().startsWith('zh');
}

function trimmed(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function getPoemState(key: string): PoemState {
  let state = poems.get(key);
  if (!state) {
    state = { attempted: false, lastRequestClicked: false, revision: 0 };
    poems.set(key, state);
    if (poems.size > MAX_CACHED_CONVERSATIONS) poems.delete(poems.keys().next().value!);
  }
  return state;
}

async function waitForRequestSlot(): Promise<void> {
  const now = Date.now();
  const scheduledAt = Math.max(now, nextRequestAt);
  nextRequestAt = scheduledAt + REQUEST_GAP_MS;
  if (scheduledAt > now) await new Promise<void>((resolve) => setTimeout(resolve, scheduledAt - now));
}

function parseJinrishici(result: unknown): Poem | undefined {
  if (!result || typeof result !== 'object') return undefined;
  const response = result as Record<string, unknown>;
  if (response.status !== 'success' || !response.data || typeof response.data !== 'object') return undefined;
  const data = response.data as Record<string, unknown>;
  const text = trimmed(data.content, 240);
  if (!text) return undefined;
  const origin = data.origin && typeof data.origin === 'object' ? (data.origin as Record<string, unknown>) : {};
  const dynasty = trimmed(origin.dynasty, 24);
  const author = trimmed(origin.author, 60);
  const title = trimmed(origin.title, 80);
  const byline = [dynasty, author].filter(Boolean).join(' · ');
  return { text, attribution: `${byline}${title ? `「${title}」` : ''}` || '今日诗词' };
}

async function requestJson(url: string, headers?: Record<string, string>): Promise<unknown> {
  const response = await Zotero.HTTP.request('GET', url, {
    headers,
    timeout: REQUEST_TIMEOUT_MS,
    errorDelayIntervals: [],
    successCodes: false,
  });
  const data = JSON.parse(response.responseText) as unknown;
  if (response.status < 200 || response.status >= 300) {
    const error = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    throw new PoemApiError(trimmed(error.errMessage, 160) || `HTTP ${response.status}`, Number(error.errCode) || undefined);
  }
  return data;
}

async function getTodayToken(): Promise<string> {
  const saved = trimmed(getPref('poem.token'), 256);
  if (saved) return saved;
  if (!tokenRequest) {
    tokenRequest = (async () => {
      const tokenResponse = (await requestJson('https://v2.jinrishici.com/token')) as Record<string, unknown>;
      const token = trimmed(tokenResponse.data, 256);
      if (tokenResponse.status !== 'success' || !token) throw new Error('今日诗词未签发 Token');
      setPref('poem.token', token);
      return token;
    })().finally(() => {
      tokenRequest = undefined;
    });
  }
  return tokenRequest;
}

async function loadTodaySentence(token: string): Promise<Poem> {
  const result = (await requestJson('https://v2.jinrishici.com/sentence', { 'X-User-Token': token })) as Record<string, unknown>;
  if (result.status !== 'success') {
    throw new PoemApiError(trimmed(result.errMessage, 160) || '今日诗词返回错误', Number(result.errCode) || undefined);
  }
  if (trimmed(result.token, 256) !== token) throw new Error('今日诗词返回的 Token 与本地保存值不一致');
  const poem = parseJinrishici(result);
  if (!poem) throw new Error('今日诗词未返回有效诗句');
  return poem;
}

async function loadTodayPoem(): Promise<Poem> {
  const token = await getTodayToken();
  try {
    return await loadTodaySentence(token);
  } catch (error) {
    if (!(error instanceof PoemApiError) || error.code !== 2002) throw error;
    setPref('poem.token', '');
    return loadTodaySentence(await getTodayToken());
  }
}

async function loadLegacyJinrishiciPoem(): Promise<Poem> {
  const data = (await requestJson('https://v1.jinrishici.com/all.json')) as Record<string, unknown>;
  const text = trimmed(data.content, 240);
  if (!text) throw new Error('旧版今日诗词未返回有效诗句');
  const author = trimmed(data.author, 60);
  const title = trimmed(data.origin, 80);
  return { text, attribution: `${author}${title ? `「${title}」` : ''}` || '今日诗词' };
}

async function loadHitokotoPoem(): Promise<Poem> {
  const data = (await requestJson('https://v1.hitokoto.cn/?c=i&encode=json&max_length=40')) as Record<string, unknown>;
  const text = trimmed(data.hitokoto, 240);
  if (!text || (data.type && data.type !== 'i')) throw new Error('一言接口未返回诗词');
  const author = trimmed(data.from_who, 60);
  const source = trimmed(data.from, 80);
  const uuid = trimmed(data.uuid, 64);
  const attribution = `${author}${source ? `「${source}」` : ''}` || '一言';
  const sourceUrl = /^[0-9a-f-]{8,64}$/i.test(uuid) ? `https://hitokoto.cn/?uuid=${encodeURIComponent(uuid)}` : undefined;
  return { text, attribution, sourceUrl };
}

function notifyViews(key: string): void {
  for (const view of views) {
    if (view.key === key) view.render();
  }
}

function storePoem(state: PoemState, poem: Poem): void {
  if (state.poem?.text !== poem.text) state.revision++;
  state.poem = poem;
}

function requestPoem(key: string, clicked: boolean, kind: Session['kind']): void {
  const state = getPoemState(key);
  if (state.pending) return;
  if (!clicked && state.attempted) {
    return;
  }
  state.attempted = true;
  state.lastRequestClicked = clicked;
  state.pending = (async () => {
    if (kind === 'global-agent' && todayRequests < MAX_TODAY_REQUESTS) {
      todayRequests++;
      try {
        await waitForRequestSlot();
        storePoem(state, await loadTodayPoem());
        return;
      } catch (error) {
        Zotero.debug(`[zaibar-poem] 今日诗词请求失败: ${String(error)}`);
      }
    }
    try {
      await waitForRequestSlot();
      storePoem(state, await loadLegacyJinrishiciPoem());
      return;
    } catch (error) {
      Zotero.debug(`[zaibar-poem] 旧版今日诗词请求失败: ${String(error)}`);
    }
    try {
      await waitForRequestSlot();
      storePoem(state, await loadHitokotoPoem());
    } catch (error) {
      Zotero.debug(`[zaibar-poem] 一言备用接口请求失败: ${String(error)}`);
      // Keep the previous poem; the first-load view remains a retry icon.
    }
  })().finally(() => {
    state.pending = undefined;
    notifyViews(key);
  });
  notifyViews(key);
}

class ChatEmptyState {
  readonly keyForContainer: HTMLElement;
  key = '';
  private session?: Session;
  private readonly root: HTMLDivElement;
  private readonly view: ReturnType<ChatUI['mountEmpty']>;
  private readonly observer?: MutationObserver;
  private seenRevision = 0;
  private switched = false;

  constructor(doc: Document, container: HTMLElement, shell: HTMLElement) {
    this.keyForContainer = container;
    this.root = doc.createElement('div');
    this.root.className = 'chat-empty-state';
    this.root.hidden = true;
    this.view = getChatUI(doc).mountEmpty(this.root, {
      t: getString,
      cursor: chatContentUrl + 'icons/favicon.svg',
      launch: (url) => Zotero.launchURL(url),
      next: () => {
        if (this.session && this.shouldShowPoem()) requestPoem(this.key, true, this.session.kind);
      },
    });
    shell.appendChild(this.root);
    this.observer = new doc.defaultView!.MutationObserver(() => this.updateVisibility());
    this.observer.observe(container, { childList: true });
    views.add(this);
  }

  setSession(session: Session): void {
    const nextKey = session.conversationId || session.id;
    this.switched ||= this.key !== nextKey;
    const revision = poems.get(nextKey)?.revision ?? 0;
    if (this.key !== nextKey || revision < this.seenRevision) this.seenRevision = revision;
    this.session = session;
    this.key = nextKey;
    this.updateVisibility();
  }

  private shouldShowPoem(): boolean {
    return !!this.session && isChineseLocale() && getPref('chat.showPoem') === true;
  }

  private updateVisibility(): void {
    const session = this.session;
    const visible = !!session && session.id !== '__skin-preview__' && !session.persistedTurns.length && !this.keyForContainer.childNodes.length;
    this.root.hidden = !visible;
    if (!visible) {
      this.view.update(undefined, { showPoem: false, pending: false, animate: false, bounce: false, reset: true });
      return;
    }
    this.render();
    if (session && this.shouldShowPoem()) requestPoem(this.key, false, session.kind);
  }

  render() {
    if (this.root.hidden) return;
    const showPoem = this.shouldShowPoem();
    const state = showPoem ? getPoemState(this.key) : undefined;
    const animate = !!state && state.revision > this.seenRevision;
    if (state) this.seenRevision = state.revision;
    this.view.update(state?.poem, { showPoem, pending: !!state?.pending, animate, bounce: !!state?.lastRequestClicked, reset: this.switched });
    this.switched = false;
  }

  dispose(): void {
    this.observer?.disconnect();
    views.delete(this);
    this.view.destroy();
    this.root.remove();
  }
}

const mounted = new WeakMap<HTMLElement, ChatEmptyState>();

export function mountChatEmptyState(doc: Document, container: HTMLElement, shell: HTMLElement): () => void {
  const view = new ChatEmptyState(doc, container, shell);
  mounted.set(container, view);
  return () => {
    mounted.delete(container);
    view.dispose();
  };
}

export function syncChatEmptyState(session: Session, container: HTMLElement): void {
  mounted.get(container)?.setSession(session);
}

/** Reset the empty view and discard any cached poem for the cleared conversation. */
export function resetChatEmptyState(session: Session): void {
  const key = session.conversationId || session.id;
  poems.delete(key);
  for (const view of views) {
    if (view.key === key) view.setSession(session);
  }
}
