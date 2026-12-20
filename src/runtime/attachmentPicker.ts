import { getString } from '../utils/locale';
import { openChatSelectDialog } from './chatDialog';

export async function promptForAttachment(
  attachments: readonly Zotero.Item[],
  message: string,
  parentWindow: Window | null = Zotero.getMainWindow(),
  defaultAttachmentId?: number,
  signal?: AbortSignal
): Promise<Zotero.Item | undefined> {
  if (!attachments.length) return undefined;
  const doc = parentWindow?.document ?? Zotero.getMainWindow()?.document;
  if (!doc) return undefined;
  const defaultIndex = Math.max(
    0,
    attachments.findIndex((item) => item.id === defaultAttachmentId)
  );
  const choices = attachments.map((item) => {
    const title = String(item.getField('title') || '').trim();
    const filename = item.attachmentFilename;
    const label = title && filename && title !== filename ? `${title} — ${filename}` : title || filename;
    return label ? `${label} (#${item.id})` : `#${item.id}`;
  });
  const selected = await openChatSelectDialog(
    doc,
    {
      title: getString('attachment-select-title'),
      message,
      options: choices,
      defaultIndex,
    },
    signal
  );
  return selected !== undefined ? attachments[selected] : undefined;
}
