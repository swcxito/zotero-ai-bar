import console from 'node:console';
import { writeFile } from 'node:fs/promises';
import { describeBuild } from './style-update.mjs';
import process from 'node:process';
import { Build, Config } from 'zotero-plugin-scaffold';

process.env.ZAIBAR_WATCH = '1';
const dist = process.env.NODE_ENV === 'test' ? '.scaffold/test-next' : '.scaffold/dev-next';
try {
  const context = await Config.loadConfig({ dist });
  await new Build(context).run();
  if (process.env.NODE_ENV === 'development') {
    const info = await describeBuild(dist, context.build.define);
    await writeFile(dist + '/build.json', JSON.stringify(info));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
