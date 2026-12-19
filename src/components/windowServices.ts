import type { WindowServices } from '../ui/shared/contract';
import { getString } from '../utils/locale';
import { getModelIconPath } from '../utils/modelAnalyzer';
import { Icons, ModelIcons } from './common';
import { IconView } from './iconView';

export const windowServices: WindowServices = {
  t: getString,
  icon(target, key) {
    const markup = Object.hasOwn(Icons, key) ? Icons[key as keyof typeof Icons] : getModelIconPath(key);
    if (markup && markup !== ModelIcons.custom) {
      ztoolkit.UI.appendElement(IconView({ iconMarkup: markup, sizeRem: key === 'Close' ? 1.125 : 1 }), target);
    }
  },
};
