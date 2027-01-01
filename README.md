# Zotero AI Bar

[![Zotero 7–10](https://img.shields.io/badge/Zotero-7%E2%80%9310-green?style=flat-square&logo=zotero&logoColor=CC2936)](https://www.zotero.org)
[![Latest release](https://img.shields.io/github/v/release/swcxito/zotero-ai-bar?label=Latest%20release&style=flat-square)](https://github.com/swcxito/zotero-ai-bar/releases)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-blue?style=flat-square)](LICENSE)

**English** | [简体中文](docs/README_zh-CN.md)

Select text in the Zotero reader to explain a term, translate a passage, clean up copied text, or ask a question. Jump back to the source from chat or ask Agent to find and compare papers in your library.

[Project website](https://zotero.fukeke.com) · [Documentation](https://zotero.fukeke.com/en/guides/install) · [Download the latest release](https://github.com/swcxito/zotero-ai-bar/releases/latest/download/zotero-ai-bar.xpi) · [All releases](https://github.com/swcxito/zotero-ai-bar/releases)

![The Zotero AI Bar selection toolbar in the reader](docs/assets/fun-bar.gif)

## Highlights

- **Read a passage.** Select text to explain, translate, summarize, or ask a question. Smart Copy cleans up PDF line breaks and converts formulas to LaTeX. Translation supports automatic lookup, a dedicated model, and a separate tab.
- **Choose what the model reads.** Switch between Normal, Full Text, and Agent in Article Q&A. Global Assistant uses Agent mode to follow the active PDF or compare selected library items. Dock the chat in the sidebar or open a separate window.
- **Check the evidence.** Agent can search the library, read by page or line, and open PDFs in the background to capture pages. It can also search Crossref, check for duplicates, and import papers. For items with multiple PDFs, prefer the original, let the model choose, or pick a file yourself.
- **Ask about images.** Capture a PDF region or paste up to nine images per message. Replies support Markdown, highlighted code, tables, KaTeX math, clickable citations, and copying as Markdown or plain text.
- **Find a passage again.** Press **Ctrl+F** (**⌘F** on macOS) in chat to search the current conversation. Hover over a quote with a saved location to highlight the passage in the PDF, then click to jump to it.
- **Personalize replies.** Use custom prompts as selection actions or apply one as a reply style for the conversation. Set a default style for new chats, adjust reasoning effort and font size, and choose from ten skins.
- **Track history and usage.** Rename, favorite, and navigate saved conversations. Long threads can be compacted automatically. The ring in the composer shows context usage, and replies show token counts and prompt cache usage when available.

## Beta features

[Stable v1.6.17](https://github.com/swcxito/zotero-ai-bar/releases/tag/v1.6.17) follows the stable update channel. Install [v1.7.1-beta.4](https://github.com/swcxito/zotero-ai-bar/releases/tag/v1.7.1-beta.4) to try these features and receive beta updates.

- **Extract PDF figures.** Browse by page and insert an image with or without its caption, or just the caption. Turn off filtering or capture a region manually if a figure is missing.
- **Collect quotes and comments.** Add several passages to a draft, edit each comment, then ask one question. Choose whether toolbar messages continue the current chat and whether Enter sends or adds a comment.
- **Organize prompts.** Use Tool for the reader toolbar, Style for reply styles, or General for both.

## Install and get started

1. Download `zotero-ai-bar.xpi` from [the latest release](https://github.com/swcxito/zotero-ai-bar/releases/latest/download/zotero-ai-bar.xpi). Keep the `.xpi` file compressed.
2. In Zotero, open **Tools → Plugins** (or **Tools → Add-ons**), click the gear menu, and choose **Install Plugin From File…**.
3. Open **Edit → Settings → AI Bar**, click **Edit Models**, add an API provider or connect ChatGPT, Claude Code, or Antigravity, and enable your models.
4. Open a PDF in the reader, select text to use the popup toolbar, or open the AI Bar sidebar / window to start chatting.

See the [installation guide](https://zotero.fukeke.com/en/guides/install) and [model setup guide](https://zotero.fukeke.com/en/guides/addmodel) for details. API and subscription usage is governed by your provider's account terms.

## Models and sync

- **API providers.** Choose from the bundled catalog, refresh it from `models.dev`, or configure an OpenAI-compatible endpoint. Supported models on the official Google, OpenAI, and Anthropic APIs can use native web search.
- **ChatGPT subscription (Codex).** On macOS and Windows, AI Bar can launch a local Codex runtime (`0.154.0-alpha.6.2+`) over stdio and reuse your ChatGPT login, including optional connected ChatGPT apps in Agent mode. See [docs/codex-integration.md](docs/codex-integration.md) and [docs/codex-apps.md](docs/codex-apps.md).
- **Claude Code.** Sign in with `claude`, then choose **Connect Claude Code**. Subscription login is the default. Existing custom CLI settings are opt-in. Chat can use WebSearch, and Agent adds Zotero tools. See [Claude Code integration](docs/claude-code-integration.md).
- **Antigravity.** Sign in with `agy` in a terminal, choose **Connect Antigravity**, check login, and enable models. If detection fails, use **Choose executable** under **Runtime settings**.
- **WebDAV cloud sync.** Configure bidirectional merge, push, pull, or 30-minute auto-sync under **Settings → AI Bar → WebDAV Cloud Sync**. WebDAV app passwords are stored in Zotero's Login Manager; API key syncing is opt-in. See [docs/webdav-sync.md](docs/webdav-sync.md).

![Provider and model configuration](docs/assets/providers.png)

## Screenshots

| Reader actions                             | Context controls                                    | Rich responses                                            |
| ------------------------------------------ | --------------------------------------------------- | --------------------------------------------------------- |
| ![Reader toolbar](docs/assets/fun-bar.gif) | ![Context enabled](docs/assets/fun-context-use.png) | ![Markdown and math rendering](docs/assets/fun-style.png) |

## Development

Requires Node.js (22.18+ recommended), `pnpm` (`pnpm@10.28.0`), and Zotero 7+.

```bash
pnpm install --frozen-lockfile
pnpm typecheck      # Check TypeScript and Svelte without packaging
pnpm build          # Package an installable XPI in .scaffold/build
pnpm start          # Start dev server, preserving chat and drafts on CSS-only changes
pnpm lint:check     # Run Prettier and ESLint checks
pnpm test           # Run all offline Zotero integration tests
pnpm test:unit      # Run all offline pure-Node unit tests (domains + AI backends)
pnpm test:changed   # Run only offline tests impacted by current git changes
```

Contributions are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) ([中文](docs/CONTRIBUTING_zh-CN.md)) for guidelines.

## Compatibility and support

- Supports **Zotero 7 through 10**.
- Browse guides and settings references in the [documentation](https://zotero.fukeke.com), report bugs or request features in [GitHub Issues](https://github.com/swcxito/zotero-ai-bar/issues), and review changes in [GitHub Releases](https://github.com/swcxito/zotero-ai-bar/releases).

## Support development

If Zotero AI Bar helps your research, a GitHub star or sponsorship helps keep it maintained.

<a href="https://afdian.com/a/fukeke"><img src="docs/assets/afdian-btn-en.png" alt="Afdian" width="136"></a>
<a href="https://www.buymeacoffee.com/fukeke"><img src="docs/assets/red-button.png" alt="Buy Me a Coffee" width="136"></a>

## Acknowledgements

Built with [Zotero](https://www.zotero.org), [Zotero Plugin Template](https://github.com/windingwind/zotero-plugin-template), [zotero-plugin-toolkit](https://github.com/windingwind/zotero-plugin-toolkit), [Vercel AI SDK](https://github.com/vercel/ai), and [models.dev](https://github.com/anomalyco/models.dev). Parts of the implementation were inspired by [Zotero PDF Translate](https://github.com/windingwind/zotero-pdf-translate) and [Zotero PDF2zh](https://github.com/guaguastandup/zotero-pdf2zh).

## License

Zotero AI Bar is licensed under [AGPL-3.0-or-later](LICENSE).
