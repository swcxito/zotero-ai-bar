import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Mocha from 'mocha';
import process from 'node:process';

const { build } = createRequire(import.meta.resolve('zotero-plugin-scaffold'))('esbuild');
const directory = await mkdtemp(join(tmpdir(), 'zaibar-codex-tests-'));
await build({
  entryPoints: [
    'scripts/tests/codex.test.ts',
    'scripts/tests/backend.test.ts',
    'scripts/tests/apps.test.ts',
    'scripts/tests/history-persistence.test.ts',
    'test/chatHistoryStore.test.ts',
    'test/streamRenderer.test.ts',
    'test/markdownRenderCache.test.ts',
    'test/attachmentAccess.test.ts',
    'test/sharedInfrastructure.test.ts',
    'test/modelDialogLifecycle.test.ts',
    'test/nativeWebSearch.test.ts',
    'test/subscriptionConnectState.test.ts',
    'test/contextCompaction.test.ts',
    'test/promptCache.test.ts',
    'test/aiSdk7Core.test.ts',
    'test/streamingSvelte.test.ts',
  ],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  outdir: directory,
  outbase: '.',
  logLevel: 'warning',
  plugins: [
    {
      name: 'backend-host-fixture',
      setup(builder) {
        builder.onResolve({ filter: /^(\.\/runtime|\.\.\/agentTools|\.\.\/\.\.\/ui\/hosts\/chat\/chatUI)$/ }, (args) => {
          if (args.importer.replaceAll('\\', '/').endsWith('/codex/backend.ts')) return { path: resolve('scripts/tests/backend-fixture.ts') };
        });
      },
    },
  ],
});
const mocha = new Mocha({ timeout: 5000 });
mocha.addFile(join(directory, 'scripts/tests/codex.test.js'));
mocha.addFile(join(directory, 'scripts/tests/backend.test.js'));
mocha.addFile(join(directory, 'scripts/tests/history-persistence.test.js'));
mocha.addFile(join(directory, 'scripts/tests/apps.test.js'));
mocha.addFile(join(directory, 'test/chatHistoryStore.test.js'));
mocha.addFile(join(directory, 'test/streamRenderer.test.js'));
mocha.addFile(join(directory, 'test/markdownRenderCache.test.js'));
mocha.addFile(join(directory, 'test/attachmentAccess.test.js'));
mocha.addFile(join(directory, 'test/sharedInfrastructure.test.js'));
mocha.addFile(join(directory, 'test/modelDialogLifecycle.test.js'));
mocha.addFile(join(directory, 'test/nativeWebSearch.test.js'));
mocha.addFile(join(directory, 'test/subscriptionConnectState.test.js'));
mocha.addFile(join(directory, 'test/contextCompaction.test.js'));
mocha.addFile(join(directory, 'test/promptCache.test.js'));
mocha.addFile(join(directory, 'test/aiSdk7Core.test.js'));
mocha.addFile(join(directory, 'test/streamingSvelte.test.js'));
// mkdtemp is outside the ESM package, so the generated CommonJS .js files are loadable.
mocha.run((failures) => {
  process.exitCode = failures ? 1 : 0;
});
