import { chatUI } from './chat/index';
import { mountModelDialog } from './modelDialog/index';
import { preferencesUI } from './preferences/index';
import { mountPromptEditor } from './promptEditor/index';
import type { BrowserUI } from './contract';

export const browserUI: BrowserUI = {
  chat: chatUI,
  preferences: preferencesUI,
  mountModelDialog,
  mountPromptEditor,
};

Object.assign(globalThis, { __zaibarUI: browserUI });
