import type { PreferencesUI } from '../ui/preferences/contract';
import { getBrowserUI } from './uiRuntime';

export function getPreferencesUI(doc: Document): PreferencesUI {
  return getBrowserUI(doc).preferences;
}
