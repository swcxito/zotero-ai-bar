import { getString } from '../utils/locale';
import type { RuntimeSettings } from '../ui/modelDialog/contract';

type Options = Omit<RuntimeSettings, 'choose' | 'launchHelp' | 'helpUrl'> &
  ({ help: 'codex-integration' | 'claude-code-integration' } | { helpUrl: string });
export function createSubscriptionRuntimeSettings(win: Window, options: Options): RuntimeSettings {
  const language = String(Zotero.locale).toLowerCase().startsWith('zh') ? 'zh-cn' : 'en';
  const helpUrl = 'helpUrl' in options ? options.helpUrl : `https://zotero.fukeke.com/${language}/reference/${options.help}/`;
  return {
    ...options,
    helpUrl,
    launchHelp: () => Zotero.launchURL(helpUrl),
    async choose() {
      const selected = await new ztoolkit.FilePicker(getString('subscription-choose-program'), 'open', undefined, undefined, win).open();
      return !win.closed && selected ? selected : undefined;
    },
  };
}
