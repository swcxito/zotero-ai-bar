// SPDX-License-Identifier: AGPL-3.0-only
import { z } from 'zod';
import type { CompactToolDetails } from '../types/chatUIMessage';
import { resolveToolIcon, textPresentationItem, type DerivedMessagePresentation, type PresentationItem } from '../utils/chatMessagePresentation';

// Only the completed, user-visible cards belong here. Never serialize SDK parts,
// raw tool arguments, provider metadata or session-scoped payload references.
const activityItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('reasoning'), summary: z.string(), text: z.string(), durationMs: z.number().optional(), aborted: z.boolean() }),
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({
    kind: z.literal('tool'),
    toolName: z.string(),
    labelKey: z.string().optional(),
    label: z.string().optional(),
    summary: z.string(),
    isError: z.boolean(),
    details: z.union([
      z.string(),
      z.object({ kind: z.literal('error'), message: z.string() }),
      z.object({ kind: z.literal('grep'), params: z.array(z.string()), results: z.string().optional() }),
    ]),
  }),
  z.object({
    kind: z.literal('resolved-ask'),
    summary: z.string(),
    answers: z.array(z.object({ question: z.string(), selectedOptions: z.array(z.string()), customInput: z.string().optional() })),
  }),
]);
export type SavedActivity = z.infer<typeof activityItem>;

export function sanitizeActivity(data: unknown): SavedActivity[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((value) => {
    const item = activityItem.safeParse(value);
    return item.success ? [item.data] : [];
  });
}

function toolDetails(details: CompactToolDetails, summary: string) {
  if (typeof details === 'string') return details;
  switch (details.kind) {
    case 'deferred-text':
      return details.preview;
    case 'grep':
      return { kind: details.kind, params: details.params, results: details.results };
    case 'figures':
      return [details.title, details.caption].filter(Boolean).join('\n') || summary;
    case 'error':
      return details;
    default:
      return summary;
  }
}

export function completedActivity(presentation: DerivedMessagePresentation): SavedActivity[] {
  const activity: SavedActivity[] = [];
  const items = [...presentation.activityItems, ...presentation.visibleItems];
  for (const [index, item] of items.entries()) {
    if (item.kind === 'reasoning' || item.kind === 'resolved-ask') activity.push(item);
    else if (item.kind === 'tool' && !item.running) activity.push({ ...item, details: toolDetails(item.details, item.summary) });
    else if (item.kind === 'text' && (item.commentary || index < presentation.activityItems.length)) activity.push(item);
    else if (item.kind === 'translation' && item.isToolTranslation) {
      activity.push({
        kind: 'tool',
        toolName: 'translate',
        summary: item.data.textType || 'translate',
        details: item.data.translatedText || '',
        isError: false,
      });
    }
  }
  return sanitizeActivity(activity);
}

export function savedPresentation(activity: SavedActivity[], answer: string): DerivedMessagePresentation {
  const cards = activity.map((item, index): PresentationItem => {
    const key = 'saved:' + index;
    switch (item.kind) {
      case 'text':
        return { ...item, key, commentary: true, pending: false, isFinal: false, streaming: false };
      case 'tool':
        return {
          ...item,
          key,
          toolCallId: key,
          icon: resolveToolIcon(item.toolName, item.labelKey),
          state: item.isError ? 'output-error' : 'output-available',
          running: false,
          defaultExpanded: false,
        };
      case 'reasoning':
        return { ...item, key, streaming: false };
      case 'resolved-ask':
        return { ...item, key };
    }
  });
  const hasActivity = cards.some((item) => item.kind !== 'reasoning');
  const visibleItems = hasActivity ? [] : cards;
  const text = textPresentationItem(answer, 'done', undefined, 0);
  if (text) visibleItems.push(text);
  return {
    activityItems: hasActivity ? cards : [],
    visibleItems,
    sources: [],
    hasActivity,
    hasFinalAnswer: true,
    activityStatus: '',
    answerMarkdown: answer,
    historyMarkdown: answer,
    inToolPhase: false,
  };
}
