// SPDX-License-Identifier: AGPL-3.0-only
import type { ChatImage } from '../utils/chatImages';
import type { PersistedChatHistoryFile } from './chatHistoryStore';

// Completed turns are immutable. Keep their attachments in local files, outside
// the text history, model context and WebDAV payload. Index names, not pixels.
const files = new Map<string, ChatImage[] | null>();
const directory = () => PathUtils.join(PathUtils.profileDir, addon.data.config.addonRef, 'chat-images');
const filename = /^[a-z0-9-]+_[a-z0-9-]+\.json$/i;

function key(conversationId: string, turnId: string) {
  const name = conversationId + '_' + turnId + '.json';
  return filename.test(name) ? name : '';
}

function attachments(data: unknown): ChatImage[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((image) => {
    if (typeof image?.src !== 'string' || !/^data:image\/(png|jpeg|webp|gif|avif|bmp);base64,/i.test(image.src)) return [];
    return [{ src: image.src, ...(typeof image.caption === 'string' && { caption: image.caption }) }];
  });
}

export function readHistoryImages(conversationId: string, turnId: string): Promise<ChatImage[]> | undefined {
  const name = key(conversationId, turnId);
  const pending = files.get(name);
  if (pending === undefined) return;
  if (pending) return Promise.resolve(pending);
  return IOUtils.readJSON(PathUtils.join(directory(), name))
    .then(attachments)
    .catch((error) => {
      ztoolkit.log('[chatHistory] failed to load attachments', error);
      return [];
    });
}

function imageKeys(history: PersistedChatHistoryFile) {
  return new Set(history.conversations.flatMap((c) => c.turns.map((turn) => key(c.id, turn.id))));
}

export class HistoryImages {
  // A fallback to a backup or an independent store must not sweep files
  // belonging to a different snapshot.
  private readonly managed = new Set<string>();

  async initialize(history: PersistedChatHistoryFile) {
    const dir = directory();
    if (!(await IOUtils.exists(dir))) return;
    const retained = imageKeys(history);
    for (const path of await IOUtils.getChildren(dir)) {
      const name = PathUtils.filename(path);
      if (!retained.has(name)) continue;
      this.managed.add(name);
      if (!files.has(name)) files.set(name, null);
    }
  }

  stage(conversationId: string, turnId: string, images: ChatImage[]) {
    const name = key(conversationId, turnId);
    const valid = attachments(images);
    if (!name || !valid.length) return;
    this.managed.add(name);
    files.set(name, valid);
  }

  async flush(history: PersistedChatHistoryFile) {
    if (!this.managed.size) return;
    const retained = imageKeys(history);
    const dir = directory();
    // Only consider entries that existed at snapshot time. New requests can
    // finish while this write is awaiting I/O and belong to the next snapshot.
    const removed: string[] = [];
    for (const name of [...this.managed]) {
      const images = files.get(name);
      if (!retained.has(name)) {
        removed.push(name);
        continue;
      }
      if (!images) continue;
      const path = PathUtils.join(dir, name);
      try {
        await IOUtils.makeDirectory(dir, { ignoreExisting: true });
        await IOUtils.writeJSON(path, images, { tmpPath: path + '.tmp', flush: true });
        files.set(name, null);
      } catch (error) {
        ztoolkit.log('[chatHistory] failed to persist attachments', error);
      }
    }
    // Never unlink the old attachments before the new history is durable.
    return async () => {
      for (const name of removed) {
        try {
          await IOUtils.remove(PathUtils.join(dir, name), { ignoreAbsent: true });
          this.managed.delete(name);
          files.delete(name);
        } catch (error) {
          ztoolkit.log('[chatHistory] failed to remove attachments', error);
        }
      }
    };
  }
}
