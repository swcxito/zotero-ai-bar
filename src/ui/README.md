# Svelte windows

The model dialog and prompt editor load separate browser bundles through their HTML pages in `addon/content/`. Each window owns its Svelte runtime, DOM and event listeners. The plugin sandbox keeps the provider catalog, credentials, persistence and subscription runtimes.

- `shared/` contains the mount helper, button components and the contract for localized text and icons. Each browser entry bundles these independently. The sandbox implements the callbacks in `src/components/windowServices.ts`.
- `promptEditor/contract.ts` passes the initial list to the editor. Add, remove and reorder update the local list immediately. Save commits the form draft to the list. On close or shutdown the host reads the list synchronously, persists changes and unmounts the view.
- `modelDialog/contract.ts` defines the boundary. Import it as types from the sandbox. The host passes callbacks and existing CLI and account controls to the view. Components keep ordinary provider edits in a local draft. The host reads that draft synchronously before unmounting and merges the current subscription data.
- `scripts/svelte-plugin.ts` compiles Svelte with `fragments: 'tree'`. Zotero filters form controls out of HTML templates. Keep interactive markup in components and use the existing icon helper. The build extracts component CSS alongside the window script. Shared Tailwind utilities and skin overrides still come from `app.css` and `skins.css`.
- `pnpm build` runs the sandbox TypeScript checker and the separate browser-side Svelte checker. Run `pnpm test:codex-zotero --all` with the Zotero binary configured to exercise both windows in an isolated profile. The tests cover normal close, reopen, plugin shutdown, subscription refresh, prompt draft handling and drag sorting.
