// Runs isolated Zotero integration tests in .scaffold/test/{profile,data,resource}
// without terminating any already-open user Zotero instance.
// Default and CI runs execute only offline tests (no external network, no local Codex app required).
import console from 'node:console';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { buildFresh, buildInputs, publishBuild, waitForStartup, watchChanges } from './hot-reload.mjs';

const OFFLINE_SUITES = {
  smoke: 'test/zotero/smoke',
  chat: 'test/zotero/chat',
  ui: 'test/zotero/ui',
  reader: 'test/zotero/reader',
  translation: 'test/zotero/translation',
  runtime: 'test/zotero/runtime',
};

const OPT_IN_SUITES = {
  'local-runtime': 'scripts/zotero-local',
  perf: 'scripts/zotero-perf',
  live: 'scripts/zotero-live',
};

const ALL_SUITES = { ...OFFLINE_SUITES, ...OPT_IN_SUITES };
const TEST_INDEX_HTML = '.scaffold/test/resource/content/index.xhtml';

function normalizePath(filePath) {
  return filePath.replaceAll('\\', '/');
}

function walkTestFiles(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkTestFiles(fullPath));
    else if (/\.(spec|test)\.[jt]s$/.test(entry.name)) {
      results.push(normalizePath(relative(process.cwd(), fullPath)));
    }
  }
  return results.sort();
}

function splitList(value) {
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseArgs(argv) {
  const suites = [];
  const files = [];
  let grep;
  let watch = false;
  let skipBuild = false;
  let abortOnFail = false;
  let timeout;
  let listOnly = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg === '--list') {
      listOnly = true;
    } else if (arg === '--watch' || arg === '-w') {
      watch = true;
    } else if (arg === '--skip-build') {
      skipBuild = true;
    } else if (arg === '--abort-on-fail' || arg === '--bail') {
      abortOnFail = true;
    } else if (arg === '--local-runtime') {
      suites.push('local-runtime');
    } else if (arg === '--perf') {
      suites.push('perf');
    } else if (arg === '--live') {
      suites.push('live');
    } else if (arg === '--suite' || arg === '-s') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --suite');
      suites.push(...splitList(next));
    } else if (arg.startsWith('--suite=')) {
      suites.push(...splitList(arg.slice('--suite='.length)));
    } else if (arg === '--file' || arg === '-f') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --file');
      files.push(...splitList(next));
    } else if (arg.startsWith('--file=')) {
      files.push(...splitList(arg.slice('--file='.length)));
    } else if (arg === '--grep' || arg === '-g') {
      const next = argv[++i];
      if (!next) throw new Error('Missing value for --grep');
      grep = next;
    } else if (arg.startsWith('--grep=')) {
      grep = arg.slice('--grep='.length);
    } else if (arg === '--timeout') {
      const next = argv[++i];
      if (!next || Number.isNaN(Number(next))) throw new Error('Invalid value for --timeout');
      timeout = Number(next);
    } else if (arg.startsWith('--timeout=')) {
      const value = Number(arg.slice('--timeout='.length));
      if (Number.isNaN(value)) throw new Error('Invalid value for --timeout');
      timeout = value;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      files.push(...splitList(arg));
    }
  }

  for (const suite of suites) {
    if (!Object.prototype.hasOwnProperty.call(ALL_SUITES, suite)) {
      throw new Error(`Unknown Zotero suite "${suite}". Valid suites: ${Object.keys(ALL_SUITES).join(', ')}`);
    }
  }

  return { suites: [...new Set(suites)], files, grep, watch, skipBuild, abortOnFail, timeout, listOnly, showHelp };
}

function printUsage() {
  console.log(`Usage: node scripts/test-zotero.mjs [options] [file-pattern ...]

Runs isolated Zotero tests in .scaffold/test without stopping an open Zotero instance.
Default runs execute only offline suites under test/zotero/ (no external network, no local Codex app).

Offline suites (--suite):
  smoke, chat, ui, reader, translation, runtime

Opt-in suites (never run by default or in CI):
  --local-runtime       Requires locally installed ChatGPT/Codex desktop runtime (offline)
  --perf                Streaming performance benchmark (offline, 180s timeout)
  --live                Live ChatGPT subscription test (requires network & login)

Options:
  --suite, -s <names>   Comma-separated suites to run
  --file, -f <patterns> Filter test files by substring (can repeat or pass positionally)
  --grep, -g <regex>    Filter individual Mocha tests by name pattern
  --watch, -w           Keep Zotero running and re-run on file edits
  --skip-build          Skip rebuilding the plugin if .scaffold/build/addon already exists
  --abort-on-fail       Stop on first test failure
  --timeout <ms>        Override Mocha timeout
  --list                List matched test files without launching Zotero
  --help, -h            Show this help
`);
}

function hasTestBuildOutput() {
  const uiBundle = '.scaffold/build/addon/content/scripts/ui.js';
  if (!existsSync('.scaffold/build/addon/manifest.json') || !existsSync(uiBundle)) return false;
  return readFileSync(uiBundle, 'utf8').includes('mountMenu');
}

function xmlSafeJsonString(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

function matchesSelectedUnitScript(unitSrc, selectedFiles) {
  const normalizedUnit = normalizePath(unitSrc)
    .replace(/^units\//, '')
    .replace(/\.js$/, '.ts');
  return selectedFiles.some((selected) => selected === normalizedUnit || selected.endsWith(`/${normalizedUnit}`));
}

async function patchTestHtml({ selectedFiles, filterScripts, grep }) {
  if (!existsSync(TEST_INDEX_HTML)) return;
  let html = await readFile(TEST_INDEX_HTML, 'utf8');

  // Ensure every Zotero test file can run standalone regardless of execution order.
  const addonSetup =
    "if (typeof Zotero !== 'undefined') { if (Zotero.ZAIBar) { window.addon = Zotero.ZAIBar; window.ztoolkit = Zotero.ZAIBar.data.ztoolkit; } }";
  if (!html.includes('window.addon = Zotero.ZAIBar;')) {
    html = html.replace('window.assert = chai.assert;', `window.assert = chai.assert;\n${addonSetup}`);
  }

  if (filterScripts && selectedFiles.length > 0) {
    html = html.replace(/^[ \t]*<script src="(units\/[^"]+)"><\/script>\r?\n?/gm, (match, src) =>
      matchesSelectedUnitScript(src, selectedFiles) ? match : ''
    );
  }

  if (grep && !html.includes('mocha.grep(')) {
    html = html.replace('mocha.run();', `mocha.grep(new RegExp(${xmlSafeJsonString(grep)}));\n      mocha.run();`);
  }

  await writeFile(TEST_INDEX_HTML, html, 'utf8');
}

async function startLoopbackFixtureServer() {
  // Loopback fixtures exercise Zotero's real HTTP transport without external services.
  const attempts = new Map();
  const fixtureServer = createServer((request, response) => {
    const path = request.url;
    const count = (attempts.get(path) ?? 0) + 1;
    attempts.set(path, count);
    response.setHeader('Content-Type', 'application/json');
    if (path === '/stalled' || path === '/cancel' || (path === '/retry' && count === 1)) {
      response.writeHead(200);
      response.flushHeaders();
      response.write('{"message":');
    } else {
      response.end(JSON.stringify({ message: { items: [] }, attempts: count }));
    }
  });
  await new Promise((resolveListen) => fixtureServer.listen(0, '127.0.0.1', resolveListen));
  fixtureServer.unref();
  return fixtureServer;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.showHelp) {
    printUsage();
    return;
  }

  const chosenSuites = options.suites.length > 0 ? options.suites : Object.keys(OFFLINE_SUITES);
  const candidateDirs = chosenSuites.map((name) => ALL_SUITES[name]);
  const hasFileFilter = options.files.length > 0;
  function selectFiles() {
    const files = candidateDirs.flatMap((dir) => walkTestFiles(resolve(dir)));
    return hasFileFilter ? files.filter((file) => options.files.some((pattern) => file.toLowerCase().includes(pattern.toLowerCase()))) : files;
  }
  const selectedFiles = selectFiles();

  if (selectedFiles.length === 0) {
    console.error('No Zotero test files matched the given filters.');
    process.exitCode = 1;
    return;
  }

  if (options.listOnly) {
    for (const file of selectedFiles) console.log(file);
    return;
  }

  const entries = hasFileFilter ? [...new Set(selectedFiles.map((file) => normalizePath(dirname(file))))] : candidateDirs;
  const defaultTimeout = chosenSuites.includes('perf') ? 180000 : chosenSuites.includes('live') ? 90000 : 30000;

  const fixtureServer = await startLoopbackFixtureServer();
  process.env.ZAIBAR_TEST_HTTP_ORIGIN = `http://127.0.0.1:${fixtureServer.address().port}`;
  process.env.ZOTERO_PLUGIN_KILL_COMMAND = process.platform === 'win32' ? 'cmd /c exit 0' : 'true';
  process.env.NODE_ENV = 'test';

  const { Config, Test } = await import('zotero-plugin-scaffold');
  const context = await Config.loadConfig({
    test: {
      watch: options.watch,
      abortOnFail: options.abortOnFail,
      mocha: { timeout: options.timeout ?? defaultTimeout },
      hooks: {
        'test:bundleTests': () => patchTestHtml({ selectedFiles, filterScripts: hasFileFilter, grep: options.grep }),
      },
    },
    server: { startArgs: ['-no-remote'] },
  });
  // Assign entries directly so c12/defu does not concatenate default config entries onto narrowed runs.
  context.test.entries = entries;

  const runner = new Test(context);
  if (options.skipBuild) {
    if (hasTestBuildOutput()) {
      runner.builder.run = async () => {};
    } else {
      console.log('Skipping --skip-build because .scaffold/build/addon does not contain a test-mode build.');
    }
  }

  if (context.test.watch) {
    const tester = '.scaffold/test/resource';
    let dirty = false;
    // --skip-build only applies to startup. A new suite entry or a rename
    // also requires a new esbuild context, not a rebuild of the old entries.
    const changes = await watchChanges(
      [...buildInputs, ...entries],
      async (paths, superseded) => {
        dirty ||= paths.some((path) => !entries.some((dir) => normalizePath(path).startsWith(dir + '/')));
        const files = selectFiles();
        if (!files.length) throw new Error('No matching tests. Watching for changes.');
        if (dirty) await buildFresh('test');
        const bundler = runner.testBundler;
        await bundler.esbuildContext?.dispose();
        await rm(tester + '/content/units', { recursive: true, force: true });
        await bundler.generate();
        await patchTestHtml({ selectedFiles: files, filterScripts: hasFileFilter, grep: options.grep });
        if (superseded()) return;
        if (dirty) {
          await publishBuild('.scaffold/test-next', context.dist);
          await runner.zotero.reloadTemporaryPluginById(context.id);
          await waitForStartup(context.dist);
          dirty = false;
        }
        const result = await runner.zotero.reloadTemporaryPluginBySourceDir(tester);
        if (result.reloadError) throw result.reloadError;
      },
      console.error
    );
    runner.watch = () => changes.start();
  }

  process.on('SIGINT', () => runner.exit('SIGINT'));
  await runner.run();
}

await main();
