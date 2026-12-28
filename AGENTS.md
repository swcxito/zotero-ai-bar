# Project Agent Instructions

## Development and testing

- Use the pnpm version in `package.json`. Run `pnpm install --frozen-lockfile` after pulling dependency changes.
- Run `pnpm build` to package the XPI in `.scaffold/build` and type-check the source. The build does not require Zotero to be running.
- Run `pnpm lint:check` for formatting and lint checks.
- Test suites are split by runtime, feature domain, and AI backend so small edits do not trigger full Zotero runs:
  - Pure-Node offline unit tests (`test/unit/` + `scripts/check-skin-contrast.mjs`): run all via `pnpm test:unit`, or target a domain/backend directly:
    - Feature domains: `pnpm test:unit:chat`, `pnpm test:unit:reader`, `pnpm test:unit:ui` (includes skin contrast), `pnpm test:unit:translation`
    - AI backends: `pnpm test:ai:llm`, `pnpm test:ai:codex`, `pnpm test:ai:claude-code`, `pnpm test:ai:agy`
    - Fine-grained filtering: `pnpm test:unit --suite <names>`, `pnpm test:unit --file <name>`, `pnpm test:unit --grep <pattern>`
  - Isolated offline Zotero integration tests (`test/zotero/`, using `.scaffold/test`, loopback HTTP only, without stopping an open Zotero instance): configure the Zotero binary using `.env.example` for local testing. Run all via `pnpm test` / `pnpm test:zotero`, or target a subset:
    - Feature domains: `pnpm test:zotero:smoke`, `pnpm test:zotero:chat`, `pnpm test:zotero:ui`, `pnpm test:zotero:reader`, `pnpm test:zotero:translation`, `pnpm test:zotero:runtime`
    - Multi-domain or single-file/case: `pnpm test:zotero --suite <a,b>`, `pnpm test:zotero --file <name>`, `--grep <pattern>`, `--watch` (keep Zotero warm across edits), `--skip-build` (reuse an existing test-mode build when only test files changed)
  - Incremental changed-file runs: use `pnpm test:changed` (or `--unit-only`, `--zotero-only`, `--base main`, `--dry-run`) to run only offline unit and Zotero tests impacted by current git changes.
- Default runs (`pnpm test:unit`, `pnpm test`, `pnpm test:zotero`, `pnpm test:changed`) and CI (`.github/workflows/ci.yml`, where `lint`, `build`, `unit-test`, and `test` run in parallel) execute **only offline tests** that require neither external network access nor a locally installed Codex desktop app.
- Opt-in suites (never run by default or in CI):
  - `pnpm test:ai:codex:runtime`: offline Node integration probe against a local Codex binary (`scripts/verify-codex-runtime.mjs`).
  - `pnpm test:zotero:local-runtime`: offline Zotero tests in `scripts/zotero-local/` requiring a locally installed ChatGPT/Codex desktop runtime.
  - `pnpm test:zotero:perf`: streaming performance benchmark in `scripts/zotero-perf/`.
  - `pnpm test:zotero:live`: live subscription test in `scripts/zotero-live/` requiring network access and login.
- When adding a new test, place pure logic or mockable tests under `test/unit/<domain-or-backend>/` (`chat`, `reader`, `ui`, `translation`, `llm`, `codex`, `claude-code`, `agy`) and place Gecko/Zotero runtime tests under `test/zotero/<domain>/`. Keep every Zotero test file self-contained so it passes when run standalone via `--file`.
- After integrating remote changes, run the relevant checks on the resulting commit before pushing. Keep test fixtures free of real credentials and leave unrelated untracked files untouched.

## Code layout and runtime

- `addon/bootstrap.js` loads the bundle built from `src/index.ts`. Keep lifecycle dispatch in `src/hooks.ts` and put implementation in `src/modules/` or `src/utils/`.
- `src/modules/chatManager.ts` manages chat sessions, `src/modules/chatBackend.ts` defines the backend contract, and `src/modules/chatUI.ts` renders stream updates. Preserve the stream lifecycle when editing request or rendering logic; use `src/utils/markdown.ts` for shared Markdown rendering.
- The bundle targets Firefox 115. Check the sandbox globals set up in `zotero-plugin.config.ts` before adding browser APIs. For document-scoped timers and animation frames, use the owning document's `defaultView`.
- Declare preference defaults in `addon/prefs.js` and localize UI strings in `addon/locale/`. Derive add-on identifiers from `package.json` where available.

## Release workflow

Before releasing, commit all intended tracked changes and leave unrelated untracked files untouched.

To publish the next patch version non-interactively, run:

```bash
pnpm release patch --yes
```

The scaffold release command updates `package.json`, creates a `chore(publish): release vX.Y.Z` commit, creates the matching `vX.Y.Z` tag, and pushes the branch and tag to the configured remote.

Use `minor` or `major` instead of `patch` only when that version bump is explicitly requested.

After the command completes, verify the result with:

```bash
git status --branch --short
git log -3 --oneline
git tag --points-at HEAD
```

Pushing the version tag triggers `.github/workflows/release.yml`, which builds the XPI and creates the GitHub Release through the Zotero plugin reusable release workflow.

### Post-release confirmation

Do not report a release as complete immediately after the release command pushes the branch and tag. Confirm the remote workflows and published artifact with:

```bash
gh run list --workflow ci.yml --commit "$(git rev-parse HEAD)" --limit 1 --json databaseId,status,conclusion,url
gh run list --workflow release.yml --commit "$(git rev-parse HEAD)" --limit 1 --json databaseId,status,conclusion,url
gh release view "$(git tag --points-at HEAD)" --json tagName,isDraft,isPrerelease,assets,url
```

Wait for both returned workflow runs to finish, using `gh run watch <run-id> --exit-status` when needed. A release is confirmed only when:

- Both `CI` and `Release` have `status: completed` and `conclusion: success`.
- The GitHub Release exists for the new tag, is neither a draft nor a prerelease, and includes `zotero-ai-bar.xpi`.

If either workflow fails, inspect the failed job and its annotations or logs, fix the cause, and publish the next patch version. Do not move or overwrite an already-pushed version tag unless explicitly requested.

## XML-safe icons in Zotero native UI

This rule applies to UI injected into Zotero-owned documents, including the main window, side panes, reader UI, and other native Zotero surfaces. It does not apply to plugin-owned windows created from the add-on's own HTML/XHTML pages, although reusing the same helpers there is allowed.

When adding an icon or interactive icon control to Zotero native UI, follow the project's existing XML-safe creation path:

- Create HTML controls as DOM nodes with `ztoolkit.UI.createElement(..., { namespace: 'html' })`; do not inject interactive elements such as `<button>` through `innerHTML`, because Zotero's sanitizer removes them.
- Render icons with `IconView({ iconMarkup: Icons.* })`. `IconView` is the project-level path for preparing SVG-backed icons for Zotero's XML/XHTML environment; do not place raw `<svg>` strings directly into Zotero native UI or manually add SVG `xmlns` attributes to rendered HTML strings.
- If surrounding content must first be rendered with `innerHTML` (for example Markdown), output an inert placeholder such as `<span>`, then hydrate it with the DOM-created control and `IconView` after insertion.
- Run hydration after every relevant native-UI render path and mark placeholders with `data-bound` so repeated or streaming renders are idempotent.
- Mark non-content controls with `data-zaibar-copy-ignore` and `user-select: none` when they appear inside selectable chat content.

Plugin-owned windows loaded from the add-on's own HTML/XHTML files are exempt from this native-UI requirement.
