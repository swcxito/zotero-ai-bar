import type { WindowServices } from '../ui/shared/contract';
import { getString } from '../utils/locale';

export const windowServices: WindowServices = {
  t: getString,
};
