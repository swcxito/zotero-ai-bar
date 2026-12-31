# Contributing to Zotero AI Bar

[中文版贡献指南](docs/CONTRIBUTING_zh-CN.md)

First off, thanks for taking the time to contribute! 🎉

The following is a set of guidelines for contributing to Zotero AI Bar. These are mostly guidelines, not rules. Use your best judgment, and feel free to propose changes to this document in an issue.

## How Can I Contribute?

### Suggesting Enhancements

- **Use a clear title**: Provide a descriptive title for the suggestion.
- **Provide a step-by-step description**: Explain the suggested enhancement in detail.
- **Explain why this enhancement would be useful**: Describe the benefits of the enhancement.

### Reporting Bugs

- **Check existing issues**: Before creating a new issue, please verify if your issue has already been reported.
- **Use a clear title**: Provide a descriptive title for the issue.
- **Describe the reproduction steps**: Explain how to reproduce the bug in detail.
- **Provide environment info**: Include your Zotero version and plugin version.
- **Open a new issue**: [![GitHub Issues or Pull Requests](https://img.shields.io/github/issues-raw/swcxito/zotero-ai-bar?style=flat&logo=github)](https://github.com/swcxito/zotero-ai-bar/issues)

### Pull Requests

1. Fork the repo and create your branch from `main`.
2. If you've added code that should be tested, add tests.
3. Ensure the test suite passes.
4. Make sure ESLint passes.
5. Issue that pull request!

## Development Setup

### Prerequisites

- [Node.js](https://nodejs.org/en/) (v16 or higher)
- [pnpm](https://pnpm.io/) (Recommended)
- [Zotero](https://www.zotero.org/) 7+

### Installation

1. Clone the repository:

   ```bash
   git clone https://github.com/swcxito/zotero-ai-bar.git
   cd zotero-ai-bar
   ```

2. Install dependencies:

   ```bash
   pnpm install
   ```

### Building

Run `pnpm typecheck` to check TypeScript and Svelte without creating an XPI. To package the plugin for installation, run

```bash
pnpm build
```

This will generate a `.xpi` file in the `.scaffold/build` directory, which you can install into Zotero.

### Development Mode

Set the Zotero binary, development profile and data directory in `.env` using `.env.example`, then run

```bash
pnpm start
```

The server batches edits to `src/`, `addon/`, package metadata, Tailwind and build configuration. A compilation error leaves the running build in place. Save the fix to retry.

When only compiled CSS changes, `Styles refreshed` lists the replaced sheets. The active conversation, draft, text selection and scroll position stay in place. This also works for Svelte `<style>` edits that leave the generated JavaScript unchanged.

Changes to scripts, markup, other assets or Svelte's generated scope classes trigger a full plugin reload. This resets windows and in-memory state, so let active replies finish before those edits. Restart `pnpm start` after changing `.env`, the plugin ID or the server script itself.

## Style Guide

We use **ESLint** and **Prettier** to maintain code quality and consistency.

- Run lint check: `pnpm lint:check`

Please ensure your code is formatted correctly before submitting a PR.
