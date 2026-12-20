import type { ChatUI } from './chat/contract';
import type { MountDialog } from './modelDialog/contract';
import type { PreferencesUI } from './preferences/contract';
import type { MountPromptEditor } from './promptEditor/contract';

export interface BrowserUI {
  chat: ChatUI;
  preferences: PreferencesUI;
  mountModelDialog: MountDialog;
  mountPromptEditor: MountPromptEditor;
}
