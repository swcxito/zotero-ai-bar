/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * agentSchemas.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { parseRanges } from './readRanges';
import { z } from 'zod';
import { translationFields } from './translation';

const askUserOptionSchema = z.object({
  label: z.string().min(1).describe('Short label shown for this option.'),
  description: z.string().describe('One short sentence explaining the option or its impact.'),
});

const askUserQuestionSchema = z.object({
  question: z.string().describe('The clarifying question to ask the user.'),
  options: z
    .array(askUserOptionSchema)
    .min(2)
    .max(5)
    .nullable()
    .describe('2–5 structured options, or null to request a free-text answer without showing choices.'),
  isOther: z
    .boolean()
    .optional()
    .default(true)
    .describe('When options are present, whether to show an additional free-text answer. Defaults to true and is ignored when options is null.'),
  isSecret: z.boolean().optional().default(false).describe('Whether free-text input should be masked while the user types.'),
  multiple: z.boolean().optional().describe('Whether the user can select multiple options.'),
});

export const askUserSchema = z.object({
  questions: z.array(askUserQuestionSchema).min(1).max(5).describe('One or more questions to ask the user.'),
});

export type AskUserPayload = z.infer<typeof askUserSchema>;

export const explicitItemIdSchema = z.number().int().positive().describe('The Zotero item or attachment ID. Required in the global assistant.');

export const grepSchema = z.object({
  pattern: z
    .string()
    .describe(
      'Case-insensitive literal or regex pattern to search for in the document. Use this to locate specific sections before reading them in detail with the `read` tool.'
    ),
  itemId: z.number().optional().describe('The Zotero item or attachment ID to search. Omit to search the current document.'),
  useRegex: z
    .boolean()
    .optional()
    .default(true)
    .describe(
      'Treat pattern as a linear-time RE2 regular expression (default: true; no backreferences or lookaround). Set to false for a literal case-insensitive match.'
    ),
  maxResults: z
    .number()
    .int()
    .min(1)
    .max(500)
    .optional()
    .default(50)
    .describe('Maximum number of matching excerpts to return (default 50, max 500).'),
  offset: z.number().int().min(0).optional().default(0).describe('Zero-based match offset for paginating large result sets.'),
});

export type GrepPayload = z.infer<typeof grepSchema>;

const range = z
  .string()
  .max(8192)
  .superRefine((value, ctx) => {
    try {
      parseRanges(value);
    } catch (error) {
      ctx.addIssue({ code: 'custom', message: (error as Error).message });
    }
  });
const readFields = z
  .object({
    itemId: z.number().int().positive().optional().describe('Zotero item or attachment ID. Defaults to this article.'),
    fullText: z.boolean().optional().describe('Read the entire document text. Cannot be combined with a range.'),
    figures: z.boolean().optional().describe('Return the numbered figure index without image data. Can combine with fullText or pageRange.'),
    pageRange: range.optional().describe('One-based PDF pages, e.g. 5-10,15,20-25.'),
    lineRange: range.optional().describe('One-based global lines, e.g. 15,30-42.'),
    contextLines: z.number().int().min(0).max(10).optional().describe('Surrounding lines for lineRange only (default 2).'),
  })
  .strict();
function validateRead(input: z.infer<typeof readFields>, ctx: z.RefinementCtx) {
  if (!input.fullText && !input.figures && !input.pageRange && !input.lineRange)
    ctx.addIssue({ code: 'custom', message: 'MISSING_READ_TARGET: Specify fullText: true, figures: true, pageRange, or lineRange.' });
  if (
    [input.fullText, input.pageRange, input.lineRange].filter(Boolean).length > 1 ||
    (input.lineRange && input.figures) ||
    (input.contextLines !== undefined && !input.lineRange)
  )
    ctx.addIssue({
      code: 'custom',
      message: 'Choose one of fullText, pageRange or lineRange. Only lineRange accepts contextLines and cannot include figures.',
    });
}
export const readSchema = readFields.superRefine(validateRead);
export const globalReadSchema = readFields.extend({ itemId: explicitItemIdSchema }).superRefine(validateRead);
export type ReadPayload = z.infer<typeof readSchema>;
export const getFigureSchema = z
  .object({
    itemId: z.number().int().positive().optional().describe('Zotero item or attachment ID. Defaults to this article.'),
    figureNumber: z.string().trim().min(1).max(100).describe('Printed figure label, e.g. 2, 3b, 4-20, A-3, S1, Extended Data 2.'),
  })
  .strict();
export type GetFigurePayload = z.infer<typeof getFigureSchema>;

const pagination = { offset: z.number().int().nonnegative().default(0), limit: z.number().int().min(1).max(100).default(20) };
export function itemsSchema(globalAssistant = false) {
  return z
    .object({
      source: z
        .enum(['current', 'selected', 'ids'])
        .optional()
        .describe('Current reader, selected library items, or explicit IDs. Inferred from itemIds; defaults to current in article mode.'),
      itemIds: z.array(explicitItemIdSchema).min(1).optional(),
      ...pagination,
    })
    .strict()
    .superRefine(({ source, itemIds }, ctx) => {
      if ((source === 'ids' && !itemIds) || (source && source !== 'ids' && itemIds) || (globalAssistant && !source && !itemIds))
        ctx.addIssue({
          code: 'custom',
          message: 'Specify current, selected or a non-empty itemIds list. Do not combine current or selected with itemIds.',
        });
    });
}
export type GetItemsPayload = z.infer<ReturnType<typeof itemsSchema>>;

export const globSchema = z.object({
  query: z.string().trim().min(1).describe('Search title, creators, year, abstract and DOI.'),
  useRegex: z.boolean().default(false).describe('Use a case-insensitive RE2 pattern instead of ordinary search.'),
  itemType: z.string().optional(),
  tag: z.string().optional(),
  offset: pagination.offset,
  limit: z.number().int().min(1).max(500).default(50),
});

export type GlobPayload = z.infer<typeof globSchema>;

export const treeSchema = z.object({
  rootCollectionPath: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(20)
    .optional()
    .describe(
      'Start from a collection by its exact name path, from the library top level downward, e.g. ["Parent", "Child"]. Do not include the library name. Prefer this when the tree output only contains collection names.'
    ),
  rootCollectionKey: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('Start from a specific collection key. Use only when the key is already known; omit to start from the library root.'),
  depth: z.number().int().min(1).max(5).optional().default(2).describe('Maximum depth of subcollections to traverse (1–5).'),
  includeItems: z.boolean().optional().default(true).describe('Whether to list item titles under leaf collections.'),
  itemLimit: z.number().int().min(1).max(200).optional().default(20).describe('Max items to list per collection when includeItems is true (1–200).'),
});

export type TreePayload = z.infer<typeof treeSchema>;

export const searchPapersSchema = z.object({
  title: z.string().trim().min(1).max(500).describe('The complete or partial title of the paper to search for.'),
  limit: z.number().int().min(1).max(10).optional().default(5).describe('Maximum number of Crossref candidates to return (default 5, max 10).'),
});

export type SearchPapersPayload = z.infer<typeof searchPapersSchema>;

const doiSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine(
    (value) => /^(?:(?:https?:\/\/(?:dx\.)?doi\.org\/)|doi:\s*)?10\.\d{4,9}\/\S+$/i.test(value),
    'A valid DOI is required, for example 10.1000/example.'
  );

export const addPaperSchema = z.object({
  doi: doiSchema.describe('The DOI returned by search_papers.'),
  title: z.string().trim().min(1).max(500).describe('The candidate title returned by search_papers, used for duplicate checking.'),
});

export type AddPaperPayload = z.infer<typeof addPaperSchema>;

export const translateSchema = z.object({
  originalText: translationFields.originalText.describe('The original text being translated.'),
  translatedText: translationFields.translatedText.describe('The translated text.'),
  textType: z
    .enum(['word', 'abbreviation'])
    .describe(
      'Type of the selected text. Use this tool ONLY for single words and abbreviations. For sentences or paragraphs, output the translation directly in your response text.'
    ),
  pronunciation: translationFields.pronunciation
    .optional()
    .describe('IPA pronunciation of the original word (for words only). Always the source-language pronunciation, never of the translation.'),
  pos: translationFields.pos.optional().describe('Primary part of speech (for words only), e.g. "adj.", "n.", "v.". REQUIRED for textType="word".'),
  explanation: translationFields.explanation
    .optional()
    .describe(
      'For words, the primary translated meaning in context without any POS prefix; for abbreviations, a brief explanation. REQUIRED for textType="word".'
    ),
  otherMeanings: translationFields.otherMeanings
    .optional()
    .describe(
      'Other common meanings (for words only). Array of {pos, translatedText} objects, where translatedText is an array of strings. Example: [{"pos":"v.","translatedText":["制造","捏造"]}].'
    ),
  fullForm: translationFields.fullForm.optional().describe('Full form in English (for abbreviations only).'),
  targetLanguage: translationFields.targetLanguage.optional().describe('Target language name.'),
});

export const capturePageSchema = z.object({
  pageNumber: z.number().int().min(1).describe('The 1-based page number to capture.'),
  itemId: z.number().int().optional().describe('Zotero item ID. Defaults to the current document.'),
});

export type CapturePagePayload = z.infer<typeof capturePageSchema>;

export type TranslatePayload = z.infer<typeof translateSchema>;
