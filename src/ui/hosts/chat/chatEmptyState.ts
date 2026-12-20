import { chatContentUrl } from '../../../runtime/chatRuntime';
import type { EmptyConfig, Poem } from '../../chat/contract';
import { getPref, setPref } from '../../../utils/prefs';
import type { Session } from '../../../modules/chatManager';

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
interface EmptySession {
  key: string;
  session?: Session;
  refresh: () => void;
}
const views = new Set<EmptySession>();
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
    if (view.key === key) view.refresh();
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

const mounted = new WeakMap<HTMLElement, EmptySession>();

export function createChatEmptyBinding(): {
  props: EmptyConfig;
  bind: (container: HTMLElement, refresh: () => void) => () => void;
} {
  let refreshFn: (() => void) | undefined;
  const binding: EmptySession = { key: '', refresh: () => refreshFn?.() };
  const showPoem = () => isChineseLocale() && getPref('chat.showPoem') === true;
  return {
    props: {
      cursor: chatContentUrl + 'icons/favicon.svg',
      launch: (url) => Zotero.launchURL(url),
      read() {
        const { session, key } = binding;
        if (!session || session.id === '__skin-preview__') return;
        const state = poems.get(key);
        return {
          key,
          hasTurns: !!session.persistedTurns.length,
          showPoem: showPoem(),
          poem: state?.poem,
          pending: !!state?.pending,
          revision: state?.revision ?? 0,
          clicked: !!state?.lastRequestClicked,
        };
      },
      next(manual) {
        if (binding.session && showPoem()) requestPoem(binding.key, manual, binding.session.kind);
      },
    },
    bind(container: HTMLElement, refresh: () => void) {
      refreshFn = refresh;
      views.add(binding);
      mounted.set(container, binding);
      return () => {
        refreshFn = undefined;
        views.delete(binding);
        mounted.delete(container);
      };
    },
  };
}
export function syncChatEmptyState(session: Session, container: HTMLElement) {
  const binding = mounted.get(container);
  if (!binding) return;
  binding.key = session.conversationId || session.id;
  binding.session = session;
  binding.refresh();
}
export function resetChatEmptyState(session: Session) {
  const key = session.conversationId || session.id;
  poems.delete(key);
  notifyViews(key);
}
