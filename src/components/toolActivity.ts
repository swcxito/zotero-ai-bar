import { getString } from '../utils/locale';
import { getChatUI, ownChatView } from './chatRuntime';

export function createToolActivity(doc: Document) {
  const root = doc.createElement('div');
  root.className = 'chat-tool-activity my-2';
  const { destroy, ...controls } = getChatUI(doc).activity(root, getString('chat-tool-activity'));
  ownChatView(root, destroy);
  return { root, ...controls };
}
