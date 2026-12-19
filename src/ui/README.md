# Svelte windows

The model dialog loads its own browser bundle through `addon/content/modelDialog.html`. Each window owns its Svelte runtime, DOM and event listeners. The plugin sandbox keeps the provider catalog, credentials, persistence and subscription runtimes.

- `modelDialog/contract.ts` defines the boundary. Import it as types from the sandbox. The host passes callbacks and existing CLI and account controls to the view. Components keep ordinary provider edits in a local draft. The host reads that draft synchronously before unmounting and merges the current subscription data.
- `scripts/svelte-plugin.ts` compiles Svelte with `fragments: 'tree'`. Zotero filters form controls out of HTML templates. Keep interactive markup in components and use the existing icon helper. The build extracts component CSS alongside the window script. Shared Tailwind utilities and skin overrides still come from `app.css` and `skins.css`.
- `pnpm build` runs the sandbox TypeScript checker and the separate browser-side Svelte checker. Run `pnpm test:codex-zotero --all` with the Zotero binary configured to exercise the dialog in an isolated profile. The tests cover normal close, reopen, plugin shutdown and subscription refresh.
