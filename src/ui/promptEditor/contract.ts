import type { UserPrompt } from '../../types';
import type { WindowServices } from '../shared/contract';

export interface PromptEditorProps extends WindowServices {
  initial: UserPrompt[];
}

export type MountPromptEditor = (props: PromptEditorProps) => {
  read: () => UserPrompt[];
  destroy: () => void;
};
