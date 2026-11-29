import { getString } from '../utils/locale';

export function createToolActivity(doc: Document) {
  const root = doc.createElement('div');
  root.className = 'chat-tool-activity my-2';
  const button = ztoolkit.UI.createElement(doc, 'button', {
    namespace: 'html',
    attributes: { type: 'button', 'data-zaibar-copy-ignore': '' },
    classList: [
      'chat-tool-activity-toggle',
      'cursor-pointer',
      'select-none',
      'text-left',
      'text-xs',
      'font-medium',
      'text-slate-600',
      'dark:text-zinc-300',
    ],
    properties: { textContent: getString('chat-tool-activity') },
  });
  const status = doc.createElement('span');
  status.className = 'chat-tool-activity-status ml-2 text-xs text-slate-500 dark:text-zinc-400';
  status.setAttribute('role', 'status');
  status.setAttribute('data-zaibar-copy-ignore', '');
  const panel = doc.createElement('div');
  panel.className = 'chat-tool-activity-panel';
  const content = doc.createElement('div');
  content.className = 'chat-tool-activity-content';
  panel.appendChild(content);
  root.append(button, status, panel);

  function setExpanded(expanded: boolean) {
    root.toggleAttribute('data-open', expanded);
    button.setAttribute('aria-expanded', String(expanded));
    panel.toggleAttribute('inert', !expanded);
  }

  button.addEventListener('click', () => {
    const expanded = !root.hasAttribute('data-open');
    root.toggleAttribute('data-user-collapsed', !expanded);
    setExpanded(expanded);
  });
  setExpanded(true);
  return {
    root,
    content,
    setExpanded,
    openForProgress() {
      if (!root.hasAttribute('data-user-collapsed')) setExpanded(true);
    },
    setStatus(text: string) {
      if (status.textContent !== text) status.textContent = text;
    },
  };
}
