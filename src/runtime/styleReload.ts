import { uiContentUrl } from '../utils/contentUrl';
import { isConnectedNode, isUsableNode } from '../utils/domLife';

const documents = new Set<WeakRef<Document>>();
const known = new WeakSet<Document>();
const versions = new Map<string, string>();
let timer: ReturnType<typeof setTimeout> | undefined;
let stopped = true;

export function styleUrl(href: string): string {
  return versions.get(href) ?? href;
}

function links(root: Document | ShadowRoot) {
  return Array.from(root.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')).filter((link) => link.href.startsWith(uiContentUrl));
}

// A newly opened window can still have Gecko's cached copy of the original
// <link> from its HTML. Dynamically mounted shadow roots use styleUrl directly.
export function trackStyleDocument(doc: Document) {
  if (known.has(doc)) return;
  known.add(doc);
  documents.add(new WeakRef(doc));
  if (versions.size) syncNewLinks(doc);
}

function syncNewLinks(root: Document | ShadowRoot) {
  for (const link of links(root)) {
    const url = versions.get(link.href.split('?zaibar-css=')[0]);
    if (url && link.href !== url) link.href = url;
  }
}

function collectRoots() {
  const roots: (Document | ShadowRoot)[] = [];
  for (const ref of documents) {
    const doc = ref.deref();
    if (!doc || !isUsableNode(doc) || !doc.defaultView || doc.defaultView.closed) {
      documents.delete(ref);
      continue;
    }
    roots.push(doc);
    for (const host of doc.querySelectorAll('.zaibar-sidebar-chat-root, #zaibar-sidepane-shared-input')) {
      if (host.shadowRoot) roots.push(host.shadowRoot);
    }
  }
  return roots;
}

function preload(old: HTMLLinkElement, next: HTMLLinkElement) {
  return new Promise<void>((resolve, reject) => {
    const win = old.ownerDocument.defaultView!;
    const timeout = win.setTimeout(() => finish(false), 5000);
    const onClose = () => finish(true);
    function finish(ok: boolean) {
      win.clearTimeout(timeout);
      win.removeEventListener('pagehide', onClose);
      next.removeEventListener('load', onLoad);
      next.removeEventListener('error', onError);
      if (ok || !isConnectedNode(old)) resolve();
      else reject(new Error('Could not load ' + next.href));
    }
    const onLoad = () => finish(true);
    const onError = () => finish(false);
    win.addEventListener('pagehide', onClose);
    next.addEventListener('load', onLoad);
    next.addEventListener('error', onError);
    old.after(next);
  });
}

// Stage inactive links beside their originals. Changing href in place can
// briefly collapse a scroll container while Gecko loads the replacement.
export async function refreshStyles(roots: (Document | ShadowRoot)[], updates: ReadonlyMap<string, string>) {
  const pending = [];
  for (const old of roots.flatMap(links)) {
    const url = updates.get(old.href.split('?zaibar-css=')[0]);
    if (!url || url === old.href) continue;
    const next = old.cloneNode(false) as HTMLLinkElement;
    next.media = 'not all';
    next.href = url;
    pending.push({ old, next });
  }
  if (!pending.length) return;
  try {
    await Promise.all(pending.map(({ old, next }) => preload(old, next)));
  } catch (error) {
    for (const { next } of pending) if (isConnectedNode(next)) next.remove();
    throw error;
  }

  // Snapshot after loading so typing, scrolling and streamed messages during
  // the build stay untouched. Keep a bottom-pinned conversation pinned.
  const positions = roots.filter(isUsableNode).flatMap((root) =>
    Array.from(root.querySelectorAll<HTMLElement>('.message-container')).map((el) => ({
      el,
      top: el.scrollTop,
      left: el.scrollLeft,
      bottom: el.scrollHeight > el.clientHeight && el.scrollHeight - el.clientHeight - el.scrollTop <= 1,
    }))
  );
  for (const { old, next } of pending) {
    if (!isConnectedNode(next)) continue;
    if (!isConnectedNode(old)) {
      next.remove();
      continue;
    }
    next.media = old.media;
    old.remove();
  }
  for (const { el, top, left, bottom } of positions) {
    if (el.clientHeight) el.scrollTo({ top: bottom ? el.scrollHeight : top, left, behavior: 'instant' });
  }
}

export function startStyleReload() {
  if (!rootURI.startsWith('file:') || !uiContentUrl.includes('-dev-') || !stopped) return;
  const dir = Services.io.newURI(rootURI).QueryInterface!(Components.interfaces.nsIFileURL).file.parent!.path;
  const request = PathUtils.join(dir, 'styles');
  stopped = false;
  async function poll() {
    try {
      if (await IOUtils.exists(request)) {
        const { revision, paths }: { revision: string; paths: string[] } = JSON.parse(await IOUtils.readUTF8(request));
        await IOUtils.remove(request);
        if (stopped) return;
        try {
          const updates = new Map<string, string>();
          for (const path of paths) updates.set(uiContentUrl + path, uiContentUrl + path + '?zaibar-css=' + revision);
          await refreshStyles(collectRoots(), updates);
          if (stopped) return;
          for (const [href, url] of updates) versions.set(href, url);
          // A new window or session could have opened during preload.
          for (const root of collectRoots()) syncNewLinks(root);
          await IOUtils.writeUTF8(request + '-applied', revision);
        } catch (error) {
          await IOUtils.writeUTF8(request + '-rejected', revision);
          throw error;
        }
      }
    } catch (error) {
      Zotero.logError(error as Error);
    } finally {
      if (!stopped) timer = setTimeout(poll, 200);
    }
  }
  void poll();
}

export function stopStyleReload() {
  stopped = true;
  if (timer) clearTimeout(timer);
  documents.clear();
  versions.clear();
}
