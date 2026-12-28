import console from 'node:console';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';
import Mocha from 'mocha';

const UNIT_ROOT = 'test/unit';
const SKIN_CONTRAST_SCRIPT = 'scripts/check-skin-contrast.mjs';
const VALID_SUITES = new Set(['chat', 'reader', 'ui', 'translation', 'llm', 'codex', 'claude-code', 'agy', 'skin-contrast']);

function normalizePath(filePath) {
  return filePath.replaceAll('\\', '/');
}

function walkFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(fullPath));
    else results.push(normalizePath(relative(process.cwd(), fullPath)));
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
  let listOnly = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      showHelp = true;
    } else if (arg === '--list') {
      listOnly = true;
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
    } else if (arg === '--skin-contrast') {
      suites.push('skin-contrast');
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      files.push(...splitList(arg));
    }
  }

  for (const suite of suites) {
    if (!VALID_SUITES.has(suite)) {
      throw new Error(`Unknown unit suite "${suite}". Valid suites: ${[...VALID_SUITES].join(', ')}`);
    }
  }

  return { suites, files, grep, listOnly, showHelp };
}

function matchesAnyPattern(target, patterns) {
  const normalized = target.toLowerCase();
  return patterns.some((pattern) => normalized.includes(pattern.toLowerCase()));
}

function printUsage() {
  console.log(`Usage: node scripts/test-unit.mjs [options] [file-pattern ...]

Runs offline pure-Node unit tests (no Zotero launch, no network).

Options:
  --suite, -s <names>   Comma-separated suites:
                          domains: chat, reader, ui, translation, skin-contrast
                          AI backends: llm, codex, claude-code, agy
  --file, -f <patterns> Filter test files by substring (can repeat or pass positionally)
  --grep, -g <regex>    Filter individual test cases by name pattern
  --list                List matched test files without running them
  --help, -h            Show this help
`);
}

async function runMochaFiles(mochaFiles, grep) {
  if (mochaFiles.length === 0) return 0;

  const { build } = createRequire(import.meta.resolve('zotero-plugin-scaffold'))('esbuild');
  const tempDir = await mkdtemp(join(tmpdir(), 'zaibar-unit-tests-'));
  try {
    await build({
      entryPoints: mochaFiles,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outdir: tempDir,
      outbase: '.',
      logLevel: 'warning',
      plugins: [
        {
          name: 'backend-host-fixture',
          setup(builder) {
            builder.onResolve({ filter: /^(\.\/runtime|\.\.\/agentTools|\.\.\/\.\.\/ui\/hosts\/chat\/chatUI)$/ }, (args) => {
              if (normalizePath(args.importer).endsWith('/codex/backend.ts')) {
                return { path: resolve('test/unit/codex/backend-fixture.ts') };
              }
            });
          },
        },
      ],
    });

    if (typeof globalThis.Zotero === 'undefined') {
      globalThis.Zotero = {
        debug() {},
        Prefs: {
          get() {
            return undefined;
          },
          set() {},
          clear() {},
        },
      };
    }

    const mocha = new Mocha({ timeout: 5000 });
    if (grep) mocha.grep(new RegExp(grep));
    for (const file of mochaFiles) {
      mocha.addFile(join(tempDir, file.replace(/\.ts$/, '.js')));
    }

    return await new Promise((resolveRun) => {
      mocha.run((failures) => resolveRun(failures));
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

function runNodeTestFiles(nodeTestFiles, grep) {
  if (nodeTestFiles.length === 0) return 0;
  const args = ['--test'];
  if (grep) args.push(`--test-name-pattern=${grep}`);
  args.push(...nodeTestFiles);
  const result = spawnSync(process.execPath, args, { stdio: 'inherit' });
  return result.status === 0 ? 0 : 1;
}

function runSkinContrast() {
  try {
    execFileSync(process.execPath, [SKIN_CONTRAST_SCRIPT], { stdio: 'inherit' });
    return 0;
  } catch {
    return 1;
  }
}

async function main() {
  const { suites, files, grep, listOnly, showHelp } = parseArgs(process.argv.slice(2));
  if (showHelp) {
    printUsage();
    return;
  }

  const allUnitFiles = walkFiles(resolve(UNIT_ROOT));
  const allMochaFiles = allUnitFiles.filter((file) => file.endsWith('.test.ts'));
  const allNodeTestFiles = allUnitFiles.filter((file) => file.endsWith('.test.mjs'));

  const hasSuiteFilter = suites.length > 0;
  const hasFileFilter = files.length > 0;
  const suiteDirs = suites.filter((s) => s !== 'skin-contrast').map((s) => `${UNIT_ROOT}/${s}/`);

  const inSuite = (file) => !hasSuiteFilter || suiteDirs.some((prefix) => file.startsWith(prefix));
  const inFileFilter = (file) => !hasFileFilter || matchesAnyPattern(file, files);

  const mochaFiles = allMochaFiles.filter((file) => inSuite(file) && inFileFilter(file));
  const nodeTestFiles = allNodeTestFiles.filter((file) => inSuite(file) && inFileFilter(file));

  const runContrast =
    (!hasSuiteFilter && !hasFileFilter && !grep) ||
    (!hasFileFilter && !grep && suites.includes('ui')) ||
    suites.includes('skin-contrast') ||
    (hasFileFilter && matchesAnyPattern(SKIN_CONTRAST_SCRIPT, files));

  const totalSelected = mochaFiles.length + nodeTestFiles.length + (runContrast ? 1 : 0);
  if (totalSelected === 0) {
    console.error('No unit test targets matched the given filters.');
    process.exitCode = 1;
    return;
  }

  if (listOnly) {
    for (const file of mochaFiles) console.log(file);
    for (const file of nodeTestFiles) console.log(file);
    if (runContrast) console.log(SKIN_CONTRAST_SCRIPT);
    return;
  }

  let failures = 0;
  failures += await runMochaFiles(mochaFiles, grep);
  failures += runNodeTestFiles(nodeTestFiles, grep);
  if (runContrast) failures += runSkinContrast();

  process.exitCode = failures ? 1 : 0;
}

await main();
