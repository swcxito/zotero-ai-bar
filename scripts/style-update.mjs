import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// Compare emitted files, not extensions. Svelte <style> edits can change the
// scoped classes in ui.js. A failed or superseded build may also include
// earlier script edits that aren't in the most recent batch of events.
export async function describeBuild(dist, { resourceRef, buildTime }) {
  const root = join(dist, 'addon');
  const files = await readdir(root, { recursive: true, withFileTypes: true });
  const code = {};
  const styles = {};
  for (const entry of files) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = file.slice(root.length + 1).replaceAll('\\', '/');
    let bytes = await readFile(file);
    if (/\.(js|html|xhtml)$/.test(path)) {
      bytes = bytes.toString().replaceAll(resourceRef, '__resourceRef__').replaceAll(buildTime, '__buildTime__');
    }
    const group = path.startsWith('content/') && path.endsWith('.css') ? styles : code;
    group[path] = createHash('sha256').update(bytes).digest('hex');
  }
  return { code, styles, resourceRef };
}

export function changedStyles(previous, next) {
  if (!previous || Object.keys(previous.code).length !== Object.keys(next.code).length) return null;
  if (Object.keys(previous.code).some((key) => previous.code[key] !== next.code[key])) return null;
  if (Object.keys(previous.styles).some((key) => !(key in next.styles))) return null;
  return Object.keys(next.styles).filter((key) => previous.styles[key] !== next.styles[key]);
}

// Publish only completed CSS files. Don't swap the directory out from under
// the active plugin or install a new bootstrap for a style-only edit.
export async function publishStyles(staged, live, paths, revision) {
  for (const path of paths) {
    const target = join(live, 'addon', path);
    await mkdir(dirname(target), { recursive: true });
    await rename(join(staged, 'addon', path), target);
  }
  await writeFile(join(staged, 'styles'), JSON.stringify({ revision, paths: paths.map((path) => path.slice('content/'.length)) }));
  await rename(join(staged, 'styles'), join(live, 'styles'));
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    for (const status of ['applied', 'rejected']) {
      const file = join(live, 'styles-' + status);
      if (existsSync(file) && (await readFile(file, 'utf8')) === revision) {
        if (status === 'rejected') throw new Error('Could not apply styles. Check the Zotero error console.');
        return;
      }
    }
    await delay(75);
  }
  throw new Error('No response to style update. The running conversation was left intact.');
}
