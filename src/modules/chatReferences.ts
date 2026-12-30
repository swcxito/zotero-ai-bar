// SPDX-License-Identifier: AGPL-3.0-only
import type { UserModelMessage } from 'ai';
import { imageMessageParts, type ChatImage } from '../utils/chatImages';
import type { ReferenceLocation } from '../types/referenceLocation';

export interface ChatReference {
  text: string;
  comment?: string;
  location?: ReferenceLocation;
}

export interface DraftReference extends ChatReference {
  key: string;
  contextPromise?: Promise<string[] | undefined>;
}

export interface ReferenceContext {
  before?: string;
  after?: string;
}

export interface ResolvedReference extends ChatReference {
  context?: ReferenceContext;
}

export function resolveReference({ text, comment, location }: ChatReference, surrounding?: string[]): ResolvedReference {
  // The reader's middle element can be a partial match. Always use the actual selection.
  const before = surrounding?.[0];
  const after = surrounding?.[2];
  return { text, comment, location, ...((before || after) && { context: { before, after } }) };
}

function element(name: string, value: string): string {
  const escaped = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return `<${name}>${escaped}</${name}>`;
}

function referencePart({ text, context, comment }: ResolvedReference, index: number) {
  const lines = [`<reference id="${index + 1}">`];
  if (context?.before) lines.push(element('context_before', context.before));
  lines.push(element('selection', text));
  if (context?.after) lines.push(element('context_after', context.after));
  if (comment) lines.push(element('comment', comment));
  // Retain a separator even on transports that concatenate adjacent text parts.
  lines.push('</reference>\n\n');
  return { type: 'text' as const, text: lines.join('\n') };
}

/** A single user turn. Keep each quote intact and the overall request last. */
export function buildUserContent({
  references = [],
  images = [],
  prompt,
  prefix = '',
}: {
  references?: readonly ResolvedReference[];
  images?: (ChatImage | string)[];
  prompt: string;
  prefix?: string;
}): UserModelMessage['content'] {
  if (!references.length && !images.length) return prefix + prompt;
  const parts = references.map(referencePart);
  if (prefix) parts.unshift({ type: 'text', text: prefix });
  return [...parts, ...imageMessageParts(images), ...(prompt.trim() ? [{ type: 'text' as const, text: prompt }] : [])];
}

export function displayReferences(references: readonly ChatReference[]): ChatReference[] {
  return references.map(({ text, comment, location }) => ({ text, comment, location }));
}
