# Codex 订阅接入（实验性）

在 macOS 或 Windows 上打开 **设置 → AI 工具栏 → 编辑模型**，点击 **连接 ChatGPT**。插件打开订阅卡片并优先检查本机 Codex 登录。没有可用登录时，按提示在浏览器中授权。连接成功后在卡片中勾选模型，再从聊天输入栏选择。连接或请求失败时不会自动切换到 API 计费。

## 安装与发现

展开卡片中的「运行时设置」可指定程序路径。已安装 Node.js 和 npm 时，也可点击「安装 CLI」。安装或选择程序后，点击「检查登录」。

- 启动时先检测桌面应用运行时，再检测系统 `codex`，最后尝试手动选择的文件；不内置或自动下载任何运行时。
- macOS 检查系统及用户 Applications 中的 Codex.app、ChatGPT.app；Windows 查询 MSIX 和卸载注册表中的安装位置，并处理 npm 命令包装器对应的原生可执行文件。
- 系统命令按 Zotero 进程的 PATH 查找；macOS 额外检查 Homebrew 常用的 `/opt/homebrew/bin/codex` 与 `/usr/local/bin/codex`。仍未找到时可手动选择可执行文件。
- 不需要额外 Node 服务，也不要求桌面应用保持运行。插件直接使用 Gecko Subprocess 启动独立的 `codex app-server`，通过 stdio 通信。
- 最低运行时版本为 `0.154.0-alpha.6.2`，更新版本仍需通过功能清单检查。应用集成另外需要 `app/list`、`app/installed` 和 MCP elicitation 协议；本次开发使用 Windows `0.166.0-alpha.5.1` 导出的原生协议结构核对字段。

## 账号、权限与数据

- 浏览器授权期间可点击「取消连接」。已连接时点击「断开连接」会保留桌面应用或 CLI 的共享登录，插件专用登录则会退出。
- 优先让运行时从已有 `CODEX_HOME`（默认 `~/.codex`）及系统凭据库读取自己的登录。此模式会读取现有 Codex 配置并在会话中覆盖权限设置，不修改配置文件；原生会话由该 Codex 存储管理。
- 没有可复用登录时，使用插件专用的 `<Zotero profile>/zaibar/codex` 目录登录。插件工作目录始终隔离；凭据始终由 Codex 保存和刷新，插件不解析或复制 token，不继承 API Key 或桌面桥接环境变量，也不记录运行时 stderr。
- 子进程自动采用 Zotero 的网络代理。Zotero 默认使用系统代理，因此只设置系统代理也可以；明确选择直连时不强制开启代理。不同目标使用不同 PAC 规则时会提示不兼容，而不是静默直连。
- 保留 Code Mode、host 桥接和 Zotero 动态工具。App Server 进程开放应用发现，Agent 会话只启用用户为当前账号勾选的应用及其 MCP 交互功能。shell、统一执行、插件和浏览器仍关闭；支持原生请求用户输入和应用表单，不开放终端或文件权限审批。
- 每次创建或恢复会话前读取实际配置，逐项禁用已配置的 MCP 服务器。空 MCP 表会被运行时合并，不能用作禁用手段；配置无法可靠解析时拒绝创建会话。
- 普通和全文模式可调用文献检索、读取和页面截图工具，必要时会在后台打开目标 PDF。Agent 模式还可以用 `search_papers` 查找论文、用 `add_paper` 查重并导入文献，或使用已勾选的 [ChatGPT 应用](codex-apps.md)。翻译使用独立结构化输出，不开放工具和搜索。
- 扫描件、加密 PDF 或无法访问的附件会给出提示；视觉模型可使用页面截图分析扫描页、图表和公式。不会把解析失败伪装成完整读取。
- 会话按账号、模型和模式绑定。断线或取消使远程绑定失效，下一次请求从本地文本历史重建，不重放旧工具调用。重试可用时从上一轮之前分支；同一轮重复文献写请求不会再次执行。

## 验证

```sh
pnpm test:ai:codex
pnpm test:ai:codex:runtime -- /absolute/path/to/codex
pnpm test:zotero
pnpm test:zotero:local-runtime --skip-build
pnpm typecheck
```

离线运行时测试使用真实 Codex 二进制、生产权限配置和本机模拟模型服务，不需要账号，也不消耗订阅。Zotero 测试使用 `.scaffold/test` 中的隔离配置与数据，禁用测试框架的全局进程终止命令。

已在 macOS 的当前安装版本验证原生进程、协议和设置界面；Windows 发现适配器有模拟测试，但仍需 Windows 实机验收。不应将离线模拟测试视为已经完成真实账号和联网调用验证。

更新验证：macOS 已通过复用已有登录及系统代理的真实 `gpt-5.6-luna` 聊天测试，实际界面收到回复并结束加载。此前一直加载的原因是子进程未继承系统代理。新浏览器登录、Windows 实机和文献工具完整联网验收仍待验证。显式运行 `pnpm test:zotero:live` 可执行极短的真实订阅测试（会使用少量订阅额度，不发送文献）；常规测试不调用真实模型。

协议依据：[官方 App Server 文档](https://learn.chatgpt.com/docs/app-server)。动态工具为实验性接口。
