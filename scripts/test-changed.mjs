// Selects and runs only offline tests impacted by current git changes.
import console from 'node:console';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve } from 'node:path';
import process from 'node:process';

const SKIN_CONTRAST_SCRIPT = 'scripts/check-skin-contrast.mjs';

const ASSET_RULES = [
  {
    match: (file) => file.startsWith('src/modules/claudeCode/'),
    unit: ['test/unit/claude-code/claude-code.test.mjs'],
  },
  {
    match: (file) => file.startsWith('src/modules/agy/'),
    unit: ['test/unit/agy/agy.test.mjs'],
  },
  {
    match: (file) => file.startsWith('src/styles/skins/') || file === SKIN_CONTRAST_SCRIPT,
    unit: [SKIN_CONTRAST_SCRIPT],
    zotero: [
      'test/zotero/ui/chatSkin.test.ts',
      'test/zotero/ui/preferences.test.ts',
      'test/zotero/ui/shared-ui.test.ts',
      'test/zotero/chat/svelte-chat.test.ts',
    ],
  },
  {
    match: (file) => file.startsWith('src/styles/'),
    zotero: ['test/zotero/ui/chatSkin.test.ts', 'test/zotero/ui/shared-ui.test.ts', 'test/zotero/chat/svelte-chat.test.ts'],
  },
  {
    match: (file) => file.startsWith('src/ui/chat/'),
    zotero: [
      'test/zotero/chat/svelte-chat.test.ts',
      'test/zotero/chat/transcript.test.ts',
      'test/zotero/ui/shared-ui.test.ts',
      'test/zotero/reader/pdf-figures.test.ts',
    ],
  },
  {
    match: (file) => file.startsWith('src/ui/modelDialog/'),
    zotero: ['test/zotero/ui/model-dialog.test.ts', 'test/zotero/runtime/codex-smoke.test.ts'],
  },
  {
    match: (file) => file.startsWith('src/ui/preferences/'),
    zotero: ['test/zotero/ui/preferences.test.ts'],
  },
  {
    match: (file) => file.startsWith('src/ui/promptEditor/'),
    zotero: ['test/zotero/ui/prompt-editor.test.ts'],
  },
  {
    match: (file) => file.startsWith('src/ui/shared/'),
    zotero: ['test/zotero/ui/shared-ui.test.ts', 'test/zotero/ui/icon-view.test.ts', 'test/zotero/chat/svelte-chat.test.ts'],
  },
  {
    match: (file) => file === 'src/ui/index.ts' || file === 'src/ui/development.ts',
    zotero: ['test/zotero/chat/', 'test/zotero/ui/'],
  },
  {
    match: (file) => file === 'src/modules/pdfFigures.ts' || file === 'src/utils/pdfFigures.ts',
    unit: ['test/unit/reader/pdfFigures.test.ts'],
    zotero: ['test/zotero/reader/pdf-figures.test.ts'],
  },
  {
    match: (file) => file === 'addon/prefs.js' || file.startsWith('addon/locale/'),
    zotero: ['test/zotero/smoke/startup.test.ts', 'test/zotero/ui/preferences.test.ts'],
  },
  {
    match: (file) =>
      file === 'addon/manifest.json' ||
      file === 'addon/bootstrap.js' ||
      file === 'src/index.ts' ||
      file === 'src/hooks.ts' ||
      file === 'src/addon.ts' ||
      file === 'zotero-plugin.config.ts',
    zotero: ['test/zotero/smoke/startup.test.ts'],
  },
];

function normalizePath(filePath) {
  return filePath.replaceAll('\\', '/');
}

function walkFiles(dir, predicate) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...walkFiles(fullPath, predicate));
    else {
      const rel = normalizePath(relative(process.cwd(), fullPath));
      if (predicate(rel)) results.push(rel);
    }
  }
  return results.sort();
}

function parseArgs(argv) {
  let base;
  let dryRun = false;
  let unitOnly = false;
  let zoteroOnly = false;
  let skipBuild = false;
  let showHelp = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') showHelp = true;
    else if (arg === '--dry-run' || arg === '--list') dryRun = true;
    else if (arg === '--unit-only') unitOnly = true;
    else if (arg === '--zotero-only') zoteroOnly = true;
    else if (arg === '--skip-build') skipBuild = true;
    else if (arg === '--base') {
      base = argv[++i];
      if (!base) throw new Error('Missing value for --base');
    } else if (arg.startsWith('--base=')) {
      base = arg.slice('--base='.length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { base, dryRun, unitOnly, zoteroOnly, skipBuild, showHelp };
}

function printUsage() {
  console.log(`Usage: node scripts/test-changed.mjs [options]

Detects modified files via git and runs only impacted offline unit and Zotero tests.

Options:
  --base <ref>    Compare against a git ref (e.g. main) in addition to working tree edits
  --unit-only     Run only impacted pure-Node unit tests
  --zotero-only   Run only impacted Zotero integration tests
  --skip-build    Pass --skip-build to the Zotero runner when build output already exists
  --dry-run       Print impacted test files without running them
  --help, -h      Show this help
`);
}

function getChangedFiles(base) {
  const files = new Set();
  const addLines = (output) => {
    for (const line of output.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) files.add(normalizePath(trimmed));
    }
  };
  if (base) {
    addLines(execFileSync('git', ['diff', '--name-only', `${base}...HEAD`], { encoding: 'utf8' }));
  }
  addLines(execFileSync('git', ['diff', '--name-only', 'HEAD'], { encoding: 'utf8' }));
  addLines(execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' }));
  return [...files].sort();
}

async function mapImpactedByMetafile(entryPoints, changedSet, { platform, extraPlugins = [] }) {
  if (entryPoints.length === 0) return [];
  const { build } = createRequire(import.meta.resolve('zotero-plugin-scaffold'))('esbuild');
  const result = await build({
    entryPoints,
    bundle: true,
    write: false,
    metafile: true,
    platform,
    target: platform === 'browser' ? 'firefox115' : undefined,
    external: platform === 'browser' ? ['chrome://*'] : undefined,
    outdir: '.scaffold/tmp-impact',
    outbase: '.',
    logLevel: 'silent',
    plugins: extraPlugins,
  });

  const impacted = new Set();
  for (const outputInfo of Object.values(result.metafile.outputs)) {
    const entry = outputInfo.entryPoint ? normalizePath(outputInfo.entryPoint) : undefined;
    if (!entry) continue;
    for (const input of Object.keys(outputInfo.inputs)) {
      if (changedSet.has(normalizePath(input))) {
        impacted.add(entry);
        break;
      }
    }
  }
  return [...impacted].sort();
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.showHelp) {
    printUsage();
    return;
  }

  const changedFiles = getChangedFiles(options.base);
  if (changedFiles.length === 0) {
    console.log('No changed files detected.');
    return;
  }

  const existingChanged = changedFiles.filter((file) => existsSync(file));
  const changedSet = new Set(changedFiles);

  const allUnitTs = walkFiles(resolve('test/unit'), (f) => f.endsWith('.test.ts'));
  const allUnitMjs = walkFiles(resolve('test/unit'), (f) => f.endsWith('.test.mjs'));
  const allZoteroTs = walkFiles(resolve('test/zotero'), (f) => /\.(spec|test)\.[jt]s$/.test(f));

  const unitTargets = new Set();
  const zoteroTargets = new Set();

  for (const file of existingChanged) {
    if (allUnitTs.includes(file) || allUnitMjs.includes(file)) unitTargets.add(file);
    if (allZoteroTs.includes(file)) zoteroTargets.add(file);
  }

  const backendFixturePlugin = {
    name: 'backend-host-fixture',
    setup(builder) {
      builder.onResolve({ filter: /^(\.\/runtime|\.\.\/agentTools|\.\.\/\.\.\/ui\/hosts\/chat\/chatUI)$/ }, (args) => {
        if (normalizePath(args.importer).endsWith('/codex/backend.ts')) {
          return { path: resolve('test/unit/codex/backend-fixture.ts') };
        }
      });
    },
  };

  if (!options.zoteroOnly) {
    const metaUnit = await mapImpactedByMetafile(allUnitTs, changedSet, { platform: 'node', extraPlugins: [backendFixturePlugin] });
    for (const target of metaUnit) unitTargets.add(target);
  }

  if (!options.unitOnly) {
    const metaZotero = await mapImpactedByMetafile(allZoteroTs, changedSet, { platform: 'browser' });
    for (const target of metaZotero) zoteroTargets.add(target);
  }

  for (const file of changedFiles) {
    for (const rule of ASSET_RULES) {
      if (!rule.match(file)) continue;
      for (const target of rule.unit ?? []) unitTargets.add(target);
      for (const target of rule.zotero ?? []) {
        if (target.endsWith('/')) {
          for (const candidate of allZoteroTs) {
            if (candidate.startsWith(target)) zoteroTargets.add(candidate);
          }
        } else {
          zoteroTargets.add(target);
        }
      }
    }
  }

  const selectedUnit = options.zoteroOnly ? [] : [...unitTargets].sort();
  const selectedZotero = options.unitOnly ? [] : [...zoteroTargets].sort();

  console.log(`Changed files (${changedFiles.length}): ${changedFiles.join(', ')}`);
  console.log(`Impacted unit targets (${selectedUnit.length}): ${selectedUnit.join(', ') || '(none)'}`);
  console.log(`Impacted Zotero targets (${selectedZotero.length}): ${selectedZotero.join(', ') || '(none)'}`);

  if (options.dryRun) return;

  if (selectedUnit.length === 0 && selectedZotero.length === 0) {
    console.log('No impacted offline tests to run.');
    return;
  }

  if (selectedUnit.length > 0) {
    const res = spawnSync(process.execPath, ['scripts/test-unit.mjs', '--file', selectedUnit.join(',')], { stdio: 'inherit' });
    if (res.status !== 0) {
      process.exitCode = res.status ?? 1;
      return;
    }
  }

  if (selectedZotero.length > 0) {
    const onlyZoteroTestEdits = changedFiles.every((file) => file.startsWith('test/'));
    const zoteroArgs = ['scripts/test-zotero.mjs', '--file', selectedZotero.join(',')];
    if ((options.skipBuild || onlyZoteroTestEdits) && existsSync('.scaffold/build/addon/manifest.json')) {
      zoteroArgs.push('--skip-build');
    }
    const res = spawnSync(process.execPath, zoteroArgs, { stdio: 'inherit' });
    if (res.status !== 0) {
      process.exitCode = res.status ?? 1;
    }
  }
}

await main();
