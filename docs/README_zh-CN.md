# Zotero AI Bar

[![Zotero 7–10](https://img.shields.io/badge/Zotero-7%E2%80%9310-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![最新版本](https://img.shields.io/github/v/release/swcxito/zotero-ai-bar?label=%E6%9C%80%E6%96%B0%E7%89%88%E6%9C%AC&style=flat-square)](https://github.com/swcxito/zotero-ai-bar/releases)
[![许可证：AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue?style=flat-square)](../LICENSE)

[English](../README.md) | **简体中文**

在 Zotero 阅读器里选中一段文字，即可解释术语、翻译、整理复制内容或提问。需要核对结论时，可以从对话跳回 PDF 原文，也可以让 Agent 在文库中查找并比较多篇论文。

[项目网站](https://zotero.fukeke.com/zh-cn/) · [使用文档](https://zotero.fukeke.com/zh-cn/guides/install) · [下载最新版本](https://github.com/swcxito/zotero-ai-bar/releases/latest/download/zotero-ai-bar.xpi) · [全部版本](https://github.com/swcxito/zotero-ai-bar/releases)

![阅读器中的 Zotero AI Bar 划词工具栏](assets/fun-bar.gif)

## 核心功能

- **划词阅读。** 选中文字即可解释、翻译、总结或追问。智能复制可清理 PDF 断行、页眉页脚，并将公式转成 LaTeX。翻译支持自动划词翻译、专用模型和独立标签页。
- **按问题选择阅读范围。** 在「文章速答」中切换普通、全文和 Agent 模式。「全局助理」使用 Agent，可跟随当前 PDF，也可比较文库中选中的多篇文献。聊天可停靠在侧边栏或弹出为独立窗口。
- **查找和核对证据。** Agent 可检索文库、按页或行读取正文、按需在后台打开 PDF 截取页面，也能通过 Crossref 查找论文、查重并导入。遇到多个 PDF 附件时，可优先提供原文、让模型选择或手动指定。
- **图文提问。** 框选 PDF 区域或粘贴图片，每条消息最多 9 张。回复支持 Markdown、代码高亮、表格和 KaTeX，可复制为 Markdown 或纯文本。点击文献引用可查看出处。
- **查找对话和原文。** 在聊天区按 **Ctrl+F**（macOS 用 **⌘F**）搜索当前对话。将鼠标移到带定位信息的引文上可在 PDF 中高亮原文，点击即可跳转。
- **自定义回复。** 自定义提示词既可作为划词操作，也可设为当前对话的「回复风格」。可为新对话指定默认风格，调整思考强度、字号，从十款皮肤中选择外观。
- **历史与用量。** 本地保存对话，支持收藏、重命名、按轮次跳转和长对话自动压缩。输入栏圆环显示上下文占用，回复下方可查看服务商返回的 Token 用量和提示词缓存命中率。

## 测试版功能

[正式版 v1.6.17](https://github.com/swcxito/zotero-ai-bar/releases/tag/v1.6.17) 使用正式更新通道。以下功能可在 [v1.7.1-beta.4](https://github.com/swcxito/zotero-ai-bar/releases/tag/v1.7.1-beta.4) 中体验，安装该包后会接收测试版更新。

- **提取 PDF 插图。** 按页浏览插图，选择插入图片、图文一起插入或仅插入图注。找不到目标图片时可关闭「图片筛选」或手动截图。
- **多段引用与评论。** 将选区加入聊天草稿，分别编辑评论，再一起提问。可设置工具栏是否沿用当前对话，以及回车时发送还是添加评论。
- **提示词分类。** 「工具」仅显示在划词工具栏，「风格」仅用于回复风格，「通用」两处都可用。

## 安装与开始使用

1. 从[最新正式版](https://github.com/swcxito/zotero-ai-bar/releases/latest/download/zotero-ai-bar.xpi)下载 `zotero-ai-bar.xpi` 文件（请勿解压）。
2. 在 Zotero 中打开 **工具 → 插件**（或 **工具 → 附加组件**），点击右上角齿轮菜单并选择 **Install Plugin From File…（从文件安装插件…）**。
3. 打开 **编辑 → 设置 → AI 工具栏**，点击 **编辑模型**，添加 API 服务商（填写 API Key 并添加模型）或连接 ChatGPT、Claude Code 或 Antigravity。
4. 在阅读器中打开一篇 PDF 文献，划选文字使用弹出工具栏，或点击工具栏图标打开侧边栏 / 独立窗口开始对话。

详细图文步骤请参阅[安装指南](https://zotero.fukeke.com/zh-cn/guides/install)和[添加模型指南](https://zotero.fukeke.com/zh-cn/guides/addmodel)。模型服务的调用额度与费用由对应服务商按其账号条款计算。

## 模型接入与同步

- **API 服务。** 可从内置目录或 `models.dev` 选择模型，或填写兼容 OpenAI 的自定义端点。部分 Google、OpenAI 和 Anthropic 官方 API 模型可按需联网搜索。
- **ChatGPT 订阅接入（Codex）。** 在 macOS 和 Windows 上，插件可通过 stdio 启动本机已安装的 Codex 运行时（最低版本 `0.154.0-alpha.6.2`）并复用 ChatGPT 登录状态，支持在 Agent 模式中调用已连接的 ChatGPT 应用（如 Notion、GitHub 等）。详见 [Codex 订阅接入说明](codex-integration.md) 与 [Codex 应用接入说明](codex-apps.md)。
- **Claude Code。** 在终端运行 `claude` 登录，再点击「连接 Claude Code」。默认使用订阅，可选择复用已有的第三方 CLI 配置。聊天支持 WebSearch，Agent 还可使用 Zotero 工具。详见 [Claude Code 接入说明](claude-code-integration.md)。
- **Antigravity。** 在终端运行 `agy` 登录，点击「连接 Antigravity」，检查登录后勾选模型。若未检测到 CLI，可在「运行时设置」中选择程序。
- **WebDAV 云同步。** 在 **设置 → AI 工具栏 → WebDAV云同步** 中配置服务器地址与应用密码，支持双向合并、上传覆盖、拉取合并及启动/每 30 分钟自动同步。应用密码保存在 Zotero Login Manager 中，API 密钥默认不随云端同步。详见 [WebDAV 云同步说明](webdav-sync.md)。

![服务商和模型配置](assets/providers.png)

## 界面预览

| 阅读器操作                          | 上下文设置                                   | 富文本回复                                   |
| ----------------------------------- | -------------------------------------------- | -------------------------------------------- |
| ![阅读器工具栏](assets/fun-bar.gif) | ![启用上下文](assets/fun-context-use-zh.png) | ![Markdown 和公式渲染](assets/fun-style.png) |

## 本地开发与测试

开发环境需安装 Node.js（推荐 22.18+）、`pnpm`（`pnpm@10.28.0`）以及 Zotero 7+。

```bash
pnpm install --frozen-lockfile
pnpm typecheck        # 独立检查 TypeScript 和 Svelte，不打包
pnpm build            # 打包可安装的 XPI 至 .scaffold/build
pnpm start            # 启动开发服务，仅 CSS 变化时保留会话与草稿
pnpm lint:check       # 运行 Prettier 与 ESLint 代码检查
pnpm test             # 运行全部离线 Zotero 集成测试套件
pnpm test:unit        # 运行全部离线纯 Node 单元测试（按测试域与 AI 后端划分）
pnpm test:changed     # 仅运行受当前 git 改动影响的离线测试
```

欢迎提交 PR 或参与改进，开发规范详见 [CONTRIBUTING](../CONTRIBUTING.md)（[中文贡献指南](CONTRIBUTING_zh-CN.md)）。

## 兼容性与反馈

- 支持 **Zotero 7 至 10**。
- 安装与功能参考请查阅[项目文档](https://zotero.fukeke.com/zh-cn/)，Bug 反馈与功能建议请提交至 [GitHub Issues](https://github.com/swcxito/zotero-ai-bar/issues)，版本更新记录请查看 [GitHub Releases](https://github.com/swcxito/zotero-ai-bar/releases)。

## 支持开发

如果 Zotero AI Bar 对你的科研与阅读有帮助，欢迎点亮 GitHub ⭐ 或赞助项目，支持后续维护。

<a href="https://afdian.com/a/fukeke"><img src="assets/afdian-btn-zh.png" alt="爱发电" width="136"></a>
<a href="https://www.buymeacoffee.com/fukeke"><img src="assets/red-button.png" alt="Buy Me a Coffee" width="136"></a>

## 致谢

本项目基于 [Zotero](https://www.zotero.org)、[Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template)、[zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit)、[Vercel AI SDK](https://github.com/vercel/ai) 和 [models.dev](https://github.com/anomalyco/models.dev) 构建，部分实现参考了 [Zotero PDF Translate](https://github.com/windingwind/zotero-pdf-translate) 与 [Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh)。

## 许可证

本项目采用 [AGPL-3.0-or-later](../LICENSE) 许可证。
