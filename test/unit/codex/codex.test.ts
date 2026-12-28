import { assert } from 'chai';
import path from 'node:path';
import { runtimePolicy, policyArguments, contextFingerprint, sanitizeCodexBinding, isCodexVersionSupported } from '../../../src/modules/codex/policy';
import { CodexRpc } from '../../../src/modules/codex/protocol';
import { codexRuntime, discoverCandidates, preferredUserHome } from '../../../src/modules/codex/runtime';
import { askUserSchema } from '../../../src/utils/agentSchemas';

const features = [
  'shell_tool',
  'unified_exec',
  'apps',
  'plugins',
  'view_image',
  'browser_use',
  'computer_use',
  'multi_agent',
  'hooks',
  'image_generation',
  'code_mode',
  'code_mode_host',
]
  .map((name) => `${name} stable true`)
  .join('\n');

describe('Codex components', function () {
  describe('ask_user schema', function () {
    it('accepts Codex-style structured options with controlled free text', function () {
      const parsed = askUserSchema.parse({
        questions: [
          {
            question: 'Choose a scope',
            options: [
              { label: 'Current item', description: 'Only use the open Zotero item.' },
              { label: 'Library', description: 'Search the whole Zotero library.' },
            ],
            isOther: true,
          },
        ],
      });
      assert.equal(parsed.questions[0].options?.[0].label, 'Current item');
      assert.isTrue(parsed.questions[0].isOther);
    });

    it('accepts null options for a free-text-only question', function () {
      const parsed = askUserSchema.parse({
        questions: [{ question: 'What topic should I search?', options: null }],
      });
      assert.isNull(parsed.questions[0].options);
      assert.isTrue(parsed.questions[0].isOther);
    });

    it('rejects legacy string options and too few structured choices', function () {
      assert.throws(() =>
        askUserSchema.parse({
          questions: [{ question: 'Choose', options: ['One', 'Two'], isOther: false }],
        })
      );
      assert.throws(() =>
        askUserSchema.parse({
          questions: [{ question: 'Choose', options: [{ label: 'One', description: 'Only one.' }], isOther: false }],
        })
      );
    });
  });

  describe('Codex platform environment', function () {
    it('prefers USERPROFILE over an unrelated HOME on Windows', function () {
      const environment = {
        HOME: 'C:\\Users\\Example\\AppData\\Roaming\\SPB_Data',
        USERPROFILE: 'C:\\Users\\Example',
      };
      assert.equal(preferredUserHome(environment, true), 'C:\\Users\\Example');
      assert.equal(preferredUserHome(environment, false), 'C:\\Users\\Example\\AppData\\Roaming\\SPB_Data');
    });

    it('keeps the other home variable as a platform fallback', function () {
      assert.equal(preferredUserHome({ HOME: '/Users/example' }, true), '/Users/example');
      assert.equal(preferredUserHome({ USERPROFILE: 'C:\\Users\\Example' }, false), 'C:\\Users\\Example');
    });
  });

  describe('Codex permission policy', function () {
    it('enables only the Code Mode bridge needed by Agent tools', function () {
      const policy = runtimePolicy('codex-cli 0.154.0-alpha.6.2\n', features);
      for (const line of features.split('\n')) {
        const name = line.split(' ')[0];
        assert.strictEqual(policy[`features.${name}`], name === 'code_mode' || name === 'code_mode_host');
      }
      assert.equal(policy.web_search, 'live');
      assert.equal(policy.sandbox_mode, 'read-only');
      assert.equal(policy.cli_auth_credentials_store, 'file');
      const args = policyArguments(policy).join(' ');
      assert.include(args, '--disable shell_tool');
      assert.include(args, '--enable code_mode');
      assert.include(args, '--enable code_mode_host');
      assert.notInclude(args, 'features.');
    });

    it('accepts versions at or above the audited minimum and rejects older versions', function () {
      assert.isTrue(isCodexVersionSupported('codex-cli 0.154.0-alpha.6.2'));
      assert.isTrue(isCodexVersionSupported('codex-cli 0.155.0-alpha.9.2'));
      assert.isTrue(isCodexVersionSupported('codex-cli 0.155.1'));
      assert.isTrue(isCodexVersionSupported('codex-cli 0.160.0'));
      assert.isFalse(isCodexVersionSupported('codex-cli 0.154.0-alpha.6.1'));
      assert.isFalse(isCodexVersionSupported('codex-cli 0.153.9'));
      assert.throws(() => runtimePolicy('codex-cli 0.153.9', features), /最低支持版本/);
    });

    it('fails closed on malformed or incomplete capabilities', function () {
      assert.throws(() => runtimePolicy('codex-cli 0.154.0-alpha.6.2', ''), /不完整/);
      assert.throws(() => runtimePolicy('codex-cli 0.154.0-alpha.6.2', features + '\nINVALID$ stable true'), /格式/);
    });

    it('sanitizes persisted bindings and detects edited histories', function () {
      const value = { threadId: 'thread_1', account: 'user@example.org', model: 'model', mode: 'agent', context: 'abc', token: 'must-not-persist' };
      assert.notProperty(sanitizeCodexBinding(value), 'token');
      assert.isUndefined(sanitizeCodexBinding({ ...value, threadId: '../other' }));
      assert.equal(contextFingerprint(['a']), contextFingerprint(['a']));
      assert.notEqual(contextFingerprint(['a']), contextFingerprint(['b']));
    });
  });

  describe('Codex JSON-RPC transport', function () {
    it('handles split frames, CRLF, notifications and out-of-order responses', async function () {
      const written: any[] = [];
      const rpc = new CodexRpc(async (line) => {
        written.push(JSON.parse(line));
      });
      const first = rpc.request('first');
      const second = rpc.request('second');
      let notified = false;
      rpc.listeners.add((msg) => {
        if (msg.method === 'notice') notified = true;
      });
      rpc.feed('{"id":2,"res');
      rpc.feed('ult":"二"}\r\n{"method":"notice"}\n{"id":1,"result":"一"}\n');
      assert.equal(await first, '一');
      assert.equal(await second, '二');
      assert.isTrue(notified);
      assert.deepEqual(
        written.map((m) => m.id),
        [1, 2]
      );
      rpc.close();
    });

    it('rejects unknown server operations without executing them', async function () {
      const written: any[] = [];
      const rpc = new CodexRpc(async (line) => {
        written.push(JSON.parse(line));
      });
      rpc.feed('{"id":"server-1","method":"item/fileChange/requestApproval","params":{}}\n');
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(written[0].error.code, -32601);
      rpc.close();
    });

    it('returns dynamic tool responses using the server request ID', async function () {
      const written: any[] = [];
      const rpc = new CodexRpc(async (line) => {
        written.push(JSON.parse(line));
      });
      rpc.onRequest = async () => ({ success: true, contentItems: [{ type: 'inputText', text: 'done' }] });
      rpc.feed('{"id":"call-1","method":"item/tool/call","params":{}}\n');
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(written[0].id, 'call-1');
      assert.isTrue(written[0].result.success);
      rpc.close();
    });

    it('rejects pending requests on disconnection and never retries them', async function () {
      let writes = 0;
      const rpc = new CodexRpc(async () => {
        writes++;
      });
      const result = rpc.request('turn/start').catch((error) => error);
      rpc.close();
      assert.instanceOf(await result, Error);
      assert.equal(writes, 1);
    });

    it('times out requests and ignores late responses', async function () {
      const rpc = new CodexRpc(async () => {});
      const error = await rpc.request('slow', {}, 5).catch((error) => error);
      assert.match(error.message, /超时/);
      rpc.feed('{"id":1,"result":{}}\n');
      rpc.close();
    });

    it('closes on malformed JSON without exposing response bodies', async function () {
      const rpc = new CodexRpc(async () => {});
      const result = rpc.request('account/read').catch((error) => error);
      rpc.feed('secret-token-is-not-json\n');
      assert.notInclude((await result).message, 'secret-token');
    });
  });

  describe('automatic runtime refresh on connection', function () {
    const g = globalThis as any;
    const names = ['Zotero', 'ChromeUtils', 'PathUtils', 'Cc', 'Ci', 'Services', 'Components'];
    let originals: any;
    let runtime: any;
    let starts: number;
    let detections: number;
    let kills: number;
    let failLaunch: boolean;
    let serverVersion: string;
    let accountReads: number;
    let delayedAccountRead: Promise<void> | undefined;
    const info = (version: string) => ({ path: '/codex', source: 'desktop', version, policy: {} });

    beforeEach(function () {
      originals = Object.fromEntries(names.map((name) => [name, g[name]]));
      starts = detections = kills = 0;
      failLaunch = false;
      serverVersion = '0.155.0';
      accountReads = 0;
      delayedAccountRead = undefined;
      runtime = new (codexRuntime.constructor as any)();
      runtime.info = info('codex-cli 0.154.0');
      runtime.detect = async () => {
        detections++;
        runtime.info = info('codex-cli 0.155.0');
        return runtime.info;
      };
      const preferences = new Map<string, string>();
      g.Zotero = { Prefs: { get: (key: string) => preferences.get(key), set: (key: string, value: string) => preferences.set(key, value) } };
      g.PathUtils = { join: path.posix.join, profileDir: '/profile' };
      g.Ci = { nsIProtocolProxyService: {} };
      g.Services = { io: { newURI: (url: string) => url } };
      g.Components = { isSuccessCode: () => true };
      g.Cc = {
        '@mozilla.org/network/protocol-proxy-service;1': {
          getService: () => ({
            asyncResolve: (_uri: any, _flags: any, callback: any) => {
              queueMicrotask(() => callback.onProxyAvailable(null, null, null, 0));
              return { cancel() {} };
            },
          }),
        },
      };
      g.ChromeUtils = {
        importESModule: () => ({
          Subprocess: {
            getEnvironment: () => ({}),
            call: async () => {
              starts++;
              if (failLaunch && starts === 1) throw new Error('binary removed by update');
              const queue: string[] = [];
              let read: ((text: string) => void) | undefined;
              let exited: (value: any) => void;
              const exit = new Promise((resolve) => {
                exited = resolve;
              });
              const push = (text: string) => {
                if (read) {
                  const resolve = read;
                  read = undefined;
                  resolve(text);
                } else queue.push(text);
              };
              return {
                stdout: {
                  readString: () =>
                    queue.length
                      ? Promise.resolve(queue.shift())
                      : new Promise((resolve) => {
                          read = resolve;
                        }),
                },
                stderr: { readString: async () => '' },
                stdin: {
                  write: async (text: string) => {
                    const message = JSON.parse(text);
                    if (message.id === undefined) return;
                    const result =
                      message.method === 'initialize'
                        ? { userAgent: `codex_cli_rs/${serverVersion}` }
                        : message.method === 'account/read'
                          ? { account: { type: 'chatgpt', email: 'test@example.com' } }
                          : { data: [{ model: 'test-model' }] };
                    const response = JSON.stringify({ id: message.id, result }) + '\n';
                    if (message.method === 'account/read') {
                      accountReads++;
                      if (delayedAccountRead && accountReads === 1) {
                        push(JSON.stringify({ method: 'account/updated', params: { authMode: 'chatgpt' } }) + '\n' + response);
                        return;
                      }
                      if (accountReads === 2) await delayedAccountRead;
                    }
                    push(response);
                  },
                },
                wait: () => exit,
                kill: async () => {
                  kills++;
                  push('');
                  exited!({ exitCode: 0 });
                },
              };
            },
          },
        }),
      };
    });

    afterEach(async function () {
      await runtime.stop();
      for (const name of names) {
        if (originals[name] === undefined) delete g[name];
        else g[name] = originals[name];
      }
    });

    it('redetects a changed version and shares recovery between concurrent callers', async function () {
      const [first, second] = await Promise.all([runtime.connect(), runtime.connect()]);
      assert.strictEqual(first, second);
      assert.equal(starts, 2);
      assert.equal(detections, 1);
      assert.equal(kills, 1);
      assert.equal(runtime.account.email, 'test@example.com');
      assert.equal(runtime.models[0].model, 'test-model');
    });

    it('waits for the newer account read before falling back from a shared login', async function () {
      serverVersion = '0.154.0';
      let release!: () => void;
      delayedAccountRead = new Promise<void>((resolve) => {
        release = resolve;
      });
      const connecting = runtime.connectAccount();
      void connecting.catch(() => undefined);
      try {
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(accountReads, 2, 'the account notification starts a fresh read');
        assert.equal(starts, 1, 'the shared runtime remains connected while that read is pending');
      } finally {
        release();
        await connecting;
      }
      assert.isTrue(runtime.sharedLogin);
      assert.equal(runtime.accountKey, 'test@example.com');
      assert.equal(starts, 1);
    });

    it('redetects when an update removed the cached binary', async function () {
      failLaunch = true;
      await runtime.connect();
      assert.equal(starts, 2);
      assert.equal(detections, 1);
    });

    it('does not redetect when the cached runtime still matches', async function () {
      serverVersion = '0.154.0';
      await runtime.connect();
      assert.equal(starts, 1);
      assert.equal(detections, 0);
    });

    it('stops after one recovery when the version keeps changing', async function () {
      serverVersion = '0.156.0';
      let failure: any;
      try {
        await runtime.connect();
      } catch (error) {
        failure = error;
      }
      assert.instanceOf(failure, Error);
      assert.equal(starts, 2);
      assert.equal(detections, 1);
      assert.equal(kills, 2);
      assert.isUndefined(runtime.rpc);
    });

    it('does not reconnect if stopped during redetection', async function () {
      runtime.detect = async () => {
        detections++;
        await runtime.stop();
        return info('codex-cli 0.155.0');
      };
      let failure: any;
      try {
        await runtime.connect();
      } catch (error) {
        failure = error;
      }
      assert.instanceOf(failure, Error);
      assert.equal(starts, 1);
      assert.equal(detections, 1);
      assert.isUndefined(runtime.rpc);
    });
  });

  describe('Codex desktop-first runtime discovery (OS adapters)', function () {
    const g = globalThis as any;
    const names = ['Zotero', 'ChromeUtils', 'IOUtils', 'PathUtils', 'Cc', 'Ci'];
    let originals: any;
    let paths: Record<string, string[]>;
    let output: string;
    let system: string;
    let manual: string;
    let environment: Record<string, string>;

    beforeEach(function () {
      originals = Object.fromEntries(names.map((name) => [name, g[name]]));
      paths = {};
      output = '[]';
      system = '/usr/local/bin/codex';
      manual = '';
      environment = { HOME: '/Users/Example User', PATH: '/usr/local/bin', SystemRoot: 'C:\\Windows' };
      g.Zotero = { isMac: true, isWin: false, Prefs: { get: () => manual } };
      g.PathUtils = {
        join: path.posix.join,
        parent: path.posix.dirname,
        filename: path.posix.basename,
        isAbsolute: path.posix.isAbsolute,
        profileDir: '/test-profile',
      };
      g.IOUtils = {
        exists: async (p: string) => p in paths,
        getChildren: async (p: string) => paths[p] || [],
        stat: async () => ({ type: 'directory' }),
        makeDirectory: async () => {},
      };
      g.ChromeUtils = {
        importESModule: () => ({
          Subprocess: {
            getEnvironment: () => environment,
            pathSearch: async () => {
              if (!system) throw new Error('missing');
              return system;
            },
            call: async ({ command }: { command: string }) => {
              if (!system && /(?:^|[\\/])codex(?:\.exe)?$/i.test(command) && !(command in paths)) throw new Error('missing');
              let read = false;
              return {
                stdout: {
                  readString: async () => {
                    if (read) return '';
                    read = true;
                    return output;
                  },
                },
                stderr: { readString: async () => '' },
                wait: async () => ({ exitCode: 0 }),
                kill: async () => {},
              };
            },
          },
        }),
      };
    });

    afterEach(async function () {
      await codexRuntime.stop();
      codexRuntime.info = undefined;
      for (const name of names) {
        if (originals[name] === undefined) delete g[name];
        else g[name] = originals[name];
      }
    });

    it('checks both Mac apps before PATH, including paths containing spaces', async function () {
      const candidates = await discoverCandidates();
      assert.equal(candidates[0].path, '/Applications/Codex.app/Contents/Resources/codex');
      assert.equal(candidates[1].path, '/Applications/ChatGPT.app/Contents/Resources/codex');
      assert.include(candidates[2].path, 'Example User');
      assert.equal(candidates.at(-1)?.source, 'system');
    });

    it('keeps manual selection after desktop and system candidates', async function () {
      manual = '/custom folder/codex';
      assert.equal((await discoverCandidates()).at(-1)?.path, manual);
    });

    it('handles no installation without starting an app-server', async function () {
      system = '';
      const result = await codexRuntime.detect();
      assert.isUndefined(result);
      assert.include(codexRuntime.status, '没有找到');
    });

    it('locates Windows apps from installation metadata before resolving npm CLI shims', async function () {
      g.Zotero.isMac = false;
      g.Zotero.isWin = true;
      g.PathUtils = {
        ...g.PathUtils,
        join: path.win32.join,
        parent: path.win32.dirname,
        filename: path.win32.basename,
        isAbsolute: path.win32.isAbsolute,
      };
      const root = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1';
      output = JSON.stringify([root]);
      const resources = path.win32.join(root, 'resources');
      paths[root] = [resources];
      paths[resources] = [path.win32.join(resources, 'codex.exe')];
      system = 'C:\\Users\\Test User\\AppData\\Roaming\\npm\\codex.cmd';
      const npmRoot = path.win32.join(path.win32.dirname(system), 'node_modules', '@openai');
      paths[npmRoot] = [path.win32.join(npmRoot, 'codex.exe')];
      const candidates = await discoverCandidates();
      assert.deepEqual(
        candidates.map((c) => c.source),
        ['desktop', 'system']
      );
      assert.isTrue(candidates.every((c) => c.path.endsWith('.exe')));
    });

    it('asks for Codex CLI when only the protected Microsoft Store app is available', async function () {
      g.Zotero.isMac = false;
      g.Zotero.isWin = true;
      g.PathUtils = {
        ...g.PathUtils,
        join: path.win32.join,
        parent: path.win32.dirname,
        filename: path.win32.basename,
        isAbsolute: path.win32.isAbsolute,
      };
      output = JSON.stringify(['C:\\Program Files\\WindowsApps\\OpenAI.Codex_1']);
      system = '';
      const result = await codexRuntime.detect();
      assert.isUndefined(result);
      assert.include(codexRuntime.status, '微软商店版 ChatGPT');
      assert.include(codexRuntime.status, 'Codex CLI');
    });

    it('does not let an old npm shim hide a newer cached Windows runtime later in PATH', async function () {
      g.Zotero.isMac = false;
      g.Zotero.isWin = true;
      g.PathUtils = {
        ...g.PathUtils,
        join: path.win32.join,
        parent: path.win32.dirname,
        filename: path.win32.basename,
        isAbsolute: path.win32.isAbsolute,
      };
      const npm = 'C:\\Users\\Test User\\AppData\\Roaming\\npm';
      const cached = 'C:\\Users\\Test User\\AppData\\Local\\OpenAI\\Codex\\bin\\audited';
      const cachedBinary = path.win32.join(cached, 'codex.exe');
      const shim = path.win32.join(npm, 'codex.ps1');
      environment = {
        PATH: [npm, cached].join(';'),
        USERPROFILE: 'C:\\Users\\Test User',
        LOCALAPPDATA: 'C:\\Users\\Test User\\AppData\\Local',
        APPDATA: 'C:\\Users\\Test User\\AppData\\Roaming',
        SystemRoot: 'C:\\Windows',
      };
      system = shim;
      const stagedRoot = path.win32.join('C:\\Users\\Test User\\AppData\\Local', 'OpenAI', 'Codex', 'bin');
      paths[stagedRoot] = [cached];
      paths[cached] = [cachedBinary];
      paths[cachedBinary] = [];
      paths[shim] = [];
      const candidates = await discoverCandidates();
      assert.include(
        candidates.map((candidate) => candidate.path),
        cachedBinary
      );
      assert.equal(candidates.find((candidate) => candidate.path === cachedBinary)?.source, 'desktop');
    });

    /** `apps`: a ChatGPT login whose App Server pushes `catalog()` and answers app/list with the directory's 403 challenge. */
    function updatedWindowsRuntime(
      options: {
        failSpawn?: boolean;
        incompatible?: boolean;
        failInitialize?: boolean;
        apps?: { email: () => string; catalog: () => unknown[]; holdListing?: () => Promise<void> | undefined };
      } = {}
    ) {
      let emit: (text: string) => void = () => {};
      const appListCalls: boolean[] = [];
      g.Zotero.isMac = false;
      g.Zotero.isWin = true;
      g.PathUtils = {
        ...g.PathUtils,
        join: path.win32.join,
        parent: path.win32.dirname,
        filename: path.win32.basename,
        isAbsolute: path.win32.isAbsolute,
      };
      environment.HTTPS_PROXY = 'http://127.0.0.1:8080';
      g.Ci = { nsIProtocolProxyService: {} };
      g.Cc = { '@mozilla.org/network/protocol-proxy-service;1': { getService: () => ({ proxyConfigType: 5 }) } };
      const oldBinary = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_old\\app\\resources\\codex.exe';
      const root = 'C:\\Program Files\\WindowsApps\\OpenAI.Codex_new';
      const newBinary = path.win32.join(root, 'app', 'resources', 'codex.exe');
      paths[newBinary] = [];
      system = '';
      const version = 'codex-cli 0.154.0-alpha.6.2';
      codexRuntime.info = { path: oldBinary, source: 'desktop', version, policy: runtimePolicy(version, features) };
      const launches: string[] = [];
      let metadataQueries = 0;
      g.ChromeUtils.importESModule = () => ({
        Subprocess: {
          getEnvironment: () => environment,
          pathSearch: async () => {
            throw new Error('missing');
          },
          call: async ({ command, arguments: args }: { command: string; arguments: string[] }) => {
            if (args[0] === 'app-server' && args[1] !== '--help') {
              launches.push(command);
              if (command === oldBinary || options.failSpawn) throw new Error('File does not exist, or is not executable');
              let read: ((text: string) => void) | undefined;
              // Buffered like a real pipe: an answer to a request sent from inside a notification
              // handler is written before the runtime's next read.
              let queued = '';
              const deliver = (text: string) => {
                const pending = read;
                read = undefined;
                if (pending) pending(queued + text);
                else queued += text;
                if (pending) queued = '';
              };
              let exited: (result: { exitCode: number }) => void;
              const wait = new Promise<{ exitCode: number }>((resolve) => {
                exited = resolve;
              });
              emit = deliver;
              return {
                stdout: {
                  readString: () => {
                    if (queued) {
                      const text = queued;
                      queued = '';
                      return Promise.resolve(text);
                    }
                    return new Promise<string>((resolve) => {
                      read = resolve;
                    });
                  },
                },
                stderr: { readString: async () => '' },
                stdin: {
                  write: async (text: string) => {
                    const message = JSON.parse(text);
                    if (message.id === undefined) return;
                    const apps = options.apps;
                    const response =
                      message.method === 'initialize'
                        ? options.failInitialize
                          ? { error: { code: -1, message: 'initialize failed' } }
                          : { result: { userAgent: 'codex/0.154.0-alpha.6.2' } }
                        : apps && message.method === 'account/read'
                          ? { result: { account: { type: 'chatgpt', email: apps.email(), planType: 'plus' } } }
                          : apps && message.method === 'model/list'
                            ? { result: { data: [], nextCursor: null } }
                            : apps && message.method === 'app/list'
                              ? {
                                  error: {
                                    code: -32603,
                                    message:
                                      'failed to list apps: Request failed with status 403 Forbidden: <html><body>Enable JavaScript and cookies to continue</body></html>',
                                  },
                                }
                              : { result: { account: null } };
                    // As observed from codex-cli 0.166: only a non-forced app/list pushes the cached
                    // catalog, before its (failing) answer; nothing is pushed at startup.
                    if (apps && message.method === 'app/list') appListCalls.push(!!message.params?.forceRefetch);
                    const push =
                      apps && message.method === 'app/list' && !message.params?.forceRefetch
                        ? JSON.stringify({ jsonrpc: '2.0', method: 'app/list/updated', params: { data: apps.catalog() } }) + '\n'
                        : '';
                    if (message.method === 'app/list') await apps?.holdListing?.();
                    deliver(push + JSON.stringify({ jsonrpc: '2.0', id: message.id, ...response }) + '\n');
                  },
                },
                wait: () => wait,
                kill: async () => {
                  read?.('');
                  exited({ exitCode: 0 });
                },
              };
            }
            if (command.endsWith('powershell.exe')) metadataQueries++;
            const text = command.endsWith('powershell.exe')
              ? JSON.stringify([root])
              : args[0] === '--version'
                ? version
                : args[0] === 'features'
                  ? options.incompatible
                    ? ''
                    : features
                  : 'generate-json-schema';
            let read = false;
            return {
              stdout: {
                readString: async () => {
                  if (read) return '';
                  read = true;
                  return text;
                },
              },
              stderr: { readString: async () => '' },
              wait: async () => ({ exitCode: 0 }),
              kill: async () => {},
            };
          },
        },
      });
      return { launches, oldBinary, newBinary, metadataQueries: () => metadataQueries, emit: (text: string) => emit(text), appListCalls };
    }

    async function settled(condition: () => boolean) {
      for (let i = 0; i < 100 && !condition(); i++) await new Promise((resolve) => setTimeout(resolve, 10));
    }

    it('uses the runtime-pushed app catalog when the app directory is blocked, per login', async function () {
      let email = 'a@example.com';
      let catalog: unknown[] = [
        { id: 'asdk_app_notion', name: 'Notion', isAccessible: true, isEnabled: false },
        { id: 'asdk_app_other', name: 'Other', isAccessible: false, isEnabled: false },
        { id: 'bad.id', name: 'Malformed', isAccessible: true },
      ];
      const fixture = updatedWindowsRuntime({ apps: { email: () => email, catalog: () => catalog } });
      await codexRuntime.connect();
      assert.deepEqual(codexRuntime.apps, [], 'nothing is pushed at startup');
      // Opening the apps panel loads once per login, non-forced; the malformed row is skipped.
      codexRuntime.loadAppsOnce();
      codexRuntime.loadAppsOnce();
      await settled(() => !codexRuntime.appsLoading && codexRuntime.apps.length > 0);
      assert.deepEqual(
        codexRuntime.apps.map((app) => app.id),
        ['asdk_app_notion', 'asdk_app_other']
      );
      assert.include(codexRuntime.appsStatus, 'HTTP 403, browser verification');
      assert.deepEqual(fixture.appListCalls, [false]);
      // The refresh button forces a refetch, which pushes nothing; it retries non-forced for the catalog.
      codexRuntime.apps = [];
      await codexRuntime.refreshApps();
      assert.deepEqual(
        codexRuntime.apps.map((app) => app.name),
        ['Notion', 'Other']
      );
      assert.deepEqual(fixture.appListCalls, [false, true, false]);
      assert.isFalse(codexRuntime.appsLoading);
      // Account switch: the old login's catalog is dropped, and the new login loads its own.
      email = 'b@example.com';
      catalog = [{ id: 'connector_gmail', name: 'Gmail', isAccessible: true, isEnabled: false }];
      fixture.emit(JSON.stringify({ jsonrpc: '2.0', method: 'account/updated', params: { authMode: 'chatgpt' } }) + '\n');
      await settled(() => codexRuntime.accountKey === 'b@example.com');
      assert.equal(codexRuntime.accountKey, 'b@example.com');
      assert.deepEqual(codexRuntime.apps, []);
      codexRuntime.loadAppsOnce();
      await settled(() => !codexRuntime.appsLoading && codexRuntime.apps.length > 0);
      assert.deepEqual(
        codexRuntime.apps.map((app) => app.name),
        ['Gmail']
      );
    });

    it('discards a delayed catalog from the preceding account before starting a new listing', async function () {
      let email = 'a@example.com';
      let release!: () => void;
      const oldListing = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fixture = updatedWindowsRuntime({
        apps: {
          email: () => email,
          catalog: () => [{ id: email === 'a@example.com' ? 'old' : 'new', name: email, isAccessible: true }],
          holdListing: () => (email === 'a@example.com' ? oldListing : undefined),
        },
      });
      await codexRuntime.connect();
      const old = codexRuntime.refreshApps(false);
      await settled(() => fixture.appListCalls.length === 1);
      try {
        email = 'b@example.com';
        fixture.emit(JSON.stringify({ jsonrpc: '2.0', method: 'account/updated', params: { authMode: 'chatgpt' } }) + '\n');
        await settled(() => codexRuntime.accountKey === email);
        assert.equal(codexRuntime.accountKey, email);
        assert.deepEqual(codexRuntime.apps, []);
        const current = codexRuntime.refreshApps(false);
        await new Promise((resolve) => setTimeout(resolve, 0));
        assert.deepEqual(fixture.appListCalls, [false], 'the new listing waits for the old request to drain');
        release();
        await Promise.all([old, current]);
        assert.deepEqual(
          codexRuntime.apps.map((app) => app.id),
          ['new']
        );
      } finally {
        release();
        await old;
      }
    });

    it('rediscovers and connects after a desktop update removes the cached executable', async function () {
      const fixture = updatedWindowsRuntime();
      await codexRuntime.connect();
      assert.deepEqual(fixture.launches, [fixture.oldBinary, fixture.newBinary]);
      assert.equal(codexRuntime.info?.path, fixture.newBinary);
      assert.equal(fixture.metadataQueries(), 1);
      assert.isDefined(codexRuntime.rpc);
    });

    it('limits spawn recovery to one retry and clears a failed runtime', async function () {
      const fixture = updatedWindowsRuntime({ failSpawn: true });
      const error = await codexRuntime.connect().then(
        () => undefined,
        (error: Error) => error
      );
      assert.include(error?.message || '', 'not executable');
      assert.deepEqual(fixture.launches, [fixture.oldBinary, fixture.newBinary]);
      assert.equal(fixture.metadataQueries(), 1);
      assert.isUndefined(codexRuntime.info);
    });

    it('does not launch an updated runtime that fails policy validation', async function () {
      const fixture = updatedWindowsRuntime({ incompatible: true });
      const error = await codexRuntime.connect().then(
        () => undefined,
        (error: Error) => error
      );
      assert.include(error?.message || '', '安全检查');
      assert.deepEqual(fixture.launches, [fixture.oldBinary]);
      assert.isUndefined(codexRuntime.info);
    });

    it('does not repeat RPC initialization when the recovered process returns an error', async function () {
      const fixture = updatedWindowsRuntime({ failInitialize: true });
      const error = await codexRuntime.connect().then(
        () => undefined,
        (error: Error) => error
      );
      assert.include(error?.message || '', 'Codex -1');
      assert.deepEqual(fixture.launches, [fixture.oldBinary, fixture.newBinary]);
      assert.equal(fixture.metadataQueries(), 1);
      assert.isUndefined(codexRuntime.rpc);
    });
  });
});
