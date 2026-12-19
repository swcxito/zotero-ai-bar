import { readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { compile } from 'svelte/compiler';
import type { Plugin } from 'esbuild';

// Gecko sanitizes template.innerHTML even in chrome:// HTML pages, stripping form controls.
export const sveltePlugin: Plugin = {
  name: 'svelte',
  setup(build) {
    const styles = new Map<string, string>();
    build.onLoad({ filter: /\.svelte$/, namespace: 'file' }, async ({ path }) => {
      const { js, css } = compile(await readFile(path, 'utf8'), {
        filename: path,
        generate: 'client',
        fragments: 'tree',
        css: 'external',
        dev: false,
      });
      if (!css?.code) return { contents: js.code };
      styles.set(path, css.code);
      return { contents: js.code + '\nimport ' + JSON.stringify('svelte-css:' + path) + ';' };
    });
    build.onResolve({ filter: /^svelte-css:/ }, ({ path }) => ({ path: path.slice('svelte-css:'.length), namespace: 'svelte-css' }));
    build.onLoad({ filter: /.*/, namespace: 'svelte-css' }, ({ path }) => ({
      contents: styles.get(path)!,
      loader: 'css',
      resolveDir: dirname(path),
      watchFiles: [path],
    }));
  },
};
