import { getPref, setPref } from '../../utils/prefs';
import {
  claudeArguments,
  claudeControlError,
  claudeControlResponse,
  claudeDiscoveryArguments,
  claudeEnvironment,
  claudeInitializeRequest,
  claudeMcpReply,
  claudeModelsFromLine,
  ClaudeStream,
  CLAUDE_INITIALIZE_REQUEST,
  CLAUDE_TOOL_SERVER,
  REQUIRED_CLAUDE_FLAGS,
  type ClaudeCodeModel,
  type ClaudeToolEvent,
  type ClaudeToolServer,
} from './protocol';

function subprocess(): any {
  return (ChromeUtils.importESModule('resource://gre/modules/Subprocess.sys.mjs') as any).Subprocess;
}

function directory(): string {
  return PathUtils.join(PathUtils.profileDir, 'zaibar', 'claude-code', 'workspace');
}
const children = new Set<any>();
const liveInstances = new Set<ClaudeLiveProcess>();
let lifecycleEpoch = 0;

export async function stopClaudeCode(): Promise<void> {
  lifecycleEpoch++;
  for (const live of [...liveInstances]) live.kill();
  liveInstances.clear();
  await Promise.allSettled([...children].map((child) => child.kill(1000)));
  children.clear();
}

async function collect(pipe: any, limit = 1024 * 1024): Promise<string> {
  let text = '';
  for (;;) {
    const chunk = await pipe.readString();
    if (!chunk) return text;
    text += chunk;
    if (text.length > limit) throw new Error('Claude Code diagnostic output is too large.');
  }
}

export async function findClaudeCode(manual?: string): Promise<string> {
  const configured = manual?.trim() || getPref('claudeCode.runtimePath')?.trim();
  if (configured) {
    if (!PathUtils.isAbsolute(configured) || /\.(cmd|bat|ps1)$/i.test(configured) || !(await IOUtils.exists(configured)))
      throw new Error('Select the official native claude executable using its absolute path (claude.exe on Windows).');
    return configured;
  }
  const env = subprocess().getEnvironment();
  const home = env.USERPROFILE || env.HOME;
  const candidates: string[] = [];
  if (home) candidates.push(PathUtils.join(home, '.local', 'bin', Zotero.isWin ? 'claude.exe' : 'claude'));
  if (Zotero.isWin && env.LOCALAPPDATA) candidates.push(PathUtils.join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'claude.exe'));
  if (Zotero.isMac) candidates.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude');
  if (Zotero.isWin) {
    const npmRoots = (env.PATH || env.Path || '')
      .split(';')
      .map((entry: string) => entry.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
    if (env.APPDATA) npmRoots.push(PathUtils.join(env.APPDATA, 'npm'));
    for (const root of npmRoots) candidates.push(PathUtils.join(root, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'));
  }
  for (const candidate of candidates) if (await IOUtils.exists(candidate)) return candidate;
  try {
    return await subprocess().pathSearch(Zotero.isWin ? 'claude.exe' : 'claude');
  } catch {
    throw new Error('Claude Code was not found. Install the official native CLI, run claude to sign in, then select its executable here.');
  }
}

async function launch(command: string, args: string[], env: Record<string, string>) {
  await IOUtils.makeDirectory(directory(), { permissions: 0o700, ignoreExisting: true });
  const child = await subprocess().call({ command, arguments: args, environment: env, stderr: 'pipe', workdir: directory() });
  children.add(child);
  return child;
}

async function diagnostic(command: string, args: string[], env: Record<string, string>, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const child = await launch(command, args, env);
  const cancel = () => void child.kill(1000).catch(() => undefined);
  signal?.addEventListener('abort', cancel, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    signal?.throwIfAborted();
    await child.stdin.close();
    return await Promise.race([
      Promise.all([collect(child.stdout), collect(child.stderr), child.wait()]).then(([out, , status]) => {
        if (status.exitCode !== 0) throw new Error('Claude Code is not ready. Run claude in a terminal and complete the official login first.');
        return out;
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Claude Code check timed out.')), 15000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    await child.kill(1000).catch(() => undefined);
    children.delete(child);
  }
}

function allowCustomClaudeSettings(): boolean {
  return getPref('claudeCode.allowCustomSettings') === true;
}

/** Resolve the actual Claude destinations; do not reuse OpenAI-specific proxy resolution. */
async function networkEnvironment(allowCustomSettings = allowCustomClaudeSettings()): Promise<Record<string, string>> {
  const env = claudeEnvironment(subprocess().getEnvironment(), allowCustomSettings);
  const service = Cc['@mozilla.org/network/protocol-proxy-service;1'].getService(Ci.nsIProtocolProxyService);
  const explicit = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy;
  if (service.proxyConfigType === 5 && (explicit || (allowCustomSettings && (env.HTTP_PROXY || env.http_proxy)))) return env;
  const resolve = (url: string) =>
    new Promise<string | undefined>((accept, reject) => {
      const timer = setTimeout(() => {
        request.cancel(Components.results.NS_ERROR_ABORT);
        reject(new Error('Unable to resolve Zotero proxy settings.'));
      }, 5000);
      const request = service.asyncResolve(Services.io.newURI(url), 0, {
        onProxyAvailable: (_request: unknown, _channel: unknown, proxy: nsIProxyInfo | null, status: number) => {
          clearTimeout(timer);
          if (!Components.isSuccessCode(status)) {
            reject(new Error('Unable to resolve Zotero proxy settings.'));
            return;
          }
          if (!proxy || proxy.type === 'direct') {
            accept(undefined);
            return;
          }
          const scheme = ({ http: 'http', https: 'https' } as Record<string, string>)[proxy.type];
          if (!scheme || !proxy.host || proxy.port < 1) {
            reject(new Error('Use an HTTP/HTTPS proxy for Claude Code.'));
            return;
          }
          const host = proxy.host.includes(':') ? `[${proxy.host}]` : proxy.host;
          accept(`${scheme}://${host}:${proxy.port}`);
        },
      } as nsIProtocolProxyCallback);
    });
  if (allowCustomSettings) {
    const customBaseUrl = env.ANTHROPIC_BASE_URL?.trim();
    if (customBaseUrl && /^https?:\/\//i.test(customBaseUrl)) {
      try {
        const proxy = await resolve(customBaseUrl);
        for (const key of Object.keys(env)) if (/^(https?_proxy|all_proxy)$/i.test(key)) delete env[key];
        const proxyVar = customBaseUrl.toLowerCase().startsWith('http://') ? 'HTTP_PROXY' : 'HTTPS_PROXY';
        return { ...env, ...(proxy ? { [proxyVar]: proxy } : {}) };
      } catch {
        return env;
      }
    }
    try {
      const api = await resolve('https://api.anthropic.com/');
      for (const key of Object.keys(env)) if (/^(https?_proxy|all_proxy)$/i.test(key)) delete env[key];
      return { ...env, ...(api ? { HTTPS_PROXY: api } : {}) };
    } catch {
      return env;
    }
  }
  const [api, auth] = await Promise.all([resolve('https://api.anthropic.com/'), resolve('https://claude.ai/')]);
  if (api !== auth) throw new Error('Claude API and login destinations need the same proxy setting for this integration.');
  for (const key of Object.keys(env)) if (/^(https?_proxy|all_proxy)$/i.test(key)) delete env[key];
  return { ...env, ...(api ? { HTTPS_PROXY: api } : {}) };
}

export async function checkClaudeCode(
  manual?: string,
  signal?: AbortSignal,
  allowCustom = allowCustomClaudeSettings(),
  onVerified?: (command: string, version: string) => void
): Promise<{ path: string; version: string; plan: string; email?: string }> {
  signal?.throwIfAborted();
  const command = await findClaudeCode(manual);
  const env = claudeEnvironment(subprocess().getEnvironment(), allowCustom);
  const diagAbort = new AbortController();
  const onAbort = () => diagAbort.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  const versionPromise = diagnostic(command, ['--version'], env, diagAbort.signal);
  const helpPromise = diagnostic(command, ['--help'], env, diagAbort.signal);
  const authPromise = diagnostic(command, ['auth', 'status', '--json'], env, diagAbort.signal);
  // Prevent unhandled rejection if version/help fail before auth settles.
  authPromise.catch(() => undefined);
  try {
    const [versionResult, helpResult] = await Promise.allSettled([versionPromise, helpPromise]);
    signal?.throwIfAborted();
    if (versionResult.status === 'rejected') throw versionResult.reason;
    const version = versionResult.value.trim();
    if (!/Claude Code/i.test(version)) throw new Error('The selected executable is not recognized as official Claude Code.');
    if (helpResult.status === 'rejected') throw helpResult.reason;
    const help = helpResult.value;
    if (REQUIRED_CLAUDE_FLAGS.some((flag) => !help.includes(flag)))
      throw new Error('Update Claude Code: required streaming/isolation options are missing.');
    // Binary identity and required flags are verified; callers may overlap model discovery with auth status.
    onVerified?.(command, version);
    let status: any;
    try {
      status = JSON.parse(await authPromise);
    } catch {
      signal?.throwIfAborted();
      throw new Error(
        allowCustom
          ? 'Unable to check Claude Code configuration. Configure Claude Code in a terminal and verify `claude auth status --json`, then retry.'
          : 'Unable to check Claude Code login. Run claude and sign in with your Claude account, then retry.'
      );
    }
    if (status.loggedIn !== true || (!allowCustom && status.authMethod !== 'claude.ai'))
      throw new Error(
        allowCustom
          ? 'Claude Code is not configured or signed in. Sign in or configure your provider in Claude Code, then retry.'
          : 'Sign in to the official Claude Code CLI using your Claude subscription, or enable custom CLI settings below to use your existing third-party/API configuration.'
      );
    signal?.throwIfAborted();
    if (manual?.trim()) setPref('claudeCode.runtimePath', command);
    const plan =
      typeof status.subscriptionType === 'string' && status.subscriptionType
        ? status.subscriptionType
        : status.authMethod === 'claude.ai'
          ? 'Claude account'
          : typeof status.apiProvider === 'string' && status.apiProvider && status.apiProvider !== 'firstParty'
            ? status.apiProvider
            : typeof status.authMethod === 'string' && status.authMethod
              ? status.authMethod
              : 'custom';
    const email = typeof status.email === 'string' && status.email.includes('@') ? status.email.trim() : undefined;
    return { path: command, version, plan, ...(email ? { email } : {}) };
  } catch (error) {
    diagAbort.abort(error);
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }
}

/** The models the official CLI offers this account (as in its /model picker). No model call is made. */
export async function listClaudeCodeModels(command: string, signal?: AbortSignal): Promise<ClaudeCodeModel[]> {
  signal?.throwIfAborted();
  const custom = allowCustomClaudeSettings();
  const env = await networkEnvironment(custom);
  signal?.throwIfAborted();
  const child = await launch(command, claudeDiscoveryArguments(custom), env);
  const cancel = () => void child.kill(1000).catch(() => undefined);
  signal?.addEventListener('abort', cancel, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    signal?.throwIfAborted();
    void collect(child.stderr, 64 * 1024).catch(() => undefined);
    await child.stdin.write(CLAUDE_INITIALIZE_REQUEST);
    const read = (async () => {
      let buffer = '';
      for (;;) {
        const chunk = await child.stdout.readString();
        if (!chunk) throw new Error('Claude Code exited before listing its models.');
        buffer += chunk;
        if (buffer.length > 1024 * 1024) throw new Error('Claude Code model list is too large.');
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const line of lines) {
          const models = claudeModelsFromLine(line, custom);
          if (models) return models;
        }
      }
    })();
    return await Promise.race([
      read,
      // Generous: the first launch after an upgrade can be slow while the new binary is scanned.
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Claude Code model list timed out.')), 30000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    await child.kill(1000).catch(() => undefined);
    children.delete(child);
  }
}

/** The largest context window the CLI reports in a result's per-model usage, or 0. */
function resultContextWindow(result: any): number {
  const modelUsages = result?.modelUsage && typeof result.modelUsage === 'object' ? Object.values(result.modelUsage) : [];
  return modelUsages.reduce<number>(
    (max, entry: any) =>
      typeof entry?.contextWindow === 'number' && Number.isFinite(entry.contextWindow) && entry.contextWindow > max ? entry.contextWindow : max,
    0
  );
}

/**
 * With `server` (Agent mode) the CLI also gets AI Bar's Zotero tools as an in-process
 * MCP server: its tool calls arrive as control requests on stdout and are answered on
 * stdin, so stdin stays open until the final result.
 */
export async function runClaudeCode(
  model: string,
  input: string,
  signal: AbortSignal | undefined,
  onText: (text: string, segment: string) => Promise<void>,
  effort?: string,
  server?: ClaudeToolServer,
  options?: { webSearch?: boolean; onToolEvent?: (event: ClaudeToolEvent) => Promise<void> | void }
): Promise<{ text: string; segment: string; usage: any; contextWindow?: number; path: string; version: string }> {
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  const epoch = lifecycleEpoch;
  const custom = allowCustomClaudeSettings();
  const info = await checkClaudeCode(undefined, signal, custom);
  if (epoch !== lifecycleEpoch) throw new Error('Claude Code stopped.');
  const env = await networkEnvironment(custom);
  if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
  if (epoch !== lifecycleEpoch) throw new Error('Claude Code stopped.');
  const child = await launch(info.path, claudeArguments(model, effort, !!server, !!options?.webSearch, custom), env);
  if (epoch !== lifecycleEpoch) {
    void child.kill(1000).catch(() => undefined);
    children.delete(child);
    throw new Error('Claude Code stopped.');
  }
  const parser = new ClaudeStream();
  const queuedToolEvents: ClaudeToolEvent[] = [];
  if (options?.onToolEvent) {
    parser.onToolEvent = (event) => queuedToolEvents.push(event);
  }
  let active = true;
  let stdinClosed = false;
  const closeStdin = async () => {
    if (stdinClosed) return;
    stdinClosed = true;
    await child.stdin.close().catch(() => undefined);
  };
  if (server) {
    // Not awaited: a tool such as ask_user can wait for the user while the stream continues.
    parser.onControlRequest = (event) =>
      void (async () => {
        const id = String(event.request_id);
        let reply: string;
        try {
          if (event.request?.subtype !== 'mcp_message' || event.request.server_name !== CLAUDE_TOOL_SERVER)
            throw new Error('Unsupported control request.');
          reply = claudeControlResponse(id, { mcp_response: await claudeMcpReply(event.request.message, server) });
        } catch (error) {
          reply = claudeControlError(id, (error as Error).message || 'Tool call failed.');
        }
        if (!stdinClosed) await child.stdin.write(reply).catch(() => undefined);
      })();
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectAbort!: (error: Error) => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectAbort = reject;
  });
  const abort = () => {
    void child.kill(1000).catch(() => undefined);
    rejectAbort(new DOMException('Cancelled', 'AbortError'));
  };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    const work = Promise.all([
      (async () => {
        for (;;) {
          const chunk = await child.stdout.readString();
          if (!chunk) break;
          const previous = parser.text;
          const previousSegment = parser.segment;
          parser.push(chunk);
          if (active && !signal?.aborted && (previous !== parser.text || previousSegment !== parser.segment))
            await onText(parser.text, parser.segment);
          while (queuedToolEvents.length) {
            const event = queuedToolEvents.shift()!;
            if (active && !signal?.aborted) await options?.onToolEvent?.(event);
          }
          if (parser.result) await closeStdin();
        }
      })(),
      collect(child.stderr, 64 * 1024),
      child.wait(),
      (async () => {
        // An early CLI exit closes stdin ("File closed"); the exit status and stderr explain why.
        try {
          if (server) await child.stdin.write(claudeInitializeRequest('zaibar-init', [CLAUDE_TOOL_SERVER]));
          await child.stdin.write(input);
        } catch {
          /* reported by finish() */
        }
        if (!server) await closeStdin();
      })(),
    ]);
    if (signal?.aborted) abort();
    const [, stderr, status] = await Promise.race([
      work,
      cancelled,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Claude Code request timed out after 10 minutes.')), 600000);
      }),
    ]);
    if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
    const contextWindow = resultContextWindow(parser.result);
    return {
      text: parser.finish(status.exitCode, stderr),
      segment: parser.segment,
      usage: parser.result?.usage,
      ...(contextWindow > 0 ? { contextWindow } : {}),
      path: info.path,
      version: info.version,
    };
  } finally {
    active = false;
    stdinClosed = true;
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    await child.kill(1000).catch(() => undefined);
    children.delete(child);
  }
}

/** A kept CLI process is closed after this long without a turn; Claude's prompt cache lasts one hour. */
const LIVE_IDLE_MS = 60 * 60 * 1000;

type LiveTurn = {
  parser: ClaudeStream;
  signal?: AbortSignal;
  onText: (text: string, segment: string) => Promise<void>;
  onToolEvent?: (event: ClaudeToolEvent) => Promise<void> | void;
  queuedToolEvents: ClaudeToolEvent[];
  resolve: (result: { text: string; segment: string; usage: any; contextWindow?: number }) => void;
  reject: (error: Error) => void;
};

/**
 * One chat's Claude Code process, kept open between turns. The CLI keeps the
 * conversation as separate messages, so each turn sends only the new user
 * message and reads the earlier turns from the prompt cache. Any failure,
 * cancellation or idle timeout ends the process; the next turn starts a new one
 * and sends the whole conversation again.
 */
export class ClaudeLiveProcess {
  /** History fingerprint the CLI conversation matches, set by the caller after each turn. */
  context?: string;
  dead = false;
  private buffer = '';
  private stderr = '';
  private turn?: LiveTurn;
  private server?: ClaudeToolServer;
  private initialized = false;
  private idle?: ReturnType<typeof setTimeout>;

  readonly key: string;
  readonly path: string;
  readonly version: string;
  private readonly agent: boolean;
  private readonly child: any;

  private constructor(key: string, path: string, version: string, agent: boolean, child: any) {
    this.key = key;
    this.path = path;
    this.version = version;
    this.agent = agent;
    this.child = child;
    liveInstances.add(this);
  }

  static async open(
    key: string,
    model: string,
    effort: string | undefined,
    agent: boolean,
    webSearch: boolean,
    signal?: AbortSignal
  ): Promise<ClaudeLiveProcess> {
    signal?.throwIfAborted();
    const epoch = lifecycleEpoch;
    const custom = allowCustomClaudeSettings();
    const info = await checkClaudeCode(undefined, signal, custom);
    if (epoch !== lifecycleEpoch) throw new Error('Claude Code stopped.');
    const env = await networkEnvironment(custom);
    signal?.throwIfAborted();
    if (epoch !== lifecycleEpoch) throw new Error('Claude Code stopped.');
    const child = await launch(info.path, claudeArguments(model, effort, agent, webSearch, custom), env);
    if (signal?.aborted || epoch !== lifecycleEpoch) {
      void child.kill(1000).catch(() => undefined);
      children.delete(child);
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      throw new Error('Claude Code stopped.');
    }
    const live = new ClaudeLiveProcess(key, info.path, info.version, agent, child);
    void live.read();
    void (async () => {
      try {
        for (;;) {
          const chunk = await child.stderr.readString();
          if (!chunk) break;
          live.stderr = (live.stderr + chunk).slice(-64 * 1024);
        }
      } catch {
        /* the exit status reports failures */
      }
    })();
    live.idle = setTimeout(() => live.kill(), LIVE_IDLE_MS);
    return live;
  }

  get busy(): boolean {
    return !!this.turn;
  }

  /** Whether the next turn can continue here: same settings and system prompt, and the CLI holds exactly this history. */
  matches(key: string, context: string): boolean {
    return !this.dead && !this.turn && this.key === key && this.context === context;
  }

  kill(): void {
    liveInstances.delete(this);
    if (!this.dead) {
      this.dead = true;
      void this.child.kill(1000).catch(() => undefined);
    }
    clearTimeout(this.idle);
    this.server = undefined;
    const turn = this.turn;
    this.turn = undefined;
    turn?.reject(new Error('Claude Code stopped.'));
  }

  run(
    input: string,
    signal: AbortSignal | undefined,
    onText: (text: string, segment: string) => Promise<void>,
    server?: ClaudeToolServer,
    onToolEvent?: (event: ClaudeToolEvent) => Promise<void> | void
  ): Promise<{ text: string; segment: string; usage: any; contextWindow?: number; path: string; version: string }> {
    if (this.dead || this.turn) return Promise.reject(new Error('Claude Code process is not available.'));
    if (signal?.aborted) return Promise.reject(new DOMException('Cancelled', 'AbortError'));
    clearTimeout(this.idle);
    this.server = server;
    return new Promise((resolve, reject) => {
      const timers: { request?: ReturnType<typeof setTimeout> } = {};
      const abort = () => turn.reject(new DOMException('Cancelled', 'AbortError'));
      const cleanup = () => {
        clearTimeout(timers.request);
        signal?.removeEventListener('abort', abort);
        this.server = undefined;
        this.turn = undefined;
      };
      const parser = new ClaudeStream();
      const turn: LiveTurn = {
        parser,
        signal,
        onText,
        onToolEvent,
        queuedToolEvents: [],
        resolve: (result) => {
          cleanup();
          if (!this.dead) this.idle = setTimeout(() => this.kill(), LIVE_IDLE_MS);
          resolve({ ...result, path: this.path, version: this.version });
        },
        reject: (error) => {
          cleanup();
          this.kill();
          reject(error);
        },
      };
      if (onToolEvent) parser.onToolEvent = (event) => turn.queuedToolEvents.push(event);
      this.turn = turn;
      signal?.addEventListener('abort', abort, { once: true });
      timers.request = setTimeout(() => turn.reject(new Error('Claude Code request timed out after 10 minutes.')), 600000);
      void (async () => {
        try {
          if (this.agent && !this.initialized) {
            this.initialized = true;
            await this.child.stdin.write(claudeInitializeRequest('zaibar-init', [CLAUDE_TOOL_SERVER]));
          }
          await this.child.stdin.write(input);
        } catch {
          /* an early exit is reported with its status and stderr */
        }
      })();
    });
  }

  private async read(): Promise<void> {
    try {
      for (;;) {
        const chunk = await this.child.stdout.readString();
        if (!chunk) break;
        await this.handle(chunk);
      }
    } catch (error) {
      this.turn?.reject(error as Error);
    }
    const status = await this.child.wait().catch(() => ({ exitCode: -1 }));
    liveInstances.delete(this);
    this.dead = true;
    clearTimeout(this.idle);
    this.server = undefined;
    children.delete(this.child);
    const turn = this.turn;
    if (!turn) return;
    try {
      turn.parser.finish(status.exitCode, this.stderr);
      turn.reject(new Error('Claude Code stopped without a final result. Please retry.'));
    } catch (error) {
      turn.reject(error as Error);
    }
  }

  private async handle(chunk: string): Promise<void> {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() || '';
    const turn = this.turn;
    const previous = turn ? [turn.parser.text, turn.parser.segment] : undefined;
    for (const line of lines) {
      if (!line.trim()) continue;
      // Tool calls for AI Bar's MCP server can arrive before the first turn's text.
      let event: any;
      try {
        event = JSON.parse(line);
      } catch {
        event = undefined;
      }
      if (event?.type === 'control_request') {
        this.control(event);
        continue;
      }
      if (!turn || turn !== this.turn || turn.parser.result) continue;
      try {
        turn.parser.push(line + '\n');
      } catch (error) {
        turn.reject(error as Error);
        return;
      }
    }
    if (!turn || turn !== this.turn) return;
    const { parser } = turn;
    if (!turn.signal?.aborted && previous && (previous[0] !== parser.text || previous[1] !== parser.segment))
      await turn.onText(parser.text, parser.segment);
    while (turn.queuedToolEvents.length) {
      const event = turn.queuedToolEvents.shift()!;
      if (!turn.signal?.aborted) await turn.onToolEvent?.(event);
    }
    if (parser.result && turn === this.turn) {
      if (!parser.text.trim()) turn.reject(new Error('Claude Code returned no text.'));
      else {
        const contextWindow = resultContextWindow(parser.result);
        turn.resolve({ text: parser.text, segment: parser.segment, usage: parser.result.usage, ...(contextWindow > 0 ? { contextWindow } : {}) });
      }
    }
  }

  /** Not awaited: a tool such as ask_user can wait for the user while the stream continues. */
  private control(event: any): void {
    void (async () => {
      const id = String(event.request_id);
      let reply: string;
      try {
        if (!this.server || event.request?.subtype !== 'mcp_message' || event.request.server_name !== CLAUDE_TOOL_SERVER)
          throw new Error('Unsupported control request.');
        reply = claudeControlResponse(id, { mcp_response: await claudeMcpReply(event.request.message, this.server) });
      } catch (error) {
        reply = claudeControlError(id, (error as Error).message || 'Tool call failed.');
      }
      if (!this.dead) await this.child.stdin.write(reply).catch(() => undefined);
    })();
  }
}
