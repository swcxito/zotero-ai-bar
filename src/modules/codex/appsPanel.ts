import type { AppsData } from '../../ui/modelDialog/contract';
import { appInstallUrl, selectApp, selectedAppIds, visibleApps } from './apps';
import { codexRuntime } from './runtime';
import { getString } from '../../utils/locale';

export function appsPanelData(account: string): AppsData {
  const selected = selectedAppIds(account);
  const apps = visibleApps(codexRuntime.apps, selected);
  const visibleIds = new Set(apps.map((app) => app.id));
  const hidden = codexRuntime.apps.filter((app) => !visibleIds.has(app.id)).length;
  return {
    rows: apps.map((app) => {
      const url = appInstallUrl(app.installUrl);
      return {
        id: app.id,
        name: app.name,
        description: app.description,
        selected: selected.includes(app.id),
        accessible: app.isAccessible,
        manage: url ? () => Zotero.launchURL(url) : undefined,
      };
    }),
    loading: codexRuntime.appsLoading,
    status: codexRuntime.appsStatus || (!codexRuntime.apps.length ? getString('codex-apps-empty') : ''),
    more: hidden ? getString('codex-apps-hidden', { args: { count: hidden } }) : '',
    load: () => codexRuntime.loadAppsOnce(),
    refresh: () => void codexRuntime.refreshApps().catch(() => undefined),
    select(id, checked) {
      if (codexRuntime.accountKey !== account) return;
      selectApp(account, id, checked);
      codexRuntime.changed();
    },
  };
}
