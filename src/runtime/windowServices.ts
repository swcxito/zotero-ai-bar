import type { WindowServices } from '../ui/shared/contract';
import { getString } from '../utils/locale';
import { getModelIconPath } from '../utils/modelAnalyzer';
import { Icons, ModelIcons } from '../utils/icons';
import { IconView } from '../utils/iconView';

const iconSizes: Record<string, number> = { CloseCircle: 0.875, Close: 1.125, Brain: 0.875, Quote: 0.75, Send: 1.25, Stop: 1.25 };

export const windowServices: WindowServices = {
  t: getString,
  icon(target, key) {
    const markup = Object.hasOwn(Icons, key) ? Icons[key as keyof typeof Icons] : getModelIconPath(key);
    if (markup && markup !== ModelIcons.custom) {
      ztoolkit.UI.appendElement(IconView({ iconMarkup: markup, sizeRem: iconSizes[key] ?? 1 }), target);
    }
  },
};
