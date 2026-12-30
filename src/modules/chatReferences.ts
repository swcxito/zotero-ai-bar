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

export function formatReference(reference: ChatReference, context?: string[]): string {
  const parts: string[] = [];
  if (context?.[0]) parts.push(`<context>${context[0]}</context>`);
  parts.push(`<selection>\n${reference.text}\n</selection>`);
  if (context?.[2]) parts.push(`<context>${context[2]}</context>`);
  if (reference.comment) parts.push(`User comment:\n${reference.comment}`);
  return parts.join('\n') + '\n\n';
}

export function displayReferences(drafts: DraftReference[]): ChatReference[] {
  return drafts.map(({ text, comment, location }) => ({ text, comment, location }));
}
