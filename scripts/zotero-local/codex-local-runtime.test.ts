import { assert } from 'chai';
import { codexRuntime, codexDirectory } from '../../src/modules/codex/runtime';

// Opt-in offline integration test requiring a locally installed ChatGPT/Codex desktop runtime.
describe('Codex local desktop runtime in isolated Zotero', function () {
  before(function () {
    assert.include(PathUtils.profileDir.replace(/\\/g, '/'), '/.scaffold/test/profile');
    (globalThis as any).addon = (Zotero as any).ZAIBar;
    (globalThis as any).ztoolkit = (Zotero as any).ZAIBar.data.ztoolkit;
  });

  after(async function () {
    await codexRuntime.stop();
  });

  it('detects the installed native runtime through Gecko Subprocess', async function () {
    const result = await codexRuntime.detect();
    assert.isDefined(result, `${codexRuntime.status}: ${codexRuntime.diagnostics.join('; ')}`);
    assert.equal(result!.source, 'desktop');
    assert.include(codexDirectory(), PathUtils.profileDir);
  });

  it('initializes the app-server over stdio without a shared login', async function () {
    const rpc = await codexRuntime.connect();
    const account = await rpc.request('account/read', { refreshToken: false });
    assert.isNull(account.account);
    assert.include(codexRuntime.status, '尚未登录');
  });
});
