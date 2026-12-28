import type { FluentMessageId } from '../../typings/i10n';
import type { UserPrompt, UserPromptType } from '../types';

export const USER_PROMPT_TYPES: readonly UserPromptType[] = ['general', 'tool', 'style'];

export const USER_PROMPT_TYPE_LABEL_KEYS: Record<UserPromptType, FluentMessageId> = {
  general: 'pref-prompteditor-type-general',
  tool: 'pref-prompteditor-type-tool',
  style: 'pref-prompteditor-type-style',
};

export const USER_PROMPT_TYPE_HINT_KEYS: Record<UserPromptType, FluentMessageId> = {
  general: 'pref-prompteditor-type-general-hint',
  tool: 'pref-prompteditor-type-tool-hint',
  style: 'pref-prompteditor-type-style-hint',
};

/** Resolve a stored prompt type, defaulting legacy or unrecognized values to `'general'`. */
export function normalizeUserPromptType(value: unknown): UserPromptType {
  if (value === 'tool' || value === 'style' || value === 'general') return value;
  return 'general';
}

/** Whether a custom prompt should appear in the reader selection toolbar. */
export function isToolbarPrompt(prompt: UserPrompt): boolean {
  if (!prompt.prompt?.trim()) return false;
  const type = normalizeUserPromptType(prompt.type);
  return type === 'general' || type === 'tool';
}

/** Whether a custom prompt can be selected or applied as a chat reply style. */
export function isReplyStylePrompt(prompt: UserPrompt): boolean {
  if (!prompt.prompt?.trim()) return false;
  const type = normalizeUserPromptType(prompt.type);
  return type === 'general' || type === 'style';
}
