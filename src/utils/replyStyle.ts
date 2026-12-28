import type { UserPrompt } from '../types';
import { getPref } from './prefs';
import { textFingerprint } from './textPrimitives';
import { isReplyStylePrompt } from './userPrompts';

/** A saved custom prompt that can be used as a reply style: it exists, has text, and is not toolbar-only. */
export function findReplyStyle(id: string | undefined): UserPrompt | undefined {
  if (!id) return undefined;
  return (addon.data.userPrompts ?? []).find((prompt) => prompt.id === id && isReplyStylePrompt(prompt));
}

/** The reply style a new conversation starts with; '' when none is set or the prompt is gone. */
export function defaultReplyStyleId(): string {
  const id = getPref('chat.defaultReplyStyle');
  return typeof id === 'string' && findReplyStyle(id) ? id : '';
}

/** Identifies a conversation's reply style and its text; '' for none. Changes when the user switches or edits the style. */
export function replyStyleFingerprint(id: string | undefined): string {
  const style = findReplyStyle(id);
  return style ? String(textFingerprint(`${style.id}\n${style.prompt.trim()}`)) : '';
}

/** System prompt section for a conversation's reply style. Placed last so a change keeps the earlier prefix cacheable. */
export function replyStyleSection(style: UserPrompt): string {
  return `\n\n# Reply Style
The user chose the reply style below for this conversation. Follow it in every reply. Where it conflicts with the tone or structure guidance above, follow the reply style. Keep the accuracy, Markdown, formula, document context tag, tool and citation rules above.

<reply-style>
${style.prompt.trim()}
</reply-style>`;
}
