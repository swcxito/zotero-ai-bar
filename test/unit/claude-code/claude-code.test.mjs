import assert from 'node:assert/strict';
import { test, beforeEach } from 'node:test';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Buffer } from 'node:buffer';
import { setImmediate } from 'node:timers/promises';

// Node globals; the shared ESLint config targets Zotero code. `addon` is the stub installed below.
const { AbortController, DOMException } = globalThis;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const dataUrl = (code) => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const source = (name) => readFile(resolve(root, `src/modules/claudeCode/${name}.ts`), 'utf8');
const protocolUrl = dataUrl(stripTypeScriptTypes(await source('protocol')));
const {
  ClaudeStream,
  buildClaudeInput,
  claudeArguments,
  claudeDiscoveryArguments,
  claudeEnvironment,
  claudeCodeModelSelection,
  claudeCodeModels,
  claudeEffort,
  claudeModelsFromLine,
  CLAUDE_FALLBACK_MODELS,
  CLAUDE_INITIALIZE_REQUEST,
  REQUIRED_CLAUDE_FLAGS,
  claudeMcpReply,
  claudeInitializeRequest,
  claudeControlResponse,
  claudeControlError,
  CLAUDE_TOOL_SERVER,
} = await import(protocolUrl);
const messageStart = { type: 'stream_event', event: { type: 'message_start', message: {} } };
const mcpRequest = (id, message) => ({
  type: 'control_request',
  request_id: id,
  request: { subtype: 'mcp_message', server_name: 'zotero', message },
});
// Shape returned by the official CLI 2.1.168 for a Pro account (initialize control response).
const cliModels = [
  {
    value: 'default',
    displayName: 'Default (recommended)',
    description: 'Sonnet 4.6 · Best for everyday tasks',
    supportedEffortLevels: ['low', 'medium', 'high', 'max'],
  },
  {
    value: 'opus',
    displayName: 'Opus',
    description: 'Opus 4.8 · Most capable for complex work · ~2× usage vs Sonnet',
    supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
  },
  { value: 'haiku', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
];
const initializeResponse = (models) =>
  JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'zaibar-models', response: { commands: [], models } } });
const delta = (text) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
const result = (text) => ({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 3, output_tokens: 2 } });
const line = (event) => JSON.stringify(event) + '\n';

test('routes explicit translation model independently of the active model', () => {
  const active = { providerId: 'claude-code-local', modelId: 'sonnet' };
  assert.equal(claudeCodeModelSelection(undefined, active), 'sonnet');
  assert.equal(claudeCodeModelSelection('openai::gpt', active), undefined);
  assert.equal(claudeCodeModelSelection('claude-code-local::opus', { providerId: 'openai', modelId: 'gpt' }), 'opus');
});

test('parses split JSON, Unicode and final lines without duplicating assistant snapshots', () => {
  const parser = new ClaudeStream();
  const stream =
    line(delta('你好')) + line({ type: 'assistant', message: { content: [{ type: 'text', text: '你好' }] } }) + JSON.stringify(result('你好'));
  for (let i = 0; i < stream.length; i += 7) parser.push(stream.slice(i, i + 7));
  assert.equal(parser.finish(0), '你好');
});

test('falls back to the final result when partial messages are absent', () => {
  const parser = new ClaudeStream();
  parser.push(line(result('answer')));
  assert.equal(parser.finish(0), 'answer');
});

test('rejects quota errors, malformed output, missing results and process failures', () => {
  assert.throws(() => new ClaudeStream().push(line({ type: 'result', is_error: true, result: 'Rate limit exceeded' })), /Rate limit/);
  assert.throws(() => new ClaudeStream().push('not json\n'), /invalid stream/);
  const parser = new ClaudeStream();
  parser.push(line(delta('partial')));
  assert.throws(() => parser.finish(0), /without a final/);
  const failed = new ClaudeStream();
  failed.push(line(result('text')));
  assert.throws(() => failed.finish(1), /code 1\. Check login/);
  assert.throws(() => new ClaudeStream().finish(1, 'Error: Invalid setting source\n'), /code 1: Error: Invalid setting source$/);
});

test('does not leak provider tokens in error text', () => {
  assert.throws(
    () => new ClaudeStream().push(line({ type: 'result', is_error: true, result: 'Bearer private-token sk-ant-secret' })),
    (error) => {
      assert.doesNotMatch(error.message, /private-token|sk-ant-secret/);
      return true;
    }
  );
});

test('passes paper history and images over stdin with no local path reads', () => {
  const input = JSON.parse(
    buildClaudeInput([
      { role: 'system', content: 'Explain equations accurately.' },
      { role: 'assistant', content: 'Earlier answer' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Explain this $x$' },
          { type: 'image', image: 'data:image/png;base64,YQ==' },
        ],
      },
    ])
  );
  assert.equal(input.message.role, 'user');
  assert.equal(input.message.content.at(-1).source.media_type, 'image/png');
  assert.match(JSON.stringify(input), /Earlier answer/);
  assert.throws(() => buildClaudeInput([{ role: 'user', content: [{ type: 'image', image: 'C:\\private.png' }] }]), /Reattach/);
  assert.throws(() => buildClaudeInput([{ role: 'user', content: 'x'.repeat(10 * 1024 * 1024) }]), /too large/);
});

test('isolates execution without disabling official subscription authentication', () => {
  const args = claudeArguments('sonnet');
  // Gecko's Windows Subprocess drops '' arguments, which shifts the next flag into the value.
  assert.ok(!args.includes(''));
  assert.ok(args.includes('--tools='));
  assert.ok(args.includes('--setting-sources='));
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(args.includes('--no-session-persistence'));
  assert.ok(!args.includes('--bare'));
  assert.ok(!args.includes('--dangerously-skip-permissions'));
  assert.throws(() => claudeArguments('sonnet --bad'), /Invalid/);
  const env = claudeEnvironment({
    HOME: '/user',
    USER: 'user',
    PATH: '/bin',
    HTTPS_PROXY: 'http://proxy',
    ANTHROPIC_API_KEY: 'key',
    ANTHROPIC_BASE_URL: 'override',
    CLAUDE_CODE_OAUTH_TOKEN: 'token',
    CLAUDECODE: '1',
  });
  assert.deepEqual(env, { HOME: '/user', USER: 'user', PATH: '/bin', HTTPS_PROXY: 'http://proxy' });
});

test('publishes the versions the CLI reports for each alias, without listing default twice', () => {
  const models = claudeCodeModels(cliModels);
  assert.deepEqual(
    models.map((m) => [m.id, m.name]),
    [
      ['sonnet', 'Claude Sonnet 4.6'],
      ['opus', 'Claude Opus 4.8'],
      ['haiku', 'Claude Haiku 4.5'],
    ]
  );
  assert.deepEqual(models[1].efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(models[2].efforts, []);
  // A recommended default that is Opus collapses into the opus entry.
  assert.deepEqual(
    claudeCodeModels([{ ...cliModels[1], value: 'default' }, cliModels[1]]).map((m) => m.id),
    ['opus']
  );
  // Session overrides and unsafe ids are not account models.
  assert.deepEqual(
    claudeCodeModels([
      { value: 'sonnet', displayName: 'sonnet', description: 'Custom model' },
      { value: 'x y', description: 'Opus 9 · bad' },
      cliModels[2],
    ]).map((m) => m.id),
    ['haiku']
  );
  assert.equal(
    claudeCodeModels([{ value: 'sonnet[1m]', displayName: 'Sonnet (1M context)', description: 'Sonnet 4.6 with 1M context · Long sessions' }])[0]
      .name,
    'Claude Sonnet 4.6 with 1M context'
  );
  assert.ok(claudeArguments('sonnet[1m]').includes('sonnet[1m]'));
  assert.equal(claudeCodeModels(undefined), CLAUDE_FALLBACK_MODELS);
  assert.equal(claudeCodeModels([]), CLAUDE_FALLBACK_MODELS);
});

test('reads only the initialize response from the stream', () => {
  assert.equal(claudeModelsFromLine(line({ type: 'system', subtype: 'init' })), undefined);
  assert.equal(claudeModelsFromLine('not json'), undefined);
  assert.equal(claudeModelsFromLine(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: 'other' } })), undefined);
  assert.equal(claudeModelsFromLine(initializeResponse(cliModels)).length, 3);
  assert.throws(
    () =>
      claudeModelsFromLine(JSON.stringify({ type: 'control_response', response: { subtype: 'error', request_id: 'zaibar-models', error: 'nope' } })),
    /nope/
  );
  assert.deepEqual(JSON.parse(CLAUDE_INITIALIZE_REQUEST), {
    type: 'control_request',
    request_id: 'zaibar-models',
    request: { subtype: 'initialize' },
  });
});

test('sends only effort levels the model reports, otherwise leaves the CLI default', () => {
  const opus = ['low', 'medium', 'high', 'xhigh', 'max'];
  assert.equal(claudeEffort(opus, 'max'), 'max');
  assert.equal(claudeEffort(['low', 'medium', 'high', 'max'], 'xhigh'), undefined);
  assert.equal(claudeEffort(opus, 'none'), undefined);
  assert.equal(claudeEffort([], 'high'), undefined);
  assert.equal(claudeEffort(opus, undefined), undefined);
  const args = claudeArguments('opus', 'xhigh');
  assert.deepEqual(args.slice(0, 5), ['-p', '--model', 'opus', '--effort', 'xhigh']);
  assert.ok(!claudeArguments('haiku').includes('--effort'));
  assert.throws(() => claudeArguments('opus', 'high --bare'), /Invalid Claude effort/);
});

test('Agent mode adds only the in-process Zotero MCP server, pre-approved, with built-in tools still off', () => {
  const plain = claudeArguments('opus');
  const agent = claudeArguments('opus', 'high', true);
  assert.equal(plain[plain.indexOf('--mcp-config') + 1], '{"mcpServers":{}}');
  assert.ok(!plain.includes('--allowedTools'));
  assert.deepEqual(JSON.parse(agent[agent.indexOf('--mcp-config') + 1]), { mcpServers: { zotero: { type: 'sdk', name: 'zotero' } } });
  assert.equal(agent[agent.indexOf('--allowedTools') + 1], 'mcp__zotero');
  for (const args of [plain, agent]) {
    assert.ok(args.includes('--tools=') && args.includes('--strict-mcp-config') && !args.includes(''));
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  }
  assert.match(agent[agent.indexOf('--system-prompt') + 1], /mcp__zotero__<name>/);
  assert.match(plain[plain.indexOf('--system-prompt') + 1], /You have no tools/);
  const plainWeb = claudeArguments('sonnet', 'high', false, true);
  assert.ok(plainWeb.includes('--tools=WebSearch'));
  assert.equal(plainWeb[plainWeb.indexOf('--allowedTools') + 1], 'WebSearch');
  assert.match(plainWeb[plainWeb.indexOf('--system-prompt') + 1], /WebSearch/);
  const agentWeb = claudeArguments('opus', 'high', true, true);
  assert.ok(agentWeb.includes('--tools=WebSearch'));
  assert.equal(agentWeb[agentWeb.indexOf('--allowedTools') + 1], 'WebSearch,mcp__zotero');
  assert.equal(CLAUDE_TOOL_SERVER, 'zotero');
  assert.deepEqual(JSON.parse(claudeInitializeRequest('i', ['zotero'])).request, { subtype: 'initialize', sdkMcpServers: ['zotero'] });
  assert.deepEqual(JSON.parse(claudeControlResponse('r', { a: 1 })), {
    type: 'control_response',
    response: { subtype: 'success', request_id: 'r', response: { a: 1 } },
  });
  assert.equal(JSON.parse(claudeControlError('r', 'no')).response.subtype, 'error');
});

test('answers the MCP handshake, tool listing and tool calls the CLI sends (as observed from 2.1.302)', async () => {
  const calls = [];
  const server = {
    tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' } }],
    call: async (name, args, toolUseId) => {
      calls.push([name, args, toolUseId]);
      return { content: [{ type: 'text', text: 'ok' }] };
    },
  };
  const init = await claudeMcpReply({ method: 'initialize', params: { protocolVersion: '2025-11-25' }, jsonrpc: '2.0', id: 0 }, server);
  assert.deepEqual(init, {
    jsonrpc: '2.0',
    id: 0,
    result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'zotero', version: '1.0.0' } },
  });
  assert.deepEqual(await claudeMcpReply({ jsonrpc: '2.0', method: 'notifications/initialized' }, server), { jsonrpc: '2.0', result: {}, id: 0 });
  assert.deepEqual((await claudeMcpReply({ method: 'tools/list', jsonrpc: '2.0', id: 1 }, server)).result.tools, server.tools);
  const called = await claudeMcpReply(
    { method: 'tools/call', params: { name: 'read', arguments: { itemId: 3 }, _meta: { 'claudecode/toolUseId': 'toolu_1' } }, jsonrpc: '2.0', id: 2 },
    server
  );
  assert.deepEqual(called, { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'ok' }] } });
  assert.deepEqual(calls, [['read', { itemId: 3 }, 'toolu_1']]);
  const unknown = await claudeMcpReply({ method: 'tools/call', params: { name: 'Bash', arguments: {} }, jsonrpc: '2.0', id: 3 }, server);
  assert.equal(unknown.result.isError, true);
  assert.equal(calls.length, 1, 'tools outside the list never run');
  assert.equal((await claudeMcpReply({ method: 'resources/list', jsonrpc: '2.0', id: 4 }, server)).error.code, -32601);
});

test('keeps each assistant message of an agent turn as its own segment, not just the final result', () => {
  const parser = new ClaudeStream();
  const requests = [];
  parser.onControlRequest = (event) => requests.push(event.request_id);
  parser.push(line(messageStart) + line(delta('Let me search.')));
  assert.equal(parser.segment, 'Let me search.');
  parser.push(line(messageStart)); // tool-use message without text
  parser.push(line(mcpRequest('req-1', { method: 'tools/call', jsonrpc: '2.0', id: 2 })) + line({ type: 'control_response', response: {} }));
  parser.push(line(messageStart) + line(delta('Found it.')));
  assert.equal(parser.segment, 'Found it.');
  parser.push(line(result('Found it.')));
  assert.deepEqual(requests, ['req-1']);
  assert.equal(parser.finish(0), 'Let me search.\n\nFound it.');
  const events = [];
  const webStream = new ClaudeStream();
  webStream.onToolEvent = (event) => events.push(event);
  webStream.push(
    line({ type: 'stream_event', event: { type: 'message_start' } }) +
      line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Searching...' } } }) +
      line({
        type: 'stream_event',
        event: { type: 'content_block_start', content_block: { type: 'server_tool_use', id: 'ws_1', name: 'WebSearch', input: { query: 'Zotero' } } },
      }) +
      line({
        type: 'stream_event',
        event: {
          type: 'content_block_start',
          content_block: { type: 'web_search_tool_result', tool_use_id: 'ws_1', content: [{ url: 'https://zotero.org' }] },
        },
      }) +
      line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Found it.' } } }) +
      line({ type: 'result', subtype: 'success', result: 'Found it.' })
  );
  assert.equal(webStream.finish(0), 'Searching...\n\nFound it.');
  assert.deepEqual(events, [
    { kind: 'start', id: 'ws_1', name: 'web_search', input: { query: 'Zotero' } },
    { kind: 'end', id: 'ws_1', name: 'web_search', output: [{ url: 'https://zotero.org' }] },
  ]);
});

test('discovery keeps request isolation but lets the account choose models', () => {
  const args = claudeDiscoveryArguments();
  assert.ok(!args.includes('--model'));
  assert.ok(!args.includes(''));
  assert.deepEqual(args.slice(1), claudeArguments('sonnet').slice(3));
});

test('translation includes the schema expected by AI Bar translation cards', () => {
  const input = buildClaudeInput([{ role: 'user', content: 'Translate contrastive learning into Chinese.' }], true);
  for (const field of ['textType', 'translatedText', 'originalText', 'fullForm', 'otherMeanings']) assert.ok(input.includes(field));
});

let calls;
let prefs;
let authMethod;
let output;
let stopCount;
let firstChunk;
let stall;
let earlyExit;
globalThis.PathUtils = { profileDir: '/profile', join: (...parts) => parts.join('/'), isAbsolute: (p) => p.startsWith('/') };
globalThis.IOUtils = { makeDirectory: async () => {}, exists: async () => true };
globalThis.Zotero = { isWin: false };
globalThis.Ci = {};
globalThis.Cc = { '@mozilla.org/network/protocol-proxy-service;1': { getService: () => ({ proxyConfigType: 5 }) } };
globalThis.__claudePrefs = {
  get: (key) => prefs[key],
  set: (key, value) => {
    prefs[key] = value;
  },
};
globalThis.ChromeUtils = {
  importESModule: () => ({
    Subprocess: {
      getEnvironment: () => ({ HOME: '/user', HTTPS_PROXY: 'http://proxy', ANTHROPIC_API_KEY: 'must-not-leak' }),
      call: async (options) => {
        calls.push(options);
        const args = options.arguments;
        let chunks = args.includes('--version')
          ? ['2.1.168 (Claude Code)']
          : args.includes('--help')
            ? [REQUIRED_CLAUDE_FLAGS.join(' ')]
            : args.includes('auth')
              ? [JSON.stringify({ loggedIn: true, authMethod, subscriptionType: 'pro' })]
              : [...output];
        const discovery = args.includes('-p') && !args.includes('--model');
        if (discovery) chunks = [initializeResponse(cliModels).slice(0, 40), initializeResponse(cliModels).slice(40) + '\n'];
        const inference = args.includes('-p') && !discovery;
        const exited = inference && earlyExit;
        if (exited) chunks = [];
        const stderr = exited ? [earlyExit] : [];
        const closed = async () => {
          throw new Error('File closed');
        };
        let wake;
        let killed = false;
        // Agent turns: a { waitFor } chunk holds stdout until the host has written a matching line,
        // as the real CLI waits for a tool result before continuing.
        options.writes = [];
        const written = [];
        const waitForWrite = (text) =>
          new Promise((resolve) => {
            const check = () => (options.writes.some((w) => w.includes(text)) ? resolve() : written.push(check));
            check();
          });
        const child = {
          stdin: exited
            ? { write: closed, close: closed }
            : {
                write: async (input) => {
                  if (options.stdinClosed) throw new Error('File closed');
                  options.input = input;
                  options.writes.push(input);
                  written.splice(0).forEach((check) => check());
                },
                close: async () => {
                  options.stdinClosed = true;
                },
              },
          stdout: {
            readString: async () => {
              while (chunks.length && typeof chunks[0] === 'object') await waitForWrite(chunks.shift().waitFor);
              if (chunks.length) {
                const value = chunks.shift();
                if (inference) firstChunk?.();
                return value;
              }
              if (inference && stall && !killed)
                return new Promise((resolve) => {
                  wake = resolve;
                });
              return '';
            },
          },
          stderr: { readString: async () => stderr.shift() || '' },
          wait: async () => ({ exitCode: exited ? 1 : 0 }),
          kill: async () => {
            killed = true;
            stopCount++;
            wake?.('');
          },
        };
        return child;
      },
    },
  }),
};
let runtimeCode = stripTypeScriptTypes(await source('runtime'));
runtimeCode = runtimeCode.replace(
  /import \{ getPref, setPref \} from '[^']+';/,
  'const getPref = globalThis.__claudePrefs.get; const setPref = globalThis.__claudePrefs.set;'
);
runtimeCode = runtimeCode.replace("from './protocol'", `from '${protocolUrl}'`);
const runtime = await import(dataUrl(runtimeCode));
beforeEach(() => {
  calls = [];
  prefs = {};
  authMethod = 'claude.ai';
  output = [line(delta('answer')), line(result('answer'))];
  stopCount = 0;
  stall = false;
  firstChunk = undefined;
  earlyExit = undefined;
});

test('detects actual Claude Pro auth status shape and rejects API-key sessions', async () => {
  const info = await runtime.checkClaudeCode();
  assert.equal(info.plan, 'pro');
  assert.equal(calls.length, 3);
  authMethod = 'api_key';
  await assert.rejects(runtime.checkClaudeCode(), /subscription/);
});

test('runs a streamed request with current history and cleans up the child', async () => {
  const updates = [];
  const answer = await runtime.runClaudeCode('sonnet', 'stdin-content\n', undefined, async (text) => updates.push(text));
  assert.equal(answer.text, 'answer');
  const request = calls.find((c) => c.arguments.includes('-p'));
  assert.equal(request.input, 'stdin-content\n');
  assert.ok(!('ANTHROPIC_API_KEY' in request.environment));
  assert.equal(request.workdir, '/profile/zaibar/claude-code/workspace');
  assert.deepEqual(updates, ['answer']);
  assert.equal(stopCount, 4);
});

test('cancellation kills a stalled child and prevents further rendering', async () => {
  const controller = new AbortController();
  output = [line(delta('partial'))];
  stall = true;
  const updates = [];
  const pending = runtime.runClaudeCode('sonnet', 'input', controller.signal, async (text) => {
    updates.push(text);
    controller.abort();
  });
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(updates, ['partial']);
  assert.ok(stopCount >= 4);
});

test('already cancelled requests never start a process', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    runtime.runClaudeCode('sonnet', '', controller.signal, async () => {}),
    { name: 'AbortError' }
  );
  assert.equal(calls.length, 0);
});

test('malformed stream fails without falling back to an API provider', async () => {
  output = ['invalid\n'];
  await assert.rejects(
    runtime.runClaudeCode('sonnet', 'input', undefined, async () => {}),
    /invalid stream/
  );
  assert.equal(calls.filter((c) => c.arguments.includes('-p')).length, 1);
});

test('early CLI exit reports stderr instead of the closed stdin pipe', async () => {
  earlyExit = 'Error processing --setting-sources: Invalid setting source\n';
  await assert.rejects(
    runtime.runClaudeCode('sonnet', 'input', undefined, async () => {}),
    (error) => {
      assert.match(error.message, /code 1: Error processing --setting-sources/);
      assert.doesNotMatch(error.message, /File closed/);
      return true;
    }
  );
});

test('lists account models over stdin without a model request and stops the CLI', async () => {
  const models = await runtime.listClaudeCodeModels('/bin/claude');
  assert.deepEqual(
    models.map((m) => m.name),
    ['Claude Sonnet 4.6', 'Claude Opus 4.8', 'Claude Haiku 4.5']
  );
  const discovery = calls.at(-1);
  assert.ok(!discovery.arguments.includes('--model'));
  assert.equal(discovery.input, CLAUDE_INITIALIZE_REQUEST);
  assert.ok(!('ANTHROPIC_API_KEY' in discovery.environment));
  assert.equal(stopCount, 1);
});

test('Agent turn: declares the tool server, answers tool calls on stdin, and closes stdin after the result', async () => {
  const toolCall = mcpRequest('req-7', {
    method: 'tools/call',
    params: { name: 'read', arguments: { itemId: 1 }, _meta: { 'claudecode/toolUseId': 'toolu_7' } },
    jsonrpc: '2.0',
    id: 2,
  });
  output = [
    line(messageStart) + line(delta('Checking.')),
    line(toolCall),
    { waitFor: '"request_id":"req-7"' },
    line(messageStart) + line(delta('Done.')),
    line(result('Done.')),
  ];
  const server = {
    tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' } }],
    call: async () => ({ content: [{ type: 'text', text: 'page text' }] }),
  };
  const updates = [];
  const answer = await runtime.runClaudeCode('opus', 'stdin-content\n', undefined, async (text, segment) => updates.push(segment), undefined, server);
  assert.equal(answer.text, 'Checking.\n\nDone.');
  assert.equal(answer.segment, 'Done.');
  assert.deepEqual(updates.filter(Boolean), ['Checking.', 'Done.']);
  const request = calls.find((c) => c.arguments.includes('--model'));
  assert.equal(request.arguments[request.arguments.indexOf('--allowedTools') + 1], 'mcp__zotero');
  assert.deepEqual(JSON.parse(request.writes[0]).request, { subtype: 'initialize', sdkMcpServers: ['zotero'] });
  assert.equal(request.writes[1], 'stdin-content\n');
  const reply = JSON.parse(request.writes.find((w) => w.includes('req-7')));
  assert.deepEqual(reply.response, {
    subtype: 'success',
    request_id: 'req-7',
    response: { mcp_response: { jsonrpc: '2.0', id: 2, result: { content: [{ type: 'text', text: 'page text' }] } } },
  });
  assert.equal(request.stdinClosed, true);
});

test('Agent turn rejects control requests for other servers or purposes', async () => {
  output = [
    line({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Bash' } }),
    { waitFor: 'perm-1' },
    line(delta('ok')),
    line(result('ok')),
  ];
  const server = { tools: [], call: async () => assert.fail('must not run') };
  await runtime.runClaudeCode('opus', 'x\n', undefined, async () => {}, undefined, server);
  const reply = JSON.parse(calls.find((c) => c.arguments.includes('--model')).writes.find((w) => w.includes('perm-1')));
  assert.equal(reply.response.subtype, 'error');
});

test('all new TypeScript modules parse', async () => {
  for (const name of ['protocol', 'runtime', 'backend', 'settings', '../subscriptionTools']) assert.ok(stripTypeScriptTypes(await source(name)));
});

// Exercise the backend-to-UI contract without needing a running Zotero window.
let uiEvents = [];

let fakeResponse;
let capturedModel;
let capturedInput;
let capturedEffort;
globalThis.addon = { data: { userProviderConfigV2: { active: { providerId: 'claude-code-local', modelId: 'sonnet' } } } };
globalThis.__claudeBackendFixture = {
  prefs: { 'translate.thinkingDepth': 'minimum' },
  refreshes: [],
  efforts: { sonnet: ['low', 'medium', 'high', 'max'], opus: ['low', 'medium', 'high', 'xhigh', 'max'], haiku: [] },
  toolHooks: [],
  run: async (model, input, signal, onText, effort, server, options) => {
    capturedModel = model;
    capturedInput = input;
    capturedEffort = effort;
    globalThis.__claudeBackendFixture.server = server;
    globalThis.__claudeBackendFixture.runOptions = options;
    if (globalThis.__claudeBackendFixture.agentRun) return globalThis.__claudeBackendFixture.agentRun(onText, options);
    if (fakeResponse instanceof Error) throw fakeResponse;
    await onText(fakeResponse.text, fakeResponse.text);
    return { segment: fakeResponse.text, ...fakeResponse };
  },
  // Stand-in for ClaudeLiveProcess: records launches and forwards turns to `run`.
  opens: [],
  onOpen: undefined,
  onEnd: undefined,
  Live: class {
    static async open(key, model, effort, agent, webSearch, signal) {
      const live = new this();
      Object.assign(live, { key, model, effort, agent, webSearch, dead: false, busy: false, context: undefined });
      globalThis.__claudeBackendFixture.opens.push(live);
      if (globalThis.__claudeBackendFixture.onOpen) await globalThis.__claudeBackendFixture.onOpen(live, signal);
      return live;
    }
    matches(key, context) {
      return !this.dead && !this.busy && this.key === key && this.context === context;
    }
    kill() {
      this.dead = true;
      this.busy = false;
    }
    async run(input, signal, onText, server, onToolEvent) {
      this.busy = true;
      try {
        return await globalThis.__claudeBackendFixture.run(this.model, input, signal, onText, this.effort, server, { webSearch: true, onToolEvent });
      } catch (error) {
        this.dead = true;
        throw error;
      } finally {
        this.busy = false;
      }
    }
  },
  tools: (session, signal, messages, beforeTool) => {
    globalThis.__claudeBackendFixture.toolHooks.push(beforeTool);
    return { tools: [{ name: 'read' }], call: async () => ({ content: [] }) };
  },
  beginTurnDisplay: (session, _backend, token) => {
    uiEvents.push('start');
    const segments = [];
    const active = new Map();
    const chunks = {
      closed: false,
      push(chunk) {
        if (this.closed) return;
        if (chunk.type === 'text-start') {
          active.set(chunk.id, '');
        } else if (chunk.type === 'text-delta') {
          const prev = active.get(chunk.id) ?? '';
          const next = prev + chunk.delta;
          active.set(chunk.id, next);
          const idx = segments.findIndex((s) => s.id === chunk.id);
          if (idx >= 0) segments[idx].text = next;
          else segments.push({ id: chunk.id, text: next });
          uiEvents.push(['update', segments.map((s) => s.text).join('\n\n'), next, false]);
        } else if (chunk.type === 'text-end') {
          const cur = active.get(chunk.id);
          active.delete(chunk.id);
          if (cur) {
            uiEvents.push(['update', segments.map((s) => s.text).join('\n\n'), cur, true]);
          }
        } else if (chunk.type === 'tool-input-available') {
          uiEvents.push(['toolStart', chunk.toolName, chunk.toolCallId]);
        } else if (chunk.type === 'tool-output-available' || chunk.type === 'tool-output-error') {
          uiEvents.push(['toolEnd', chunk.toolName ?? '', chunk.toolCallId]);
        }
      },
      pushTranslation(_id, payload) {
        uiEvents.push(['translation', payload.data]);
      },
      flushBuffered() {},
      finish() {
        this.closed = true;
      },
      abort() {
        this.closed = true;
      },
      fail() {
        this.closed = true;
      },
    };
    const runner = { chunks, done: Promise.resolve({}), getLatestSnapshot: () => ({}) };
    if (session?.pending) session.pending.streamRunner = runner;
    return {
      messageId: 'msg-1',
      token,
      runner,
      async finish(opts = {}) {
        if (!chunks.closed) {
          for (const [id, text] of active.entries()) {
            if (text) uiEvents.push(['update', segments.map((s) => s.text).join('\n\n'), text, true]);
            active.delete(id);
          }
          chunks.closed = true;
        }
        if (opts.error !== undefined) {
          uiEvents.push(['error', opts.error]);
        } else {
          uiEvents.push(['end', opts.usage, opts.aborted]);
          globalThis.__claudeBackendFixture.onEnd?.(session, opts.usage, opts.aborted);
        }
        return { answerMarkdown: segments.map((s) => s.text).join('\n\n') };
      },
    };
  },
  CumulativeTextAdapter: class {
    constructor(chunks, prefix = 'seg') {
      this.chunks = chunks;
      this.prefix = prefix;
      this.seq = 0;
      this.id = undefined;
      this.emitted = '';
    }
    pushSnapshot(snapshot) {
      if (!snapshot || snapshot === this.emitted) return;
      if (!this.id) {
        this.id = `${this.prefix}:${++this.seq}`;
        this.chunks.push({ type: 'text-start', id: this.id });
      }
      if (snapshot.startsWith(this.emitted)) {
        const delta = snapshot.slice(this.emitted.length);
        if (delta) {
          this.emitted = snapshot;
          this.chunks.push({ type: 'text-delta', id: this.id, delta });
        }
        return;
      }
      this.chunks.push({ type: 'text-end', id: this.id });
      this.id = `${this.prefix}:${++this.seq}`;
      this.emitted = snapshot;
      this.chunks.push({ type: 'text-start', id: this.id });
      this.chunks.push({ type: 'text-delta', id: this.id, delta: snapshot });
    }
    splitSegment() {
      if (this.id) {
        this.chunks.push({ type: 'text-end', id: this.id });
        this.id = undefined;
        this.emitted = '';
      }
    }
  },
  toTranslationData: (value) => ({
    textType: value.textType,
    originalText: value.originalText,
    translatedText: value.translatedText,
    pos: value.pos,
    pronunciation: value.pronunciation,
    explanation: value.explanation,
    fullForm: value.fullForm,
    otherMeanings: value.otherMeanings ?? [],
    examples: value.examples ?? [],
  }),
  normalize: (value) => (value?.textType && value?.translatedText ? value : undefined),
};
let backendCode = stripTypeScriptTypes(await source('backend'));
backendCode = backendCode.replace(
  /import \{ publishSubscriptionTranslation, isCancelledTurn \} from '[^']+';/,
  stripTypeScriptTypes(await source('../subscriptionTurn'))
);
backendCode = backendCode.replace(
  /import \{ normalizeTranslationResultCandidate[^;]+;/,
  'const normalizeTranslationResultCandidate = globalThis.__claudeBackendFixture.normalize;'
);
backendCode = backendCode.replace(
  /import \{ toTranslationData [^;]+;/,
  'const toTranslationData = globalThis.__claudeBackendFixture.toTranslationData;'
);
backendCode = backendCode.replace(/import \{ beginTurnDisplay[^;]+;/, 'const beginTurnDisplay = globalThis.__claudeBackendFixture.beginTurnDisplay;');
backendCode = backendCode.replace(
  /import \{ CumulativeTextAdapter \} from '[^']+';/,
  'const { CumulativeTextAdapter } = globalThis.__claudeBackendFixture;'
);
backendCode = backendCode.replace("from './protocol'", `from '${protocolUrl}'`);
backendCode = backendCode.replace(
  /import \{ ClaudeLiveProcess, runClaudeCode \} from '[^']+';/,
  'const runClaudeCode = globalThis.__claudeBackendFixture.run; const ClaudeLiveProcess = globalThis.__claudeBackendFixture.Live;'
);
backendCode = backendCode.replace(/import \{ contextFingerprint \} from '[^']+';/, 'const contextFingerprint = (value) => JSON.stringify(value);');
backendCode = backendCode.replace(/import \{ getPref \} from '[^']+';/, 'const getPref = (key) => globalThis.__claudeBackendFixture.prefs[key];');
backendCode = backendCode.replace(
  /import \{ claudeCodeEfforts, refreshClaudeCodeModels \} from '[^']+';/,
  'const claudeCodeEfforts = (id) => globalThis.__claudeBackendFixture.efforts[id] ?? []; const refreshClaudeCodeModels = async (...a) => { globalThis.__claudeBackendFixture.refreshes.push(a); };'
);
backendCode = backendCode.replace(
  /import \{ zoteroToolServer \} from '[^']+';/,
  'const zoteroToolServer = (...a) => globalThis.__claudeBackendFixture.tools(...a);'
);
const { streamClaudeCode, stopClaudeLiveProcesses } = await import(dataUrl(backendCode));
let sessionCount = 0;
const session = (mode = 'normal', extra = {}) => ({
  ensureRequestToken() {
    return { sessionId: this.id, requestId: this.pending.requestId ?? 1, pending: this.pending, abortController: this.pending.abortController };
  },
  id: `chat-${++sessionCount}`,
  conversationHistory: [],
  pending: { abortController: new AbortController() },
  effectiveChatMode: mode,
  thinkingEffort: 'none',
  ...extra,
});
beforeEach(() => {
  uiEvents = [];
  capturedModel = undefined;
  capturedInput = undefined;
  capturedEffort = undefined;
  globalThis.__claudeBackendFixture.prefs['translate.thinkingDepth'] = 'minimum';
  fakeResponse = {
    text: 'answer',
    usage: { input_tokens: 2, cache_read_input_tokens: 3, output_tokens: 4 },
    path: '/bin/claude',
    version: '2.1.302',
  };
  globalThis.__claudeBackendFixture.refreshes = [];
  globalThis.__claudeBackendFixture.onOpen = undefined;
  globalThis.__claudeBackendFixture.onEnd = undefined;
});

test('backend renders final text and reports usage through the existing UI', async () => {
  fakeResponse.usage.cache_creation_input_tokens = 5;
  await streamClaudeCode([{ role: 'user', content: 'question' }], session('full-text'));
  assert.equal(capturedModel, 'sonnet');
  assert.match(capturedInput, /question/);
  assert.deepEqual(uiEvents.at(-1), [
    'end',
    { promptTokens: 10, completionTokens: 4, totalTokens: 14, cachedTokens: 3, cacheWriteTokens: 5 },
    undefined,
  ]);
  assert.ok(uiEvents.some((event) => event[0] === 'update'));
  // Every successful reply lets the menu catch up with the CLI version that answered.
  assert.deepEqual(globalThis.__claudeBackendFixture.refreshes, [['/bin/claude', '2.1.302']]);
});

test('translation model override reaches the translation renderer without streaming JSON into chat', async () => {
  fakeResponse = { text: '```json\n{"textType":"text","translatedText":"对比学习"}\n```' };
  await streamClaudeCode([{ role: 'user', content: 'contrastive learning' }], session(), {
    modelKey: 'claude-code-local::haiku',
    selectedText: 'contrastive learning',
  });
  assert.equal(capturedModel, 'haiku');
  assert.ok(uiEvents.some((event) => event[0] === 'translation'));
  assert.ok(!uiEvents.some((event) => event[0] === 'update'));
});

test('chat effort reaches the CLI only when the selected model supports it', async () => {
  await streamClaudeCode([{ role: 'user', content: 'q' }], session('normal', { claudeThinkingEffort: 'max' }));
  assert.equal(capturedEffort, 'max');
  // The generic chat effort is used until a Claude-specific level is picked.
  await streamClaudeCode([{ role: 'user', content: 'q' }], session('normal', { thinkingEffort: 'high' }));
  assert.equal(capturedEffort, 'high');
  // Sonnet has no xhigh; Codex-only or "none" levels fall back to the CLI default.
  await streamClaudeCode([{ role: 'user', content: 'q' }], session('normal', { claudeThinkingEffort: 'xhigh' }));
  assert.equal(capturedEffort, undefined);
  await streamClaudeCode([{ role: 'user', content: 'q' }], session());
  assert.equal(capturedEffort, undefined);
  // A one-off override (e.g. retry with another effort) wins.
  const overridden = session('normal', { claudeThinkingEffort: 'low' });
  overridden.pending.thinkingEffortOverride = 'medium';
  await streamClaudeCode([{ role: 'user', content: 'q' }], overridden);
  assert.equal(capturedEffort, 'medium');
});

test('translation uses the lowest level unless it follows the chat, and Haiku sends none', async () => {
  fakeResponse = { text: '{"textType":"text","translatedText":"x"}' };
  const chat = session('normal', { claudeThinkingEffort: 'max' });
  await streamClaudeCode([{ role: 'user', content: 'w' }], chat, { modelKey: 'claude-code-local::opus', selectedText: 'w' });
  assert.equal(capturedEffort, 'low');
  globalThis.__claudeBackendFixture.prefs['translate.thinkingDepth'] = 'follow-chat';
  await streamClaudeCode([{ role: 'user', content: 'w' }], chat, { modelKey: 'claude-code-local::opus', selectedText: 'w' });
  assert.equal(capturedEffort, 'max');
  await streamClaudeCode([{ role: 'user', content: 'w' }], chat, { modelKey: 'claude-code-local::haiku', selectedText: 'w' });
  assert.equal(capturedEffort, undefined);
});

test('forwards every short text delta to the shared stream renderer', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  fixture.agentRun = async (onText) => {
    for (const text of ['The', 'The method', 'The method uses', 'The method uses EEG.']) await onText(text, text);
    return { text: 'The method uses EEG.', segment: 'The method uses EEG.', path: '/bin/claude', version: '1.0.0' };
  };

  try {
    await streamClaudeCode([{ role: 'user', content: 'q' }], session('normal'));
  } finally {
    fixture.agentRun = undefined;
  }
  const updates = uiEvents.filter((event) => event[0] === 'update');
  assert.deepEqual(
    updates.filter((event) => !event[3]).map((event) => event[1]),
    ['The', 'The method', 'The method uses', 'The method uses EEG.']
  );
});

test('Agent mode runs with the Zotero tools and renders text after a tool below its card', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  fixture.agentRun = async (onText) => {
    await onText('Checking the paper', 'Checking the paper');
    await onText('Checking the paper.', 'Checking the paper.'); // small delta, may be throttled by the UI
    await fixture.toolHooks.at(-1)(); // a tool call starts
    await fixture.toolHooks.at(-1)(); // a second, parallel call: nothing left to flush
    await onText('Checking the paper.', ''); // next message, no text yet
    await onText('Checking the paper.\n\nDone.', 'Done.');
    return { text: 'Checking the paper.\n\nDone.', segment: 'Done.', path: '/bin/claude', version: '2.1.302' };
  };
  try {
    await streamClaudeCode([{ role: 'user', content: 'find it' }], session('agent'));
    assert.ok(fixture.server?.tools.length, 'tool server passed to the CLI');
    const updates = uiEvents.filter((event) => event[0] === 'update');
    // Before the tool card: the full pre-tool text, forced, exactly once.
    assert.deepEqual(
      updates.filter((u) => u[3] && u[2] === 'Checking the paper.'),
      [['update', 'Checking the paper.', 'Checking the paper.', true]]
    );
    assert.ok(!updates.some((u) => u[2] === ''), 'an empty new message renders nothing');
    assert.deepEqual(updates.at(-1), ['update', 'Checking the paper.\n\nDone.', 'Done.', true]);
    assert.equal(uiEvents.at(-1)[0], 'end');
  } finally {
    fixture.agentRun = undefined;
  }
  // Normal mode enables WebSearch without Zotero tools; translations disable both.
  await streamClaudeCode([{ role: 'user', content: 'q' }], session('normal'));
  assert.equal(fixture.server, undefined);
  assert.equal(fixture.runOptions?.webSearch, true);
  fakeResponse = { text: '{"textType":"text","translatedText":"x"}' };
  await streamClaudeCode([{ role: 'user', content: 'w' }], session('agent'), { selectedText: 'w' });
  assert.equal(fixture.server, undefined);
  assert.equal(fixture.runOptions?.webSearch, false);
});

test('backend cancellation uses aborted completion and leaves no success event', async () => {
  fakeResponse = new DOMException('Cancelled', 'AbortError');
  await streamClaudeCode([{ role: 'user', content: 'question' }], session());
  assert.deepEqual(uiEvents.at(-1), ['end', undefined, true]);
});

test('later turns of a chat reuse its CLI process and send only the new message', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  const chat = session('normal');
  const system = { role: 'system', content: 'You read papers.' };
  await streamClaudeCode([system, { role: 'user', content: 'first question' }], chat);
  const opened = fixture.opens.length;
  assert.match(capturedInput, /\[Conversation role: system\][\s\S]*first question/);
  await streamClaudeCode(
    [system, { role: 'user', content: 'first question' }, { role: 'assistant', content: 'answer' }, { role: 'user', content: 'second question' }],
    chat
  );
  assert.equal(fixture.opens.length, opened, 'no new process');
  assert.deepEqual(JSON.parse(capturedInput).message.content, [{ type: 'text', text: 'second question' }]);
  assert.equal(uiEvents.at(-1)[0], 'end');
});

test('a chat starts a new CLI process with the whole history when settings, system prompt or history change', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  const chat = session('normal', { claudeThinkingEffort: 'low' });
  const turn = (system = 'You read papers.') => [
    { role: 'system', content: system },
    { role: 'user', content: 'q' },
  ];
  await streamClaudeCode(turn(), chat);
  let opened = fixture.opens.length;
  const restarted = () => {
    assert.equal(fixture.opens.length, ++opened, 'a new process');
    assert.ok(fixture.opens.at(-2).dead, 'the old process is closed');
    assert.match(capturedInput, /Zotero AI Bar, in chronological order/, 'the whole conversation is sent');
  };
  chat.claudeThinkingEffort = 'high';
  await streamClaudeCode(turn(), chat);
  restarted();
  chat.effectiveChatMode = 'agent';
  await streamClaudeCode(turn(), chat);
  restarted();
  await streamClaudeCode(turn('You read papers in full.'), chat);
  restarted();
  chat.conversationHistory = [{ role: 'user', content: 'edited' }];
  await streamClaudeCode(turn('You read papers in full.'), chat);
  restarted();
});

test('after a failed or cancelled turn the next turn starts a new CLI process', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  const chat = session('normal');
  // Each request gets its own abort controller, as in AI Bar.
  const ask = () => {
    chat.pending.abortController = new AbortController();
    return streamClaudeCode([{ role: 'user', content: 'q' }], chat);
  };
  await ask();
  const opened = fixture.opens.length;
  fakeResponse = new Error('quota reached');
  await ask();
  assert.equal(uiEvents.at(-1)[0], 'error');
  fakeResponse = { text: 'answer', usage: {}, path: '/bin/claude', version: '2.1.302' };
  await ask();
  assert.equal(fixture.opens.length, opened + 1);
  fakeResponse = new DOMException('Cancelled', 'AbortError');
  await ask();
  fakeResponse = { text: 'answer', usage: {}, path: '/bin/claude', version: '2.1.302' };
  await ask();
  assert.equal(fixture.opens.length, opened + 2);
});

test('translation never uses or replaces the chat process', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  const chat = session('normal');
  await streamClaudeCode([{ role: 'user', content: 'q' }], chat);
  const live = fixture.opens.at(-1);
  fakeResponse = { text: '{"textType":"text","translatedText":"x"}' };
  await streamClaudeCode([{ role: 'user', content: 'w' }], chat, { selectedText: 'w' });
  assert.equal(fixture.opens.at(-1), live);
  assert.ok(!live.dead);
});

test('cancelling while opening a kept process kills it immediately without leaking', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  const chat = session('normal');
  let openedLive;
  fixture.onOpen = (live) => {
    openedLive = live;
    chat.pending.abortController.abort();
  };
  await streamClaudeCode([{ role: 'user', content: 'q' }], chat);
  assert.ok(openedLive?.dead, 'aborted process must be killed immediately');
  assert.deepEqual(uiEvents.at(-1), ['end', undefined, true]);
});

test('evicts the least-recently-used idle process above the cap and stopClaudeLiveProcesses clears all', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  stopClaudeLiveProcesses();
  const c1 = session('normal');
  const c2 = session('normal');
  const c3 = session('normal');
  const c4 = session('normal');
  const turn = [{ role: 'user', content: 'q' }];
  await streamClaudeCode(turn, c1);
  const l1 = fixture.opens.at(-1);
  await streamClaudeCode(turn, c2);
  const l2 = fixture.opens.at(-1);
  await streamClaudeCode(turn, c3);
  const l3 = fixture.opens.at(-1);
  // Touch c1 so c2 becomes the oldest idle process.
  await streamClaudeCode([...turn, { role: 'assistant', content: 'answer' }, { role: 'user', content: 'q2' }], c1);
  assert.ok(!l1.dead && !l2.dead && !l3.dead);
  await streamClaudeCode(turn, c4);
  const l4 = fixture.opens.at(-1);
  assert.ok(l2.dead, 'oldest idle process is evicted when opening a 4th chat');
  assert.ok(!l1.dead && !l3.dead && !l4.dead, 'recently used processes stay warm');
  stopClaudeLiveProcesses();
  assert.ok(l1.dead && l3.dead && l4.dead);
});

test('discards the kept process when history sync merges extra turns during onLLMStreamEndV2', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  stopClaudeLiveProcesses();
  const chat = session('normal');
  const q1 = { role: 'user', content: 'first question' };
  chat.pending.userMessage = q1;
  fixture.onEnd = (s) => {
    // Simulate WebDAV sync reconciling an unseen remote turn before the current turn.
    s.conversationHistory = [
      { role: 'user', content: 'from another device' },
      { role: 'assistant', content: 'remote reply' },
      q1,
      { role: 'assistant', content: 'answer' },
    ];
  };
  await streamClaudeCode([{ role: 'system', content: 'You read papers.' }, q1], chat);
  const firstProcess = fixture.opens.at(-1);
  assert.ok(firstProcess.dead, 'process must be discarded when synced remote turns were merged');

  fixture.onEnd = undefined;
  const q2 = { role: 'user', content: 'second question' };
  chat.pending.userMessage = q2;
  await streamClaudeCode([{ role: 'system', content: 'You read papers.' }, ...chat.conversationHistory, q2], chat);
  assert.notEqual(fixture.opens.at(-1), firstProcess, 'next turn starts a fresh process');
  assert.match(capturedInput, /from another device/, 'fresh process receives the merged remote history');
  stopClaudeLiveProcesses();
});

test('allows a 4th concurrent active chat without self-evicting and trims idle processes afterward', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  stopClaudeLiveProcesses();
  const releases = [];
  fixture.agentRun = undefined;
  const originalRun = fixture.run;
  fixture.run = async (model, input, signal, onText, effort, server, options) => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    releases.push(release);
    await gate;
    return originalRun(model, input, signal, onText, effort, server, options);
  };
  try {
    const chats = [session('normal'), session('normal'), session('normal'), session('normal')];
    const turns = chats.map((c, i) => streamClaudeCode([{ role: 'user', content: `q${i}` }], c));
    for (let i = 0; i < 40 && releases.length < 4; i++) await new Promise((r) => globalThis.setTimeout(r, 5));
    assert.equal(releases.length, 4, 'all 4 concurrent chats entered run without self-eviction');
    const opened = fixture.opens.slice(-4);
    assert.ok(
      opened.every((live) => !live.dead),
      'none of the 4 concurrent active processes was evicted while running'
    );
    for (const release of releases) release();
    await Promise.all(turns);
    assert.equal(opened.filter((live) => !live.dead).length, 3, 'idle processes shrink back to the cap once turns finish');
  } finally {
    fixture.run = originalRun;
    stopClaudeLiveProcesses();
  }
});

test('stopClaudeLiveProcesses while opening kills the newly opened process instead of caching it', async () => {
  const fixture = globalThis.__claudeBackendFixture;
  stopClaudeLiveProcesses();
  const chat = session('normal');
  let openedLive;
  fixture.onOpen = (live) => {
    openedLive = live;
    stopClaudeLiveProcesses();
  };
  await streamClaudeCode([{ role: 'user', content: 'q' }], chat);
  assert.ok(openedLive?.dead, 'process opened across stopClaudeLiveProcesses must be killed');
  assert.equal(uiEvents.at(-1)[0], 'error');
});

test('invalid translation is reported instead of saving an empty successful answer', async () => {
  fakeResponse = { text: 'not JSON' };
  await streamClaudeCode([{ role: 'user', content: 'word' }], session(), { selectedText: 'word' });
  assert.equal(uiEvents.at(-1)[0], 'error');
  assert.ok(!uiEvents.some((event) => event[0] === 'end'));
});

let savedConfig;
let listCalls = 0;
globalThis.__claudeSettingsFixture = {
  save: async (config) => {
    savedConfig = config;
  },
  stop: async () => {},
  get: (key) => prefs[key],
  set: (key, value) => {
    prefs[key] = value;
  },
  list: async () => {
    listCalls++;
    return claudeCodeModels(cliModels);
  },
};
let settingsCode = stripTypeScriptTypes(await source('settings'));
settingsCode = settingsCode.replace(
  /import \{ (getModelIconPath|installSubscriptionCli|createSubscriptionRuntimeSettings|CardModelRow, setCardModelName|InlineButton|Icons) \} from '[^']+';/g,
  ''
);
settingsCode = settingsCode.replace(/import \{ getString \} from '[^']+';/, 'const getString = (key) => key;');
settingsCode = settingsCode.replace(
  /import \{ maskAccountEmail \} from '[^']+';/,
  'const maskAccountEmail = (email) => `${email[0]}***${email.slice(email.indexOf("@"))}`;'
);
settingsCode = settingsCode.replace(/import \{ saveV2Config[^;]+;/, 'const saveV2Config = globalThis.__claudeSettingsFixture.save;');
settingsCode = settingsCode.replace(
  /import \{ getPref, setPref \} from '[^']+';/,
  'const { get: getPref, set: setPref } = globalThis.__claudeSettingsFixture;'
);
settingsCode = settingsCode.replace("from './protocol'", `from '${protocolUrl}'`);
settingsCode = settingsCode.replace(
  /import \{ checkClaudeCode, listClaudeCodeModels, stopClaudeCode \} from '[^']+';/,
  'const stopClaudeCode = globalThis.__claudeSettingsFixture.stop; const checkClaudeCode = async () => ({}); const listClaudeCodeModels = (...a) => globalThis.__claudeSettingsFixture.list(...a);'
);
const settings = await import(dataUrl(settingsCode));

test('enabling/removing Claude preserves other providers and clears stale active selection', async () => {
  const other = { providerId: 'openai', id: 'gpt', name: 'GPT', enabled: true };
  globalThis.addon.data.userProviderConfigV2 = {
    active: { providerId: 'openai', modelId: 'gpt' },
    addedProviders: { openai: { id: 'openai' } },
    addedModels: [other],
    env: { openai: { API_KEY: 'existing-key' } },
  };
  await settings.publishClaudeCodeModels();
  assert.equal(savedConfig.addedModels.length, 4);
  assert.equal(savedConfig.addedModels[0], other);
  assert.equal(savedConfig.active.providerId, 'openai');
  savedConfig.addedModels.find((m) => m.id === 'haiku').enabled = false;
  await settings.publishClaudeCodeModels(claudeCodeModels(cliModels));
  assert.equal(savedConfig.addedModels.length, 4);
  const opus = savedConfig.addedModels.find((m) => m.id === 'opus');
  assert.equal(opus.name, 'Claude Opus 4.8');
  assert.equal(opus.family, 'claude-opus');
  assert.deepEqual(opus.reasoningEfforts, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(savedConfig.addedModels.find((m) => m.id === 'haiku').enabled, false);
  globalThis.addon.data.userProviderConfigV2 = savedConfig;
  assert.deepEqual(settings.claudeCodeEfforts('sonnet'), ['low', 'medium', 'high', 'max']);
  assert.deepEqual(settings.claudeCodeEfforts('haiku'), []);
  assert.deepEqual(settings.claudeCodeEfforts(), []); // active model is OpenAI
  savedConfig.active = { providerId: 'claude-code-local', modelId: 'opus' };
  assert.equal(settings.claudeCodeEfforts().at(-1), 'max');
  savedConfig.active = { providerId: 'claude-code-local', modelId: 'sonnet' };
  await settings.disconnectClaudeCode();
  assert.deepEqual(savedConfig.addedModels, [other]);
  assert.equal(savedConfig.active, undefined);
  assert.equal(savedConfig.env.openai.API_KEY, 'existing-key');
  assert.equal(prefs['llm.modelId'], '');
});

test('re-reads the model list only when the CLI version changes', async () => {
  listCalls = 0;
  globalThis.addon.data.userProviderConfigV2 = { active: undefined, addedProviders: {}, addedModels: [], env: {} };
  await settings.refreshClaudeCodeModels('/bin/claude', '2.1.302');
  assert.equal(listCalls, 0, 'provider not enabled');
  await settings.publishClaudeCodeModels(); // enabled, with the old alias names
  prefs['claudeCode.modelsVersion'] = '2.1.168';
  // The first request after an upgrade refreshes; concurrent triggers share one read.
  await Promise.all([settings.refreshClaudeCodeModels('/bin/claude', '2.1.302'), settings.refreshClaudeCodeModels('/bin/claude', '2.1.302')]);
  assert.equal(listCalls, 1);
  assert.equal(prefs['claudeCode.modelsVersion'], '2.1.302');
  assert.equal(savedConfig.addedModels.find((m) => m.id === 'opus').name, 'Claude Opus 4.8');
  await settings.refreshClaudeCodeModels('/bin/claude', '2.1.302');
  assert.equal(listCalls, 1, 'same version: no extra CLI launch');
  // The model dialog forces a refresh; a failed read keeps the list and retries later.
  const list = globalThis.__claudeSettingsFixture.list;
  globalThis.__claudeSettingsFixture.list = async () => {
    listCalls++;
    throw new Error('timed out');
  };
  prefs['claudeCode.modelsVersion'] = '2.1.168';
  await assert.rejects(settings.refreshClaudeCodeModels('/bin/claude', '2.1.302'), /timed out/);
  assert.equal(prefs['claudeCode.modelsVersion'], '2.1.168');
  assert.equal(savedConfig.addedModels.filter((m) => m.providerId === 'claude-code-local').length, 3);
  globalThis.__claudeSettingsFixture.list = list;
  await settings.refreshClaudeCodeModels('/bin/claude', '2.1.168', true);
  assert.equal(listCalls, 3);
  // Aborting an open refresh detaches it immediately without saving stale models or blocking a follow-up refresh.
  const abortController = new AbortController();
  let releaseStalled;
  globalThis.__claudeSettingsFixture.list = (_cmd, signal) =>
    new Promise((resolve, reject) => {
      listCalls++;
      releaseStalled = () => resolve(claudeCodeModels(cliModels));
      signal?.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
    });
  const pendingRefresh = settings.refreshClaudeCodeModels('/bin/claude', '2.1.999', true, abortController.signal);
  abortController.abort();
  await assert.rejects(pendingRefresh, { name: 'AbortError' });
  releaseStalled?.();
  assert.equal(prefs['claudeCode.modelsVersion'], '2.1.168');
  globalThis.__claudeSettingsFixture.list = list;
  await settings.refreshClaudeCodeModels('/bin/claude', '2.1.352', true);
  assert.equal(listCalls, 5);
  assert.equal(prefs['claudeCode.modelsVersion'], '2.1.352');
  assert.equal(settings.claudeCodeHeadDetails(false).message, 'subscription-claude-not-logged-in');
  prefs['claudeCode.modelsVersion'] = '2.1.352 (Claude Code)';
  assert.equal(settings.claudeCodeHeadDetails(true).runtime, 'claude-code 2.1.352');
});

// Agent tool server: the shared Zotero handlers with UI and Zotero access stubbed.
const toolEvents = [];
let executions = [];
const toolDef = (description, execute, parse = (x) => x) => ({
  description,
  inputSchema: { parse, jsonSchema: { type: 'object', description } },
  execute,
});
const defaultAskUser = async () => [{ question: 'q', selectedOptions: ['A'] }];
let askUser = defaultAskUser;
globalThis.__claudeToolsFixture = {
  definitions: () => ({
    read: toolDef(
      'Read',
      async (input) => {
        executions.push(['read', input]);
        return { text: 'page' };
      },
      (x) => {
        if (typeof x.itemId !== 'number') throw new Error('itemId must be a number');
        return x;
      }
    ),
    ask_user: toolDef('Ask', askUser),
    translate: toolDef('Translate', async (input) => input),
    capture_page: toolDef('Capture', async () => ({ pageNumber: 2, dataUrl: 'data:image/png;base64,iVBORw0KGgo=' })),
    add_paper: toolDef('Add', async (input) => {
      executions.push(['add_paper', input]);
      return { added: true };
    }),
  }),
  asSchema: (schema) => ({ jsonSchema: schema.jsonSchema }),
  start: (_session, ui) => toolEvents.push(['start', ui.toolName, ui.toolCallId]),
  end: (_session, ui) => toolEvents.push(['end', ui.toolName, ui.output?.error ? 'error' : (ui.output?.translatedText ?? 'ok')]),
};
let toolsCode = stripTypeScriptTypes(await source('../subscriptionTools'));
toolsCode = toolsCode.replace(/import [^;]*splitToolPictures[^;]*;/, stripTypeScriptTypes(await source('../../utils/toolPictures')));
toolsCode = toolsCode.replace(/import \{ asSchema[^;]+;/, 'const asSchema = (...a) => globalThis.__claudeToolsFixture.asSchema(...a);');
toolsCode = toolsCode.replace(
  /import \{ createAgentToolsContext, executeSharedTool, getSharedToolDefinitions \} from '[^']+';/,
  `const getSharedToolDefinitions = () => globalThis.__claudeToolsFixture.definitions();
const createAgentToolsContext = (session, opts) => ({
  read: { sessionKind: session?.kind ?? 'article', defaultItemId: session?.itemId },
  grep: { sessionKind: session?.kind ?? 'article', defaultItemId: session?.itemId },
  capture_page: { sessionKind: session?.kind ?? 'article', defaultItemId: session?.itemId, imageSupport: opts?.imageSupport ?? true },
  ask_user: { askUser: async () => [] },
  add_paper: {},
});
const executeSharedTool = async (def, raw, opts) => def.execute(def.inputSchema.parse(raw), { context: opts.context, abortSignal: opts.abortSignal, toolCallId: opts.toolCallId, messages: opts.messages });`
);
toolsCode = toolsCode.replace(/import type \{ ChatUIMessageChunk \} from '[^']+';/, '');
const tools = await import(dataUrl(toolsCode));

const recordToolChunk = (chunk) => {
  if (chunk.type === 'tool-input-available') toolEvents.push(['start', chunk.toolName, chunk.toolCallId]);
  else if (chunk.type === 'tool-output-available')
    toolEvents.push(['end', chunk.toolName, chunk.output?.error ? 'error' : (chunk.output?.translatedText ?? 'ok')]);
  else if (chunk.type === 'tool-output-error') toolEvents.push(['end', chunk.toolName ?? 'tool', 'error']);
};

test('tool server lists the shared Zotero tools and validates arguments before running them', async () => {
  toolEvents.length = 0;
  executions = [];
  const flushes = [];
  const server = tools.zoteroToolServer({}, undefined, [], async () => flushes.push('flush'), recordToolChunk);
  assert.deepEqual(
    server.tools.map((t) => t.name),
    ['read', 'ask_user', 'translate', 'capture_page', 'add_paper']
  );
  assert.deepEqual(server.tools[0].inputSchema, { type: 'object', description: 'Read' });
  assert.deepEqual(await server.call('read', { itemId: 1 }, 'toolu_1'), { content: [{ type: 'text', text: '{"text":"page"}' }] });
  const bad = await server.call('read', { itemId: 'x' }, 'toolu_2');
  assert.equal(bad.isError, true);
  assert.match(bad.content[0].text, /must be a number/);
  assert.deepEqual(executions, [['read', { itemId: 1 }]]);
  assert.deepEqual(toolEvents, [
    ['start', 'read', 'toolu_1'],
    ['end', 'read', 'ok'],
    ['start', 'read', 'toolu_2'],
    ['end', 'read', 'error'],
  ]);
  assert.equal(flushes.length, 2, 'text written so far is rendered before each tool card');
  assert.equal((await server.call('Bash', {}, 'x')).isError, true);
});

test('tool server: ask_user shows no tool box, translate forwards its result to the UI, capture_page returns the image', async () => {
  toolEvents.length = 0;
  const server = tools.zoteroToolServer({}, undefined, [], async () => {}, recordToolChunk);
  assert.match((await server.call('ask_user', { questions: [] }, 'a')).content[0].text, /selectedOptions/);
  await server.call('translate', { translatedText: '对比学习' }, 't');
  const page = await server.call('capture_page', { pageNumber: 2 }, 'c');
  assert.deepEqual(page.content[1], { type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgo=' });
  assert.ok(!page.content[0].text.includes('base64'), 'the image is not repeated as text');
  assert.deepEqual(toolEvents, [
    ['start', 'translate', 't'],
    ['end', 'translate', '对比学习'],
    ['start', 'capture_page', 'c'],
    ['end', 'capture_page', 'ok'],
  ]);
});

test('tool server serializes concurrent questions and keeps answers with their requests', async () => {
  const questions = [];
  let answer;
  askUser = ({ question }) =>
    new Promise((resolve) => {
      questions.push(question);
      answer = resolve;
    });
  try {
    const server = tools.zoteroToolServer({}, undefined, []);
    const first = server.call('ask_user', { question: 'First' }, 'first');
    const second = server.call('ask_user', { question: 'Second' }, 'second');
    await setImmediate();
    assert.deepEqual(questions, ['First']);
    answer([{ question: 'First', selectedOptions: ['A'] }]);
    assert.match((await first).content[0].text, /First/);
    await setImmediate();
    assert.deepEqual(questions, ['First', 'Second']);
    answer([{ question: 'Second', selectedOptions: ['B'] }]);
    assert.match((await second).content[0].text, /Second/);
  } finally {
    askUser = defaultAskUser;
  }
});

test('tool server: an identical add_paper runs once, a turn is capped at 30 calls, cancelled turns run nothing', async () => {
  executions = [];
  const server = tools.zoteroToolServer({}, undefined, []);
  const paper = { doi: '10.1/x', title: 'T' };
  const [first, second] = await Promise.all([server.call('add_paper', paper, '1'), server.call('add_paper', { ...paper }, '2')]);
  assert.equal(first, second);
  assert.equal(executions.filter(([name]) => name === 'add_paper').length, 1);
  for (let i = 0; i < 29; i++) await server.call('read', { itemId: i }, `r${i}`);
  const over = await server.call('read', { itemId: 99 }, 'r99');
  assert.equal(over.isError, true);
  assert.match(over.content[0].text, /limit/);
  const controller = new AbortController();
  controller.abort();
  executions = [];
  assert.equal((await tools.zoteroToolServer({}, controller.signal, []).call('read', { itemId: 1 }, 'x')).isError, true);
  assert.deepEqual(executions, []);
});

test('a kept process answers later turns from the new message only, on the same CLI', async () => {
  output = [
    { waitFor: 'first' },
    line(delta('one')),
    line(result('one')),
    { waitFor: 'second' },
    line(messageStart) + line(delta('two')),
    line({ ...result('two'), modelUsage: { 'claude-sonnet-5': { contextWindow: 200000 }, 'claude-haiku-4-5': { contextWindow: 100000 } } }),
  ];
  stall = true;
  const live = await runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true);
  const first = await live.run('first\n', undefined, async () => {});
  live.context = 'history-1';
  assert.ok(live.matches('key', 'history-1'));
  const updates = [];
  const second = await live.run('second\n', undefined, async (text) => updates.push(text));
  assert.equal(first.text, 'one');
  assert.equal(second.text, 'two');
  assert.equal(second.contextWindow, 200000, 'the context ring gets the window size, as with a one-off process');
  assert.equal(first.contextWindow, undefined);
  assert.deepEqual(updates, ['two']);
  const requests = calls.filter((c) => c.arguments.includes('--model'));
  assert.equal(requests.length, 1, 'one CLI process for both turns');
  assert.deepEqual(requests[0].writes, ['first\n', 'second\n']);
  assert.ok(!requests[0].stdinClosed, 'stdin stays open between turns');
  assert.ok(requests[0].arguments.includes('--no-session-persistence'));
  live.kill();
  assert.ok(live.dead);
  assert.ok(!live.matches('key', 'history-1'));
});

test('a kept process is reused only for the same settings and history', async () => {
  output = [{ waitFor: 'first' }, ...output];
  stall = true;
  const live = await runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true);
  await live.run('first\n', undefined, async () => {});
  live.context = 'history-1';
  assert.ok(live.matches('key', 'history-1'));
  assert.ok(!live.matches('other-model', 'history-1'), 'model, effort, mode or system prompt changed');
  assert.ok(!live.matches('key', 'history-edited'), 'history was cleared, edited or regenerated');
  live.kill();
});

test('cancelling a kept process ends it, so the next turn starts over', async () => {
  const controller = new AbortController();
  output = [{ waitFor: 'first' }, line(delta('partial'))];
  stall = true;
  const live = await runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true);
  await assert.rejects(
    live.run('first\n', controller.signal, async () => controller.abort()),
    { name: 'AbortError' }
  );
  assert.ok(live.dead);
  assert.ok(stopCount >= 1);
  await assert.rejects(
    live.run('second\n', undefined, async () => {}),
    /not available/
  );
});

test('a kept process that exits mid-turn reports the failure and is not reused', async () => {
  output = [{ waitFor: 'first' }, line(delta('partial'))];
  const live = await runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true);
  await assert.rejects(
    live.run('first\n', undefined, async () => {}),
    /without a final result/
  );
  assert.ok(live.dead);
  assert.ok(!live.matches('key', undefined));
});

test('a failed result ends the kept process', async () => {
  output = [{ waitFor: 'first' }, line({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'quota reached' })];
  stall = true;
  const live = await runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true);
  await assert.rejects(
    live.run('first\n', undefined, async () => {}),
    /quota reached/
  );
  assert.ok(live.dead);
});

test('a kept process refuses a second turn while one is running', async () => {
  output = [{ waitFor: 'first' }, line(delta('partial'))];
  stall = true;
  const live = await runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true);
  const running = live.run('first\n', undefined, async () => {});
  await assert.rejects(
    live.run('second\n', undefined, async () => {}),
    /not available/
  );
  live.kill();
  await assert.rejects(running, /stopped/);
});

test('Agent tools keep working across turns of a kept process', async () => {
  const toolCall = (id, toolUseId) =>
    mcpRequest(id, {
      method: 'tools/call',
      params: { name: 'read', arguments: { itemId: 1 }, _meta: { 'claudecode/toolUseId': toolUseId } },
      jsonrpc: '2.0',
      id: 2,
    });
  output = [
    { waitFor: 'first' },
    line(toolCall('req-1', 'toolu_1')),
    { waitFor: '"request_id":"req-1"' },
    line(delta('one')),
    line(result('one')),
    { waitFor: 'second' },
    line(toolCall('req-2', 'toolu_2')),
    { waitFor: '"request_id":"req-2"' },
    line(messageStart) + line(delta('two')),
    line(result('two')),
  ];
  stall = true;
  const server = (text) => ({
    tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' } }],
    call: async () => ({ content: [{ type: 'text', text }] }),
  });
  const live = await runtime.ClaudeLiveProcess.open('key', 'opus', undefined, true, true);
  assert.equal((await live.run('first\n', undefined, async () => {}, server('turn one'))).text, 'one');
  assert.equal((await live.run('second\n', undefined, async () => {}, server('turn two'))).text, 'two');
  const request = calls.find((c) => c.arguments.includes('--model'));
  assert.deepEqual(JSON.parse(request.writes[0]).request, { subtype: 'initialize', sdkMcpServers: ['zotero'] });
  assert.equal(request.writes.filter((w) => w.includes('"initialize"')).length, 1, 'initialized once');
  const reply = (id) => JSON.parse(request.writes.find((w) => w.includes(id))).response.response.mcp_response.result.content[0].text;
  assert.equal(reply('req-1'), 'turn one');
  assert.equal(reply('req-2'), 'turn two', "each turn's tools answer that turn");
  live.kill();
});

test('ClaudeLiveProcess.open honors AbortSignal and stopClaudeCode closes live processes', async () => {
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true, aborted.signal), { name: 'AbortError' });
  assert.equal(calls.filter((c) => c.arguments.includes('--model')).length, 0, 'an already-aborted open must not spawn the CLI');

  output = [{ waitFor: 'first' }, line(delta('ok')), line(result('ok'))];
  stall = true;
  const live = await runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true);
  await live.run('first\n', undefined, async () => {});
  assert.ok(!live.dead);
  await runtime.stopClaudeCode();
  assert.ok(live.dead, 'stopClaudeCode must kill tracked live processes');
});

test('stopClaudeCode during ClaudeLiveProcess.open kills any process that finishes launching', async () => {
  const originalImport = globalThis.ChromeUtils.importESModule;
  let launchedChild;
  globalThis.ChromeUtils.importESModule = (...args) => {
    const mod = originalImport(...args);
    const originalCall = mod.Subprocess.call;
    return {
      ...mod,
      Subprocess: {
        ...mod.Subprocess,
        call: async (options) => {
          const child = await originalCall(options);
          if (options.arguments.includes('--model')) {
            launchedChild = child;
            await runtime.stopClaudeCode();
          }
          return child;
        },
      },
    };
  };
  try {
    await assert.rejects(runtime.ClaudeLiveProcess.open('key', 'sonnet', undefined, false, true), /stopped/);
    assert.ok(launchedChild, 'launch ran before stopClaudeCode invalidated the epoch');
    assert.ok(stopCount >= 1, 'newly launched child was killed immediately after epoch mismatch');
  } finally {
    globalThis.ChromeUtils.importESModule = originalImport;
  }
});

test('ClaudeLiveProcess clears its per-turn tool server after a turn finishes', async () => {
  let toolCalls = 0;
  const toolCall = (id) =>
    mcpRequest(id, {
      method: 'tools/call',
      params: { name: 'read', arguments: { itemId: 1 }, _meta: { 'claudecode/toolUseId': id } },
      jsonrpc: '2.0',
      id: 2,
    });
  output = [{ waitFor: 'first' }, line(delta('done')), line(result('done')), line(toolCall('stray-idle')), { waitFor: '"request_id":"stray-idle"' }];
  stall = true;
  const server = {
    tools: [{ name: 'read', description: 'Read', inputSchema: { type: 'object' } }],
    call: async () => {
      toolCalls++;
      return { content: [{ type: 'text', text: 'should not run while idle' }] };
    },
  };
  const live = await runtime.ClaudeLiveProcess.open('key', 'opus', undefined, true, true);
  assert.equal((await live.run('first\n', undefined, async () => {}, server)).text, 'done');
  const request = calls.find((c) => c.arguments.includes('--model'));
  for (let i = 0; i < 40 && !request.writes.some((w) => w.includes('"stray-idle"')); i++) await new Promise((r) => globalThis.setTimeout(r, 10));
  const replyLine = request.writes.find((w) => w.includes('"stray-idle"'));
  assert.ok(replyLine, 'idle control request still receives an error response');
  assert.equal(JSON.parse(replyLine).response.subtype, 'error');
  assert.equal(toolCalls, 0, 'previous turn tool server must not be invoked while idle');
  live.kill();
});

test('opt-in custom CLI settings allow user settings and provider env while keeping tool/hook isolation', () => {
  const args = claudeArguments('deepseek-ai/DeepSeek-V3', undefined, false, false, true);
  assert.ok(args.includes('--setting-sources=user'));
  assert.ok(!args.includes('--setting-sources='));
  assert.ok(args.includes('--tools='));
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(args.includes('--no-session-persistence'));
  assert.ok(args.includes('--disable-slash-commands'));
  assert.ok(args.includes('--no-chrome'));
  assert.deepEqual(JSON.parse(args[args.indexOf('--settings') + 1]), { disableAllHooks: true, autoMemoryEnabled: false });
  assert.ok(claudeArguments('claude-3-5-sonnet@20241022', undefined, false, false, true).includes('claude-3-5-sonnet@20241022'));
  assert.throws(() => claudeArguments('--bare', undefined, false, false, true), /Invalid/);
  assert.ok(claudeDiscoveryArguments(true).includes('--setting-sources=user'));
  assert.ok(!claudeDiscoveryArguments(true).includes('--model'));

  const env = claudeEnvironment(
    {
      HOME: '/user',
      PATH: '/bin',
      ANTHROPIC_BASE_URL: 'https://relay.example/anthropic',
      ANTHROPIC_AUTH_TOKEN: 'tok-123',
      ANTHROPIC_API_KEY: 'sk-ant-123',
      CLAUDE_CODE_USE_BEDROCK: '1',
      AWS_REGION: 'us-east-1',
      CLAUDECODE: '1',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      OPENAI_API_KEY: 'must-stay-out',
      GITHUB_TOKEN: 'must-stay-out',
    },
    true
  );
  assert.deepEqual(env, {
    HOME: '/user',
    PATH: '/bin',
    ANTHROPIC_BASE_URL: 'https://relay.example/anthropic',
    ANTHROPIC_AUTH_TOKEN: 'tok-123',
    ANTHROPIC_API_KEY: 'sk-ant-123',
    CLAUDE_CODE_USE_BEDROCK: '1',
    AWS_REGION: 'us-east-1',
  });

  assert.throws(
    () => new ClaudeStream().push(line({ type: 'result', is_error: true, result: 'ANTHROPIC_AUTH_TOKEN=secret-token' })),
    (error) => {
      assert.doesNotMatch(error.message, /secret-token/);
      return true;
    }
  );
});

test('opt-in custom CLI settings include custom models and label custom-mapped aliases clearly', () => {
  const customList = [
    {
      value: 'default',
      resolvedModel: 'deepseek-flash[1m]',
      displayName: 'Default (recommended)',
      description: 'Use the default model (currently deepseek-flash[1m])',
      supportedEffortLevels: ['low', 'medium', 'high'],
    },
    {
      value: 'opus',
      resolvedModel: 'glm-5',
      displayName: 'glm-5',
      description: 'Custom Opus model',
    },
    {
      value: 'sonnet',
      resolvedModel: 'glm-4.7',
      displayName: 'glm-4.7',
      description: 'Custom Sonnet model',
    },
    {
      value: 'haiku',
      resolvedModel: 'glm-4.5-air',
      displayName: 'glm-4.5-air',
      description: 'Custom Haiku model',
    },
    {
      value: 'deepseek-ai/DeepSeek-V3',
      resolvedModel: 'deepseek-ai/DeepSeek-V3',
      displayName: 'deepseek-ai/DeepSeek-V3',
      description: 'Custom model',
      supportedEffortLevels: ['low', 'high'],
    },
    { value: '--bad', displayName: 'bad', description: 'Custom model' },
  ];
  const models = claudeCodeModels(customList, true);
  assert.deepEqual(
    models.map((m) => [m.id, m.name]),
    [
      ['default', 'Default (deepseek-flash[1m])'],
      ['opus', 'Opus (glm-5)'],
      ['sonnet', 'Sonnet (glm-4.7)'],
      ['haiku', 'Haiku (glm-4.5-air)'],
      ['deepseek-ai/DeepSeek-V3', 'deepseek-ai/DeepSeek-V3'],
    ]
  );
  assert.deepEqual(models[0].efforts, ['low', 'medium', 'high']);
  assert.deepEqual(models[4].efforts, ['low', 'high']);
});

test('opt-in custom CLI settings allow third-party auth, pass user settings and env, and invalidate kept chat processes on toggle', async () => {
  prefs['claudeCode.allowCustomSettings'] = true;
  authMethod = 'oauth_token';
  const info = await runtime.checkClaudeCode();
  assert.equal(info.plan, 'pro');
  assert.equal(calls.at(-1).environment.ANTHROPIC_API_KEY, 'must-not-leak');

  const answer = await runtime.runClaudeCode('sonnet', 'hi\n', undefined, async () => {});
  assert.equal(answer.text, 'answer');
  const request = calls.find((c) => c.arguments.includes('--model'));
  assert.ok(request.arguments.includes('--setting-sources=user'));
  assert.equal(request.environment.ANTHROPIC_API_KEY, 'must-not-leak');

  const models = await runtime.listClaudeCodeModels('/bin/claude');
  assert.equal(models.length, 3);
  const discovery = calls.at(-1);
  assert.ok(discovery.arguments.includes('--setting-sources=user'));

  // Toggling claudeCode.allowCustomSettings invalidates any kept live process in backend.ts.
  const fixture = globalThis.__claudeBackendFixture;
  globalThis.addon.data.userProviderConfigV2 = { active: { providerId: 'claude-code-local', modelId: 'sonnet' } };
  stopClaudeLiveProcesses();
  fixture.opens.length = 0;
  fixture.prefs['claudeCode.allowCustomSettings'] = false;
  const chat = session('normal');
  fixture.onEnd = (s) => {
    s.conversationHistory.push({ role: 'user', content: 'q' }, { role: 'assistant', content: 'done' });
  };
  await streamClaudeCode([{ role: 'user', content: 'q' }], chat);
  assert.equal(fixture.opens.length, 1);
  fixture.prefs['claudeCode.allowCustomSettings'] = true;
  await streamClaudeCode([{ role: 'user', content: 'q' }], chat);
  assert.equal(fixture.opens.length, 2, 'changing allowCustomSettings starts a fresh CLI process');
  assert.ok(fixture.opens[0].dead, 'previous mode process was killed');
  stopClaudeLiveProcesses();
});

test('custom CLI settings report non-subscription auth plan, reject loggedOut, and tolerate custom-endpoint proxy rules', async () => {
  const originalImport = globalThis.ChromeUtils.importESModule;
  const originalCc = globalThis.Cc;
  const originalServices = globalThis.Services;
  const originalComponents = globalThis.Components;
  let authPayload = { loggedIn: true, authMethod: 'third_party', apiProvider: 'bedrock' };
  let envVars = { HOME: '/user', ANTHROPIC_BASE_URL: 'https://relay.example/anthropic', ANTHROPIC_AUTH_TOKEN: 'tok' };
  const resolvedUrls = [];
  globalThis.Components = { results: { NS_ERROR_ABORT: 1 }, isSuccessCode: (s) => s === 0 };
  globalThis.Services = { io: { newURI: (url) => ({ spec: url }) } };
  globalThis.Cc = {
    '@mozilla.org/network/protocol-proxy-service;1': {
      getService: () => ({
        proxyConfigType: 2,
        asyncResolve: (uri, _flags, cb) => {
          resolvedUrls.push(uri.spec);
          if (uri.spec.includes('claude.ai')) cb.onProxyAvailable(null, null, { type: 'http', host: '127.0.0.1', port: 9999 }, 0);
          else cb.onProxyAvailable(null, null, { type: 'http', host: '127.0.0.1', port: 7890 }, 0);
          return { cancel: () => {} };
        },
      }),
    },
  };
  globalThis.ChromeUtils.importESModule = (...args) => {
    const mod = originalImport(...args);
    return {
      ...mod,
      Subprocess: {
        ...mod.Subprocess,
        getEnvironment: () => envVars,
        call: async (options) => {
          const child = await mod.Subprocess.call(options);
          if (options.arguments.includes('auth')) {
            let sent = false;
            child.stdout = {
              readString: async () => {
                if (sent) return '';
                sent = true;
                return JSON.stringify(authPayload);
              },
            };
          }
          return child;
        },
      },
    };
  };
  try {
    prefs['claudeCode.allowCustomSettings'] = true;
    const bedrock = await runtime.checkClaudeCode();
    assert.equal(bedrock.plan, 'bedrock');

    authPayload = { loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' };
    const oauth = await runtime.checkClaudeCode();
    assert.equal(oauth.plan, 'oauth_token');

    await runtime.runClaudeCode('sonnet', 'hi\n', undefined, async () => {});
    assert.deepEqual(resolvedUrls, ['https://relay.example/anthropic']);
    assert.equal(calls.at(-1).environment.HTTPS_PROXY, 'http://127.0.0.1:7890');

    // Without ANTHROPIC_BASE_URL in process env, custom mode resolves api.anthropic.com without failing on claude.ai PAC mismatch.
    resolvedUrls.length = 0;
    envVars = { HOME: '/user' };
    await runtime.runClaudeCode('sonnet', 'hi\n', undefined, async () => {});
    assert.deepEqual(resolvedUrls, ['https://api.anthropic.com/']);
    assert.equal(calls.at(-1).environment.HTTPS_PROXY, 'http://127.0.0.1:7890');

    // Unauthenticated CLI still fails even when custom settings are enabled.
    authPayload = { loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' };
    await assert.rejects(runtime.checkClaudeCode(), /not configured or signed in/i);
  } finally {
    globalThis.ChromeUtils.importESModule = originalImport;
    globalThis.Cc = originalCc;
    globalThis.Services = originalServices;
    globalThis.Components = originalComponents;
  }
});
