# Claude Code integration

Zotero AI Bar calls the official Claude Code CLI installed on your machine.
The stable [plugin release](https://github.com/swcxito/zotero-ai-bar/releases/latest)
includes this integration. Claude Code manages authentication. AI Bar does
not copy or exchange OAuth tokens.

## Set up

1. Install the [native Claude Code CLI](https://code.claude.com/docs/en/setup).
   If you have Node.js and npm, you can also use **Edit Models → Connect Claude Code → Runtime settings → Install CLI**.
2. Run `claude` in a terminal and sign in. By default AI Bar checks for a
   `claude.ai` subscription login and does not fall back to API billing.
   Check the account with `claude auth status --json`.
3. Open **Settings → AI Bar → Edit Models → Connect Claude Code**.
   The card checks the login automatically. If it is already open, click **Check login**.
   Leave the path empty for auto-detection, or use **Choose executable**.
   On Windows choose `claude.exe`. Command and PowerShell wrappers are unsupported.
4. Enable the models you want on the card, then select one in chat.
   Model availability and usage limits depend on your account.

If you use a custom endpoint, an API key, Bedrock, Vertex, Foundry, or a custom
model mapping, enable **Allow existing third-party / custom CLI settings**
under **Runtime settings** and check login again. This setting is off by
default. Check which service and account your CLI configuration will use
before sending document content.

**Disconnect** stops AI Bar’s Claude processes and removes its Claude Code
models. It leaves the CLI signed in.

## Supported behavior

- Selection questions, full-text questions and multi-turn conversations using
  AI Bar's existing local history.
- Inline PNG/JPEG/WebP/GIF image data sent through stdin; local image paths and
  remote image URLs are rejected rather than silently dropped.
- Streaming text, cancellation, bounded diagnostic output and a ten-minute
  request timeout.
- Translation cards, including alternative translation model selection.
- Existing AI Bar history and export/sync behavior applies to completed turns.
- Normal, Full Text, and Agent chats can use Claude Code’s built-in WebSearch.
  Translation requests run separately with search disabled.

### Agent mode

Agent mode gives the model AI Bar's own Zotero tools (`ask_user`, `grep`,
`read`, `get_items`, `get_figure`, `glob`, `tree`, `search_papers`, `add_paper`,
`translate`, `capture_page`), the same handlers the API and Codex backends use.

- The tools are served as an in-process ("sdk") MCP server named `zotero`, the
  Claude Agent SDK's protocol: the CLI sends `mcp_message` control requests on
  stdout and AI Bar answers on stdin. No port, HTTP server or extra process is
  involved, and the model sees the tools as `mcp__zotero__<name>`.
- AI Bar allows `WebSearch` and the `mcp__zotero` server in Agent mode.
  File and shell tools stay disabled. `--strict-mcp-config` excludes other
  configured MCP servers.
- Arguments are validated with each tool's schema before any Zotero access. A
  turn may make at most 30 tool calls, and an identical repeated `add_paper`
  call returns the first result instead of adding the paper twice.
- Each assistant message is rendered as its own block, so text written after a
  tool call appears below that tool's card. `get_figure` and `capture_page` return
  images to the model. Use `get_items` with `source: "selected"` for library selections.
  Each `read` request must specify `fullText: true`, `figures: true`, `pageRange` or `lineRange`.
- Normal and Full Text modes have no Zotero tools.

## Execution design

- Gecko's `Subprocess` launches the native executable directly, without a shell.
- The working directory is a dedicated folder under the Zotero profile.
- A chat can reuse a running CLI process when the model, effort, Agent mode,
  system prompt, custom settings flag, and conversation history still match.
  Follow-ups then send just the new turn, allowing prompt cache reuse.
  A fresh process receives the current history from AI Bar. Translation always
  uses a separate process. `--no-session-persistence` disables CLI transcripts.
- Hooks, slash commands, Chrome integration, external MCP servers, and auto
  memory are disabled.
- `--bare` is deliberately not used: it disables subscription authentication.
- By default, the adapter does not inherit API keys or provider overrides and
  passes `--setting-sources=`. Login remains managed by the official CLI. Normal
  OS, proxy, CA and Claude config-directory environment variables are retained.
- When **Allow existing third-party / custom CLI settings** is explicitly
  enabled (`claudeCode.allowCustomSettings`), AI Bar switches to
  `--setting-sources=user`, forwards inherited Claude/cloud provider environment
  variables (`ANTHROPIC_*`, `CLAUDE_CODE_*`, `AWS_*`, `GOOGLE_*`, `AZURE_*`,
  excluding `CLAUDECODE`), and accepts any authenticated CLI configuration
  reported by `claude auth status --json`. Hooks, auto memory, built-in
  filesystem/shell tools, slash commands, external MCP servers, and CLI session
  persistence remain disabled.
- Claude destination proxy settings are resolved through Zotero. HTTP/HTTPS
  proxies are supported; differing rules for the API and login destinations
  produce a diagnostic rather than silently choosing a route.
- Stream errors are reported without automatic model retries or API fallback.

## Validation

Run `pnpm test:ai:claude-code` for offline tests covering authentication,
streaming, process reuse, history, cancellation, translation, and tool calls.
For a live check in Zotero, try a PDF selection, a screenshot, and a follow-up.
Check that stopping, retrying, and clearing a chat use the expected history.

## 中文快速说明

安装[正式版插件](https://github.com/swcxito/zotero-ai-bar/releases/latest)和 Claude Code CLI，在终端运行 `claude` 登录。打开「设置 → AI 工具栏 → 编辑模型 → 连接 Claude Code」，检查登录并勾选模型。若要复用现有第三方服务，在「运行时设置」中启用自定义配置，确认请求目标和计费账号。

普通、全文和 Agent 对话均可使用 WebSearch。Agent 还可调用 Zotero 文献工具。翻译请求不启用搜索，文件和终端工具始终关闭。断开连接会移除插件内的模型，保留 CLI 登录。

## References

- https://code.claude.com/docs/en/headless
- https://code.claude.com/docs/en/cli-reference
- https://code.claude.com/docs/en/legal-and-compliance
- https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan
