import console from 'node:console';
import { readFile } from 'node:fs/promises';
import { changedStyles, publishStyles } from './style-update.mjs';
import process from 'node:process';
import { Config, Serve } from 'zotero-plugin-scaffold';
import { buildFresh, buildInputs, publishBuild, waitForStartup, watchChanges } from './hot-reload.mjs';

process.env.NODE_ENV = 'development';
// Stop only the Zotero instance launched by this server.
process.env.ZOTERO_PLUGIN_KILL_COMMAND = process.platform === 'win32' ? 'cmd /c exit 0' : 'true';
const dist = '.scaffold/dev';
const staged = '.scaffold/dev-next';
let server;
let activeBuild;

async function rebuild(paths, superseded) {
  if (server) {
    console.log('Changed:', paths.join(', '));
    await server.ctx.hooks.callHook('serve:onChanged', server.ctx, paths[0]);
  }
  await buildFresh('development');
  if (superseded()) return;
  const next = JSON.parse(await readFile(staged + '/build.json', 'utf8'));
  const styles = changedStyles(activeBuild, next);
  if (styles) {
    if (styles.length) {
      // If a swap fails, resend all sheets on the next successful build,
      // including a change that was reverted before Zotero acknowledged it.
      activeBuild.styles = {};
      await publishStyles(staged, dist, styles, next.resourceRef);
      activeBuild.styles = next.styles;
      console.log('Styles refreshed:', styles.join(', '));
    } else console.log('No build changes.');
    return;
  }
  await publishBuild(staged, dist);
  activeBuild = undefined;

  if (!server) {
    // The initial build uses the same queue so a compile error is recoverable
    // before Zotero launches and edits during startup are not lost.
    const context = await Config.loadConfig({ dist, server: { prebuild: false, startArgs: ['-no-remote'] } });
    server = new Serve(context);
    server.watch = async () => {}; // Replace scaffold's change-only watcher.
    process.once('SIGINT', server.exit);
    process.once('SIGTERM', server.exit);
    try {
      await server.run();
    } catch (error) {
      console.error(error);
      await changes.close();
      server.runner?.zotero?.kill();
      process.exit(1);
    }
    await waitForStartup(dist);
    activeBuild = next;
    await context.hooks.callHook('serve:ready', context);
    console.log('Zotero AI Bar ready. Watching for changes.');
    return;
  }

  if (server.ctx.server.asProxy) await server.runner.reloadAllProxyPlugins();
  else await server.runner.reloadTemporaryPluginById(server.ctx.id);
  await waitForStartup(dist);
  activeBuild = next;
  await server.ctx.hooks.callHook('serve:onReloaded', server.ctx);
  console.log('Zotero AI Bar reloaded.');
}

const changes = await watchChanges(buildInputs, rebuild, (error) => console.error(error.message));
changes.start({ initialBuild: true });
