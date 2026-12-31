import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { changedStyles, describeBuild, publishStyles } from '../../../scripts/style-update.mjs';
import { publishBuild, watchChanges } from '../../../scripts/hot-reload.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'zaibar-reload-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function until(done) {
  for (let i = 0; i < 200; i++) {
    if (done()) return;
    await delay(25);
  }
  assert.fail('Timed out waiting for the file watcher');
}

test('publishes complete builds, removes deleted assets and restores the previous directory on a failed switch', async (t) => {
  const root = await fixture(t);
  const live = join(root, 'live');
  const next = join(root, 'next');
  await mkdir(next);
  await writeFile(join(next, 'old.svg'), 'old');
  await publishBuild(next, live);
  await assert.rejects(publishBuild(next, live), { code: 'ENOENT' });
  assert.equal(await readFile(join(live, 'old.svg'), 'utf8'), 'old');
  await mkdir(next);
  await writeFile(join(next, 'new.svg'), 'new');
  await publishBuild(next, live);
  assert.equal(existsSync(join(live, 'old.svg')), false);
  assert.equal(await readFile(join(live, 'new.svg'), 'utf8'), 'new');
});

test('watches adds, replacements, renames and deletions, even during startup and a failed rebuild', async (t) => {
  const root = await fixture(t);
  const css = join(root, 'style.css');
  const asset = join(root, 'icon.svg');
  const renamed = join(root, 'renamed.svg');
  const script = join(root, 'entry.ts');
  await writeFile(css, 'before');
  const batches = [];
  const errors = [];
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let superseded;
  const changes = await watchChanges(
    [root],
    async (paths, isSuperseded) => {
      batches.push(paths);
      if (batches.length === 1) {
        superseded = isSuperseded;
        await gate;
        throw new Error('broken build');
      }
    },
    (error) => errors.push(error.message),
    80
  );
  t.after(() => changes.close());
  await writeFile(asset, 'new');
  await delay(450);
  assert.equal(batches.length, 0);
  changes.start();
  await until(() => batches.length === 1);
  assert.ok(batches[0].includes(asset) || batches[0].includes(root));
  await rename(asset, renamed);
  await writeFile(join(root, '.tmp'), 'replacement');
  await rename(join(root, '.tmp'), css);
  await writeFile(script, 'new');
  await until(superseded);
  await delay(250);
  assert.equal(batches.length, 1);
  release();
  await until(() => [asset, renamed, css, script].every((path) => batches.slice(1).flat().includes(path)));
  assert.deepEqual(errors, ['broken build']);
  await rm(renamed);
  await until(() => batches.flat().filter((path) => path === renamed).length >= 2);
});

test('ignores generated stamps but detects scoped Svelte JS, markup and deleted assets', async (t) => {
  const root = await fixture(t);
  const content = join(root, 'addon/content');
  await mkdir(join(content, 'scripts'), { recursive: true });
  const emit = async (stamp, scope, color) => {
    const resourceRef = 'addon-dev-' + stamp;
    const buildTime = 'time-' + stamp;
    await writeFile(join(content, 'preferences.xhtml'), resourceRef + buildTime);
    await writeFile(join(content, 'scripts/ui.js'), resourceRef + scope);
    await writeFile(join(content, 'scripts/ui.css'), scope + '{color:' + color + '}');
    return describeBuild(root, { resourceRef, buildTime });
  };
  await writeFile(join(content, 'icon.svg'), '<svg/>');
  const init = await emit(1, '.scope', 'red');
  assert.equal(changedStyles(undefined, init), null);
  assert.deepEqual(changedStyles(init, await emit(2, '.scope', 'red')), []);
  const edited = await emit(3, '.scope', 'blue');
  assert.deepEqual(changedStyles(init, edited), ['content/scripts/ui.css']);
  assert.equal(changedStyles(init, await emit(4, '.new-scope', 'blue')), null);
  await writeFile(join(content, 'window.html'), '<body/>');
  assert.equal(changedStyles(init, await emit(5, '.scope', 'blue')), null);
  await rm(join(content, 'window.html'));
  await rm(join(content, 'icon.svg'));
  assert.equal(changedStyles(init, await emit(6, '.scope', 'blue')), null);
});

test('publishes only changed CSS and waits for the matching acknowledgement', async (t) => {
  const root = await fixture(t);
  const live = join(root, 'live');
  const staged = join(root, 'next');
  for (const dir of [live, staged]) {
    await mkdir(join(dir, 'addon/content'), { recursive: true });
    for (const file of ['app.css', 'ui.css', 'ui.js']) await writeFile(join(dir, 'addon/content', file), dir);
  }
  await writeFile(join(live, 'styles-applied'), 'old');
  let done = false;
  const update = publishStyles(staged, live, ['content/app.css'], 'new').then(() => {
    done = true;
  });
  await until(() => existsSync(join(live, 'styles')));
  const read = (path) => readFile(join(live, path), 'utf8');
  assert.deepEqual(JSON.parse(await read('styles')), { revision: 'new', paths: ['app.css'] });
  assert.equal(await read('addon/content/app.css'), staged);
  assert.equal(await read('addon/content/ui.css'), live);
  assert.equal(await read('addon/content/ui.js'), live);
  assert.equal(done, false);
  await writeFile(join(live, 'styles-applied'), 'new');
  await update;
});
