/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * agentTools.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { tool, asSchema } from 'ai';
import type { z } from 'zod';
import type { Session, AgentUserAnswer } from './chatManager';
import type { ChatSessionKind } from './chatWorkspace';
import { searchItemAttachments, getSelectedLibraryItems, readItemText, searchLibraryItems, buildLibraryTree } from '../utils/zoteroItemAccess';
import { onAgentAskUser } from '../ui/hosts/chat/chatUI';
import { getReaderByTabId } from './tabObserver';
import { capturePageByNumber, getOrOpenPDFReaderForItem } from './capture';
import { checkModelSupportsImage } from '../utils/providers';
import { addPaperToZotero, searchCrossrefPapers } from './literatureTools';
import { attachmentSource, getItem, AttachmentSelectionError } from '../utils/attachments';
import { getPref } from '../utils/prefs';
import { getString } from '../utils/locale';
import { sessionMessageContainer } from '../utils/chatSessionDOM';
import { promptForAttachment } from '../runtime/attachmentPicker';
import {
  askUserSchema,
  grepSchema,
  readSchema,
  explicitItemIdSchema,
  getSelectedItemsSchema,
  globSchema,
  treeSchema,
  translateSchema,
  capturePageSchema,
  searchPapersSchema,
  addPaperSchema,
  type AskUserPayload,
  type GrepPayload,
  type ReadPayload,
  type GetSelectedItemsPayload,
  type GlobPayload,
  type TreePayload,
  type TranslatePayload,
  type CapturePagePayload,
  type SearchPapersPayload,
  type AddPaperPayload,
} from '../utils/agentSchemas';

export type {
  AskUserPayload,
  GrepPayload,
  ReadPayload,
  GlobPayload,
  TreePayload,
  TranslatePayload,
  CapturePagePayload,
  SearchPapersPayload,
  AddPaperPayload,
} from '../utils/agentSchemas';

function getSession(options: { experimental_context?: unknown }): Session | undefined {
  return options.experimental_context as Session | undefined;
}

interface SharedToolDefinition {
  description: string;
  inputSchema: z.ZodTypeAny;
  execute: (input: any, options: any) => Promise<any>;
}
const sharedToolDefinitions = new Map<object, SharedToolDefinition>();
function defineSharedTool(definition: SharedToolDefinition) {
  const sdkTool = tool({ ...definition, inputSchema: asSchema(definition.inputSchema) });
  sharedToolDefinitions.set(sdkTool, definition);
  return sdkTool;
}

/** Both backends call the same handlers; Codex arguments are validated before any Zotero access. */
export function getSharedToolDefinitions(kind?: ChatSessionKind): Record<string, SharedToolDefinition> {
  return Object.fromEntries(Object.entries(buildTools(kind)).map(([name, sdkTool]) => [name, sharedToolDefinitions.get(sdkTool)!]));
}

function defineDocumentTool({ globalInputSchema, ...definition }: SharedToolDefinition & { globalInputSchema: z.ZodTypeAny }) {
  return {
    article: defineSharedTool({ ...definition, description: `${definition.description} If itemId is omitted, use the current article document.` }),
    global: defineSharedTool({
      ...definition,
      description: `${definition.description} Always supply an explicit itemId in the global assistant.`,
      inputSchema: globalInputSchema,
    }),
  };
}

function documentToolItemId(itemId: number | undefined, session: Session | undefined): number {
  if (itemId !== undefined) return itemId;
  if (session?.kind === 'global-agent') {
    throw new Error(
      'The global assistant requires an explicit itemId. Use the current PDF attachment ID from the conversation or find an item with glob or get_selected_items.'
    );
  }
  if (!session?.itemId) throw new Error('No item specified and no current document is open.');
  return session.itemId;
}

// ───────────────────────────────────────────────────────────────────────────
// Tool definitions with execute functions. The AI SDK executes these
// automatically inside ToolLoopAgent; ask_user pauses the loop until the
// user answers in the chat UI.
// ───────────────────────────────────────────────────────────────────────────

export const askUserTool = defineSharedTool({
  description:
    'Ask the user one or more clarifying questions. Options use label/description objects; set options to null for free text only. Free text alongside choices is enabled by default; set isOther to false to hide it.',
  inputSchema: askUserSchema,
  execute: async (input: AskUserPayload, options): Promise<AgentUserAnswer[]> => {
    const session = getSession(options);
    if (!session) {
      throw new Error('No session context for ask_user');
    }
    return new Promise<AgentUserAnswer[]>((resolve, reject) => {
      session.pending.userAnswerResolve = resolve;
      session.pending.userAnswerReject = reject;
      onAgentAskUser(session, input);
    });
  },
});

const grepTool = defineDocumentTool({
  description:
    'Search the full text of an article using a case-insensitive literal or regex pattern. Returns line numbers and PDF page numbers for each match. A parent item ID searches all its attachments; each match includes its attachment ID and title. An attachment ID searches that file only.',
  inputSchema: grepSchema,
  globalInputSchema: grepSchema.extend({ itemId: explicitItemIdSchema }),
  execute: async (input: GrepPayload, options) => {
    const itemId = documentToolItemId(input.itemId, getSession(options));
    return searchItemAttachments(itemId, input.pattern, input.useRegex ?? true, input.maxResults ?? 50, input.offset ?? 0, options.abortSignal);
  },
});

const readAttachmentChoices = new WeakMap<AbortSignal, Map<number, Promise<number | undefined>>>();
let attachmentDialogQueue = Promise.resolve();

function chooseReadAttachment(itemId: number, pdfs: Zotero.Item[], session?: Session, signal?: AbortSignal): Promise<number | undefined> {
  const turn = session?.pending?.abortController?.signal ?? signal;
  let choices = turn && readAttachmentChoices.get(turn);
  if (turn && !choices) {
    choices = new Map();
    readAttachmentChoices.set(turn, choices);
  }
  const previous = choices?.get(itemId);
  if (previous) return previous;

  // A tool loop can request multiple pages or papers at once. Share each
  // item's choice within the turn and never open nested native dialogs.
  const choice = attachmentDialogQueue.then(async () => {
    turn?.throwIfAborted();
    signal?.throwIfAborted();
    const win = session && sessionMessageContainer(session.id)?.ownerDocument.defaultView;
    const title = getItem(itemId)?.getField('title') || `#${itemId}`;
    const message = getString('attachment-select-read-message', { args: { title } });
    const selected = await promptForAttachment(pdfs, message, win ?? undefined, undefined, turn);
    turn?.throwIfAborted();
    return selected?.id;
  });
  attachmentDialogQueue = choice.then(
    () => undefined,
    () => undefined
  );
  choices?.set(itemId, choice);
  return choice;
}

const readTool = defineDocumentTool({
  description:
    'Read metadata and text from a Zotero item by itemId. Supports page-based reading (pageNumber) or line-based reading (startLine/endLine) with surrounding context. Use the parent item ID to apply the user’s attachment reading strategy. If multiple attachment candidates are returned, choose one of those attachment IDs. To read a particular version, pass its attachment ID directly.',
  inputSchema: readSchema,
  globalInputSchema: readSchema.extend({ itemId: explicitItemIdSchema }),
  execute: async (input: ReadPayload, options) => {
    const session = getSession(options);
    const itemId = documentToolItemId(input.itemId, session);
    const { pageNumber, startLine, endLine, contextLines } = input;
    const strategy = getPref('chat.attachmentReadStrategy');
    const result = await readItemText(
      itemId,
      pageNumber,
      startLine,
      endLine,
      contextLines,
      strategy !== 'model-choice' && strategy !== 'manual-choice'
    );
    if (strategy !== 'manual-choice' || !('error' in result)) return result;

    const pdfs = (result.candidates ?? [])
      .filter((entry) => entry.contentType === 'application/pdf')
      .map((entry) => getItem(entry.attachmentId))
      .filter((item): item is Zotero.Item => !!item && !item.deleted);
    if (pdfs.length < 2) return result;

    const signal: AbortSignal | undefined = options.abortSignal;
    const attachmentId = await chooseReadAttachment(itemId, pdfs, session, signal);
    signal?.throwIfAborted();
    if (!attachmentId) return { error: 'The user cancelled PDF selection. Do not retry or read another attachment for this item in this turn.' };
    if (!pdfs.some((pdf) => pdf.id === attachmentId && !pdf.deleted)) return { error: 'The selected PDF is no longer available.' };
    return readItemText(attachmentId, pageNumber, startLine, endLine, contextLines);
  },
});

export const globTool = defineSharedTool({
  description: 'Search the Zotero library for items matching the query. Returns itemId, key, title, and itemType.',
  inputSchema: globSchema,
  execute: async (input: GlobPayload) => {
    const result = await searchLibraryItems(input.query, {
      itemType: input.itemType,
      tag: input.tag,
      limit: input.limit,
    });
    if ('error' in result) {
      throw new Error(result.error);
    }
    return { items: result };
  },
});

export const getSelectedItemsTool = defineSharedTool({
  description:
    'Get the literature items currently selected in the Zotero library, including metadata and abstracts. Works from the global assistant without an open document. Child attachments resolve to their parent paper, duplicate papers are removed, and notes/annotations are skipped. An empty items array means no literature is selected. Use the returned itemId with read or grep for full text. Pass an attachment ID to read a specific version or when read returns candidates. For pagination, keep the library selection unchanged between calls.',
  inputSchema: getSelectedItemsSchema,
  execute: async (input: GetSelectedItemsPayload) => getSelectedLibraryItems(input),
});

export const treeTool = defineSharedTool({
  description:
    'List the hierarchical structure of the Zotero library like the Linux tree command. Returns names and item metadata without collection keys to save tokens. To start from a visible subcollection, pass rootCollectionPath as an exact name path such as ["Parent", "Child"].',
  inputSchema: treeSchema,
  execute: async (input: TreePayload) => {
    const result = await buildLibraryTree({
      rootCollectionPath: input.rootCollectionPath,
      rootCollectionKey: input.rootCollectionKey,
      depth: input.depth,
      includeItems: input.includeItems,
      itemLimit: input.itemLimit,
    });
    if (typeof result === 'object' && 'error' in result) {
      throw new Error(result.error);
    }
    return { tree: result };
  },
});

export const searchPapersTool = defineSharedTool({
  description:
    'Search Crossref for papers by title and return DOI candidates with local title-similarity scores. This tool does not change the Zotero library. If highConfidence is true, you may immediately pass the recommended DOI and its exact candidate title to add_paper. If requiresConfirmation is true, use ask_user to let the user choose a candidate before adding anything. Never guess a DOI when there are no candidates.',
  inputSchema: searchPapersSchema,
  execute: async (input: SearchPapersPayload, options) => searchCrossrefPapers(input, { signal: options.abortSignal }),
});

export const addPaperTool = defineSharedTool({
  description:
    'Add one paper to the Zotero user library from a DOI and the exact title returned by search_papers. The tool checks the whole library, including Trash, for a matching DOI or normalized title before making changes. A DUPLICATE_ITEM error is terminal: report the existing item and do not retry. Successful items are filed under the root collection “AI 下载文献”. Always report whether fullTextDownloaded is true; if warningCode is NO_FULL_TEXT_ATTACHMENT, explicitly tell the user that the item was added but no PDF/EPUB full-text attachment was downloaded.',
  inputSchema: addPaperSchema,
  execute: async (input: AddPaperPayload) => addPaperToZotero(input),
});

export const translateTool = defineSharedTool({
  description: [
    'Present a translation result to the user in a structured, visually formatted card. Use this tool ONLY for single words and abbreviations.',
    'For `word`: top-level `pos` (e.g. "adj.") and `explanation` (the translated meaning only, no POS prefix) are REQUIRED. `otherMeanings` is an array of {pos, translatedText} objects, where translatedText is an array of strings.',
    'For `abbreviation`: `fullForm` is REQUIRED.',
    'After calling this tool, continue your response with one concise sentence that places the translation back into the original context (e.g., how the word is used in this sentence).',
  ].join(' '),
  inputSchema: translateSchema,
  execute: async (input: TranslatePayload) => {
    if (input.textType === 'word') {
      if (!input.pos?.trim() || !input.explanation?.trim()) {
        throw new Error(
          'translate: for textType="word", top-level `pos` and `explanation` are required and must be non-empty. `pos` is the part of speech only (e.g. "adj."); `explanation` is the translated meaning only (no POS prefix). Re-call the tool with both fields.'
        );
      }
    } else if (input.textType === 'abbreviation') {
      if (!input.fullForm?.trim()) {
        throw new Error(
          'translate: for textType="abbreviation", `fullForm` is required and must be non-empty. Re-call the tool with the full English form of the abbreviation.'
        );
      }
    }
    if (!input.translatedText?.trim()) {
      throw new Error('translate: `translatedText` is required and must be non-empty. Re-call the tool with the translated text.');
    }
    return input;
  },
});

const capturePageTool = defineDocumentTool({
  description:
    'Capture a specific page of a PDF as an image and display it in the chat. Use this when the user wants to see or analyze a figure, table, diagram, or other visual content from a document. If the target PDF is not open in a reader, it is opened automatically in a background tab without switching away from the current tab. The returned pageNumber can be used with read(pageNumber) or grep/read searches to inspect the same page, nearby caption, and in-text references before explaining the image. Note: this tool produces an image output and requires a vision-capable model. If the current model does not support image input, you should inform the user and handle the request using text-only tools (grep, read) instead, or ask the user to switch to a vision model.',
  inputSchema: capturePageSchema,
  globalInputSchema: capturePageSchema.extend({ itemId: explicitItemIdSchema }),
  execute: async (input: CapturePagePayload, options) => {
    const session = getSession(options);
    const itemId = session?.kind === 'global-agent' ? documentToolItemId(input.itemId, session) : input.itemId;
    if (!(options.imageSupport ?? checkModelSupportsImage())) {
      throw new Error(
        'The current model does not support image input, so capture_page cannot be used. Please handle the user request using text-based tools (grep, read) instead, or ask the user to switch to a vision-capable model and try again.'
      );
    }
    let reader: _ZoteroTypes.ReaderInstance<'pdf'> | null = null;

    if (itemId !== undefined) {
      // Reuses an open reader when one exists; otherwise opens the PDF in a
      // background tab (current tab keeps focus) and captures from there.
      try {
        reader = await getOrOpenPDFReaderForItem(itemId);
      } catch (error) {
        if (error instanceof AttachmentSelectionError) return { error: error.message, candidates: error.candidates };
        throw error;
      }
      if (!reader) {
        throw new Error('Could not access a PDF for this item. The item may not have a PDF attachment, or the attachment file may be unavailable.');
      }
    } else if (session?.sourceTabId) {
      reader = getReaderByTabId(session.sourceTabId) as _ZoteroTypes.ReaderInstance<'pdf'> | null;
    }

    if (!reader) {
      throw new Error('No PDF reader available for the current document. Please open it in the PDF reader first.');
    }

    const result = await capturePageByNumber(reader, input.pageNumber);
    const attachment = reader.itemID ? getItem(reader.itemID) : undefined;
    return { ...result, ...(attachment ? attachmentSource(attachment) : {}), itemId: reader.itemID };
  },
});

// ───────────────────────────────────────────────────────────────────────────
// Tool registry
// ───────────────────────────────────────────────────────────────────────────

export function buildTools(kind?: ChatSessionKind) {
  const scope = kind === 'global-agent' ? 'global' : 'article';
  return {
    ask_user: askUserTool,
    grep: grepTool[scope],
    read: readTool[scope],
    get_selected_items: getSelectedItemsTool,
    glob: globTool,
    tree: treeTool,
    search_papers: searchPapersTool,
    add_paper: addPaperTool,
    translate: translateTool,
    capture_page: capturePageTool[scope],
  };
}
