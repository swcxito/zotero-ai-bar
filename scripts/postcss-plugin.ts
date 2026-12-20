import { readFile } from 'node:fs/promises';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';
import type { Plugin } from 'esbuild';

export interface PostcssPluginOptions {
  tailwind?: boolean;
}

/**
 * Compile CSS entrypoints with PostCSS and return esbuild's native `css` loader
 * so esbuild minifies the stylesheet directly without emitting an empty `.js` stub.
 */
export function postcssPlugin(options: PostcssPluginOptions = {}): Plugin {
  const { tailwind = false } = options;
  return {
    name: tailwind ? 'postcss-tailwind' : 'postcss',
    setup(build) {
      build.onLoad({ filter: /\.css$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8');
        const plugins = [...(tailwind ? [tailwindcss()] : []), autoprefixer({ overrideBrowserslist: ['firefox >= 115'] })];
        const result = await postcss(plugins).process(source, { from: path });
        return {
          contents: result.css,
          loader: 'css',
        };
      });
    },
  };
}
