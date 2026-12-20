import { getChatUI } from './chatRuntime';
import type { ModalAction, ModalDialogProps } from '../ui/chat/contract';
import { ensureSkinStyles, registerChatSkinRoot } from '../utils/chatSkin';
import { getString } from '../utils/locale';

const activeDialogs = new Set<() => void>();

function mountModal<T>(
  doc: Document,
  buildProps: (resolve: (value: T | undefined) => void) => ModalDialogProps,
  signal?: AbortSignal
): Promise<T | undefined> {
  if (signal?.aborted) return Promise.resolve(undefined);
  const targetParent = doc.body ?? doc.documentElement;
  if (!targetParent) return Promise.resolve(undefined);

  ensureSkinStyles(doc);
  return new Promise<T | undefined>((resolvePromise) => {
    const host = doc.createElementNS('http://www.w3.org/1999/xhtml', 'div') as HTMLElement;
    host.className = 'zaibar-modal-host';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;';
    registerChatSkinRoot(host);
    targetParent.appendChild(host);

    const view = doc.defaultView;
    let settled = false;
    let destroyView: (() => void) | undefined;

    const close = (value: T | undefined) => {
      if (settled) return;
      settled = true;
      activeDialogs.delete(cancel);
      signal?.removeEventListener('abort', cancel);
      view?.removeEventListener('unload', cancel);
      view?.removeEventListener('pagehide', cancel);
      try {
        destroyView?.();
      } finally {
        host.remove();
        resolvePromise(value);
      }
    };
    const cancel = () => close(undefined);

    activeDialogs.add(cancel);
    signal?.addEventListener('abort', cancel, { once: true });
    view?.addEventListener('unload', cancel, { once: true });
    view?.addEventListener('pagehide', cancel, { once: true });

    try {
      destroyView = getChatUI(doc).dialog(host, buildProps(close));
    } catch (error) {
      activeDialogs.delete(cancel);
      signal?.removeEventListener('abort', cancel);
      view?.removeEventListener('unload', cancel);
      view?.removeEventListener('pagehide', cancel);
      host.remove();
      throw error;
    }
  });
}

export function openChatConfirmDialog(
  doc: Document,
  options: { title: string; message: string; actions: ModalAction[] },
  signal?: AbortSignal
): Promise<string | undefined> {
  return mountModal<string>(
    doc,
    (resolve) => ({
      mode: 'confirm',
      title: options.title,
      message: options.message,
      actions: options.actions,
      resolve,
    }),
    signal
  );
}

export function openChatSelectDialog(
  doc: Document,
  options: { title: string; message: string; options: string[]; defaultIndex?: number; confirmLabel?: string; cancelLabel?: string },
  signal?: AbortSignal
): Promise<number | undefined> {
  return mountModal<number>(
    doc,
    (resolve) => ({
      mode: 'select',
      title: options.title,
      message: options.message,
      options: options.options,
      defaultIndex: options.defaultIndex ?? 0,
      confirmLabel: options.confirmLabel ?? getString('dialog-confirm'),
      cancelLabel: options.cancelLabel ?? getString('dialog-cancel'),
      resolve,
    }),
    signal
  );
}

export function closeChatDialogsForShutdown(): void {
  for (const cancel of [...activeDialogs]) cancel();
}
