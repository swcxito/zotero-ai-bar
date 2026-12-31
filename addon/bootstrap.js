/**
 * Most of this code is from Zotero team's official Make It Red example[1]
 * or the Zotero 7 documentation[2].
 * [1] https://github.com/zotero/make-it-red
 * [2] https://www.zotero.org/support/dev/zotero_7_for_developers
 */

var chromeHandle;
const watching = '__resourceRef__' !== '__addonRef__';

// A debugger reload can return while Zotero is still running the startup hooks.
async function reportStartup(rootURI, status) {
  if (!watching || !rootURI.startsWith('file:')) return;
  const dir = Services.io.newURI(rootURI).QueryInterface(Components.interfaces.nsIFileURL).file.parent;
  await IOUtils.writeUTF8(PathUtils.join(dir.path, status), '__resourceRef__');
}

function install(data, reason) {}

async function startup({ id, version, resourceURI, rootURI }, reason) {
  Services.console.logStringMessage(`[zaibar-bootstrap] startup begin, version=${version}`);
  var aomStartup = Components.classes['@mozilla.org/addons/addon-manager-startup;1'].getService(Components.interfaces.amIAddonManagerStartup);
  var manifestURI = Services.io.newURI(rootURI + 'manifest.json');
  const packages = [['content', '__addonRef__', rootURI + 'content/']];
  if (watching) packages.push(['content', '__resourceRef__', rootURI + 'content/']);
  chromeHandle = aomStartup.registerChrome(manifestURI, packages);

  /**
   * Global variables for plugin code.
   * The `_globalThis` is the global root variable of the plugin sandbox environment
   * and all child variables assigned to it is globally accessible.
   * See `src/index.ts` for details.
   */
  const ctx = { rootURI };
  ctx._globalThis = ctx;

  // The bundle prelude installs required globals from the shared compatibility source.
  try {
    Services.console.logStringMessage(`[zaibar-bootstrap] loading sub-script ${rootURI}content/scripts/__addonRef__.js`);
    Services.scriptloader.loadSubScriptWithOptions(`${rootURI}content/scripts/__addonRef__.js`, { target: ctx, ignoreCache: watching });
    if (!ctx.addon || ctx.addon !== Zotero.__addonInstance__) throw new Error('Plugin instance was not replaced');
    await ctx.addon.hooks.onStartup();
    await reportStartup(rootURI, 'ready');
    Services.console.logStringMessage('[zaibar-bootstrap] onStartup completed');
  } catch (e) {
    Services.console.logStringMessage(`[zaibar-bootstrap] onStartup FAILED: ${e}`);
    await reportStartup(rootURI, 'failed');
    throw e;
  }
}

async function onMainWindowLoad({ window }, reason) {
  await Zotero.__addonInstance__?.hooks.onMainWindowLoad(window);
}

async function onMainWindowUnload({ window }, reason) {
  await Zotero.__addonInstance__?.hooks.onMainWindowUnload(window);
}

async function shutdown({ id, version, resourceURI, rootURI }, reason) {
  if (reason === APP_SHUTDOWN) {
    return;
  }

  try {
    await Zotero.__addonInstance__?.hooks.onShutdown();
  } finally {
    if (chromeHandle) {
      chromeHandle.destruct();
      chromeHandle = null;
    }
  }
}

async function uninstall(data, reason) {}
