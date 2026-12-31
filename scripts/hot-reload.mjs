import console from 'node:console';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { watch } from 'chokidar';

export const buildInputs = [
  'src',
  'addon',
  'package.json',
  'pnpm-lock.yaml',
  'tsconfig.json',
  'tailwind.config.js',
  'zotero-plugin.config.ts',
  'scripts/svelte-plugin.ts',
  'scripts/postcss-plugin.ts',
];

// Start listening before the first build. Keep the whole batch (a .ts event
// must never mask an asset deletion), including edits made during a reload.
export async function watchChanges(inputs, run, onError, debounceMs = 150) {
  let watcher;
  let listening = false;
  let closed = false;
  let pending = new Set();
  let running = false;
  let timer;
  let enabled = false;

  function schedule() {
    if (!enabled || running || !pending.size) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      running = true;
      const changed = [...pending];
      pending = new Set();
      try {
        await run(changed, () => pending.size > 0);
      } catch (error) {
        onError(error);
      } finally {
        running = false;
        schedule();
      }
    }, debounceMs);
  }

  // Native watches can hit the OS descriptor limit or be unavailable on
  // mounted filesystems. Re-scan on fallback to cover the handoff interval.
  function listen(polling, ready) {
    const source = watch(inputs, {
      ignored: /(^|[/\\])\.|~$|\.(swp|tmp)$/,
      ignoreInitial: true,
      atomic: true,
      usePolling: polling,
      interval: 250,
    });
    watcher = source;
    source.on('all', (_event, path) => {
      pending.add(path);
      schedule();
    });
    source.on('error', (error) => {
      if (source !== watcher || closed) return;
      if (polling || !['EMFILE', 'ENOSPC', 'EPERM', 'ENOSYS'].includes(error.code)) return onError(error);
      console.warn(`Native file watching unavailable (${error.code}). Switching to polling.`);
      void source.close();
      listen(true, ready);
    });
    source.once('ready', () => {
      if (source !== watcher || closed) return;
      if (polling && listening) {
        for (const path of inputs) pending.add(path);
        schedule();
      }
      listening = true;
      ready();
    });
  }

  await new Promise((resolve) => listen(false, resolve));
  return {
    start({ initialBuild = false } = {}) {
      if (initialBuild) for (const path of inputs) pending.add(path);
      enabled = true;
      schedule();
    },
    close() {
      closed = true;
      enabled = false;
      clearTimeout(timer);
      return watcher.close();
    },
  };
}

// A new process also resets Tailwind's accumulated candidates and the module
// cache for the config, package metadata and build plugins.
export async function buildFresh(mode) {
  const child = spawn(process.execPath, ['scripts/build-watch.mjs'], {
    env: { ...process.env, NODE_ENV: mode },
    stdio: 'inherit',
  });
  const [code] = await once(child, 'close');
  if (code !== 0) throw new Error('Build failed. Keeping the last successful build and watching for fixes.');
}

// Scaffold empties its dist before copying assets. Never point it at files
// that the running Zotero instance may still request.
export async function publishBuild(staged, live) {
  const previous = live + '.previous';
  await rm(previous, { recursive: true, force: true });
  const replacing = existsSync(live);
  if (replacing) await rename(live, previous);
  try {
    await rename(staged, live);
  } catch (error) {
    if (replacing) await rename(previous, live);
    throw error;
  }
}

// The debugger acknowledges reload before Zotero finishes async startup.
export async function waitForStartup(dist) {
  const deadline = Date.now() + 30000;
  while (!existsSync(dist + '/ready')) {
    if (existsSync(dist + '/failed')) throw new Error('Plugin startup failed. Check the Zotero error console.');
    if (Date.now() > deadline) throw new Error('Plugin startup timed out. Check the Zotero error console.');
    await delay(100);
  }
}
