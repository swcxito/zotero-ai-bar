/*
 * SPDX-License-Identifier: AGPL-3.0-only
 * agentTools.ts
 *
 * This file is part of Zotero AI Bar.
 */

import { tool, type ToolResultPart } from 'ai';
type ToolResultOutput = ToolResultPart['output'];
import { z } from 'zod';
import type { Session, AgentUserAnswer } from './chatManager';
import type { ChatSessionKind } from './chatWorkspace';
import { searchItemAttachments, getLibraryItems, readItemText, searchLibraryItems, buildLibraryTree } from '../utils/zoteroItemAccess';
import { requestAskUser } from '../ui/hosts/chat/chatUI';
import { getReaderByTabId } from './tabObserver';
import { capturePageByNumber, getOrOpenPDFReaderForItem } from './capture';
import { snapshotGlobalReaderContext } from '../utils/globalReaderContext';
import { getNumberedFigure, figureIndex, readPDFPages } from './pdfFigures';
import { calculateContextBudget, estimateTextTokens } from './contextCompaction';
import type { ReadProgress } from '../utils/pdfText';
import { splitToolPictures } from '../utils/toolPictures';
import { checkModelSupportsImage, getActiveModelContextLimit } from '../utils/providers';
import { addPaperToZotero, searchCrossrefPapers } from './literatureTools';
import { attachmentSource, getItem, resolveAttachment, AttachmentSelectionError } from '../utils/attachments';
import { getPref } from '../utils/prefs';
import { getString } from '../utils/locale';
import { sessionMessageContainer } from '../utils/chatSessionDOM';
import { promptForAttachment } from '../runtime/attachmentPicker';
import {
  askUserSchema,
  grepSchema,
  readSchema,
  explicitItemIdSchema,
  itemsSchema,
  globalReadSchema,
  getFigureSchema,
  globSchema,
  treeSchema,
  translateSchema,
  capturePageSchema,
  searchPapersSchema,
  addPaperSchema,
  type AskUserPayload,
  type GrepPayload,
  type ReadPayload,
  type GetItemsPayload,
  type GetFigurePayload,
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
  GetItemsPayload,
  GetFigurePayload,
  GlobPayload,
  TreePayload,
  TranslatePayload,
  CapturePagePayload,
  SearchPapersPayload,
  AddPaperPayload,
} from '../utils/agentSchemas';

// ───────────────────────────────────────────────────────────────────────────
// Minimal, schema-validated per-tool contexts (AI SDK 7 toolsContext)
// Never place Session, Zotero, Window, or DOM references into serializable state.
// ───────────────────────────────────────────────────────────────────────────

const sessionKindSchema = z.enum(['article', 'global-agent', 'translation']);

export const documentToolContextSchema = z.object({
  sessionKind: sessionKindSchema,
  contextLimit: z.number().positive().optional(),
  systemTokens: z.number().nonnegative().optional(),
  progress: z.custom<ReadProgress>((v) => typeof v === 'function').optional(),
  defaultItemId: z.number().int().positive().optional(),
});
export type DocumentToolContext = z.infer<typeof documentToolContextSchema>;

export const readToolContextSchema = documentToolContextSchema.extend({
  sessionId: z.string().min(1).optional(),
  chooseAttachment: z
    .custom<(itemId: number, pdfs: Zotero.Item[], signal?: AbortSignal) => Promise<number | undefined>>((v) => typeof v === 'function')
    .optional(),
});
export type ReadToolContext = z.infer<typeof readToolContextSchema>;

export const capturePageToolContextSchema = documentToolContextSchema.extend({
  sourceTabId: z.string().min(1).optional(),
  imageSupport: z.boolean(),
});
export type CapturePageToolContext = z.infer<typeof capturePageToolContextSchema>;

export const askUserToolContextSchema = z.object({
  askUser: z.custom<(payload: AskUserPayload, signal?: AbortSignal) => Promise<AgentUserAnswer[]>>((v) => typeof v === 'function'),
});
export type AskUserToolContext = z.infer<typeof askUserToolContextSchema>;

export const addPaperToolContextSchema = z
  .object({
    deduplicateWrite: z.custom<(key: string, run: () => Promise<any>) => Promise<any>>((v) => typeof v === 'function').optional(),
  })
  .optional();
export type AddPaperToolContext = z.infer<typeof addPaperToolContextSchema>;

export interface AgentToolsContext extends Record<string, unknown> {
  ask_user: AskUserToolContext;
  grep: DocumentToolContext;
  read: ReadToolContext;
  get_figure: ReadToolContext & { imageSupport: boolean };
  get_items: DocumentToolContext;
  capture_page: CapturePageToolContext;
  add_paper: NonNullable<AddPaperToolContext>;
}

/**
 * Runtime context for ToolLoopAgent / prepareStep: small serializable metadata
 * only, never the Session instance, Zotero handles, or DOM nodes.
 */
export interface AgentRuntimeContext extends Record<string, unknown> {
  sessionId: string;
  requestId: number;
  sessionKind: ChatSessionKind;
  chatMode: 'normal' | 'full-text' | 'agent';
  compactionCount: number;
}

export interface SharedToolDefinition {
  description: string;
  inputSchema: z.ZodTypeAny;
  contextSchema?: z.ZodTypeAny;
  execute: (input: any, options: any) => Promise<any>;
  toModelOutput?: (options: { toolCallId: string; input: any; output: any }) => ToolResultOutput;
}

function defineSharedTool(definition: SharedToolDefinition): SharedToolDefinition {
  return tool(definition) as SharedToolDefinition;
}

export const getSharedToolDefinitions: (kind?: ChatSessionKind) => Record<string, SharedToolDefinition> = buildTools;

/**
 * Validate tool arguments and per-tool context with the same schemas used by
 * AI SDK 7, then invoke the shared handler. Used by subscription backends and tests.
 */
export async function executeSharedTool(
  definition: SharedToolDefinition,
  rawInput: unknown,
  options: {
    context?: unknown;
    abortSignal?: AbortSignal;
    toolCallId?: string;
    messages?: any[];
  }
): Promise<any> {
  const input = definition.inputSchema.parse(rawInput);
  const context = definition.contextSchema ? definition.contextSchema.parse(options.context) : options.context;
  return definition.execute(input, {
    context,
    abortSignal: options.abortSignal,
    toolCallId: options.toolCallId ?? '',
    messages: options.messages ?? [],
  });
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

function documentToolItemId(itemId: number | undefined, context: DocumentToolContext | undefined): number {
  if (itemId !== undefined) return itemId;
  if (context?.sessionKind === 'global-agent') {
    throw new Error(
      'The global assistant requires an explicit itemId. Use the current PDF attachment ID from the conversation or find an item with glob or get_items.'
    );
  }
  if (!context?.defaultItemId) throw new Error('No item specified and no current document is open.');
  return context.defaultItemId;
}

const readAttachmentChoices = new WeakMap<AbortSignal, Map<number, Promise<number | undefined>>>();
let attachmentDialogQueue = Promise.resolve();

function chooseReadAttachment(
  itemId: number,
  pdfs: Zotero.Item[],
  sessionId?: string,
  turnSignal?: AbortSignal,
  signal?: AbortSignal
): Promise<number | undefined> {
  const turn = turnSignal ?? signal;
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
    const win = sessionId ? sessionMessageContainer(sessionId)?.ownerDocument.defaultView : undefined;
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

/**
 * Create minimal per-turn tool contexts bound to the current request without
 * leaking Session, Zotero, or DOM instances into tool context payloads.
 */
export function createAgentToolsContext(
  session: Session,
  options?: {
    imageSupport?: boolean;
    turnSignal?: AbortSignal;
    askUser?: (payload: AskUserPayload, signal?: AbortSignal) => Promise<AgentUserAnswer[]>;
  }
): AgentToolsContext {
  const sessionId = session.id;
  const sessionKind = session.kind;
  const defaultItemId = session.kind === 'global-agent' ? undefined : session.itemId;
  const sourceTabId = session.sourceTabId;
  const requestPending = session.pending;
  const turnSignal = options?.turnSignal ?? requestPending?.abortController?.signal;
  const imageSupport = options?.imageSupport ?? checkModelSupportsImage();

  // Serialize concurrent ask_user calls within a turn and publish serializable
  // data-ask-user parts through the unified host stream (cross-window recoverable).
  let questionQueue = Promise.resolve();
  const askUser =
    options?.askUser ??
    ((payload: AskUserPayload, signal?: AbortSignal): Promise<AgentUserAnswer[]> => {
      const work = questionQueue.then(async () => {
        if (signal?.aborted || turnSignal?.aborted || session.pending !== requestPending) {
          throw new DOMException('Cancelled', 'AbortError');
        }
        const effectiveSignal =
          signal && turnSignal && signal !== turnSignal && typeof (AbortSignal as any).any === 'function'
            ? (AbortSignal as any).any([signal, turnSignal])
            : (signal ?? turnSignal);
        return requestAskUser(session, payload, effectiveSignal);
      });
      questionQueue = work.then(
        () => undefined,
        () => undefined
      );
      return work;
    });

  // Deduplicate identical add_paper writes within a turn so parallel or repeated
  // tool calls never add the same literature item twice.
  const writePromises = new Map<string, Promise<any>>();
  const deduplicateWrite = (key: string, run: () => Promise<any>) => {
    const existing = writePromises.get(key);
    if (existing) return existing;
    const promise = run();
    writePromises.set(key, promise);
    return promise;
  };

  const system = requestPending?.systemMessage?.content;
  const docBase: DocumentToolContext = {
    contextLimit: session.codexContextWindow || getActiveModelContextLimit(),
    systemTokens: typeof system === 'string' ? estimateTextTokens(system) : 0,
    progress: (phase, done, total, toolCallId) => {
      if (!requestPending || session.pending !== requestPending || turnSignal?.aborted) return;
      const label = phase === 'index' ? 'tool-call-index' : phase === 'figures' ? 'tool-call-scan' : 'tool-call-read';
      const status = done < 0 ? '' : getString(label) + (total ? ' · ' + done + ' / ' + total : '');
      requestPending.streamRunner?.chunks.pushTransientProgress({ status, toolCallId, phase: done < 0 ? undefined : phase });
    },
    sessionKind,
    ...(defaultItemId !== undefined ? { defaultItemId } : {}),
  };

  const read: ReadToolContext = {
    ...docBase,
    sessionId,
    chooseAttachment: (itemId, pdfs, signal) => chooseReadAttachment(itemId, pdfs, sessionId, turnSignal, signal),
  };
  return {
    ask_user: { askUser },
    grep: { ...docBase },
    read,
    get_items: { ...docBase },
    get_figure: { ...read, imageSupport },
    capture_page: {
      ...docBase,
      ...(sourceTabId ? { sourceTabId } : {}),
      imageSupport,
    },
    add_paper: { deduplicateWrite },
  };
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
  contextSchema: askUserToolContextSchema,
  execute: async (input: AskUserPayload, options: { context?: AskUserToolContext; abortSignal?: AbortSignal }): Promise<AgentUserAnswer[]> => {
    if (!options.context?.askUser) {
      throw new Error('No ask_user context provided');
    }
    return options.context.askUser(input, options.abortSignal);
  },
});

const grepTool = defineDocumentTool({
  description:
    'Search the full text of an article using a case-insensitive literal or regex pattern. Returns line numbers and PDF page numbers for each match. A parent item ID searches all its attachments; each match includes its attachment ID and title. An attachment ID searches that file only.',
  inputSchema: grepSchema,
  globalInputSchema: grepSchema.extend({ itemId: explicitItemIdSchema }),
  contextSchema: documentToolContextSchema,
  execute: async (input: GrepPayload, options: ToolOptions<DocumentToolContext>) => {
    const itemId = documentToolItemId(input.itemId, options.context);
    try {
      return await searchItemAttachments(
        itemId,
        input.pattern,
        input.useRegex ?? true,
        input.maxResults ?? 50,
        input.offset ?? 0,
        options.abortSignal,
        readPDFPages,
        toolProgress(options)
      );
    } finally {
      options.context?.progress?.('read', -1, 0, options.toolCallId);
    }
  },
});

type ToolOptions<C = ReadToolContext> = { context?: C; abortSignal?: AbortSignal; messages?: any[]; toolCallId?: string };
function toolProgress(options: ToolOptions<DocumentToolContext>): ReadProgress {
  return (phase, done, total) => options.context?.progress?.(phase, done, total, options.toolCallId);
}
function readBudget(options: ToolOptions<DocumentToolContext>) {
  const { thresholdTokens, estimatedInputTokens } = calculateContextBudget({
    messages: options.messages ?? [],
    contextLimit: options.context?.contextLimit ?? getActiveModelContextLimit() ?? 64000,
    outputAllowance: 4096,
  });
  const system = options.messages?.some((x) => x.role === 'system') ? 0 : (options.context?.systemTokens ?? 0);
  return Math.max(0, thresholdTokens - estimatedInputTokens - system - 1024);
}

async function withAttachment(
  input: { itemId?: number },
  options: ToolOptions,
  kind: 'pdf' | 'text',
  run: (attachment: Zotero.Item) => Promise<object | undefined>
) {
  const ctx = options.context,
    signal = options.abortSignal;
  const id = documentToolItemId(input.itemId, ctx);
  const strategy = getPref('chat.attachmentReadStrategy');
  let attachment: Zotero.Item | undefined;
  signal?.throwIfAborted();
  try {
    attachment = resolveAttachment(id, kind, strategy !== 'manual-choice' && strategy !== 'model-choice');
  } catch (error) {
    if (!(error instanceof AttachmentSelectionError)) throw error;
    const candidates = error.candidates;
    const pdfs = candidates
      .filter((x) => x.contentType === 'application/pdf')
      .map((x) => getItem(x.attachmentId))
      .filter((x): x is Zotero.Item => !!x && !x.deleted);
    if (strategy !== 'manual-choice' || pdfs.length < 2) return { error: error.message, candidates };
    const chosen = ctx?.chooseAttachment
      ? await ctx.chooseAttachment(id, pdfs, signal)
      : await chooseReadAttachment(id, pdfs, ctx?.sessionId, undefined, signal);
    if (!chosen) return { error: 'The user cancelled PDF selection. Do not retry or read another attachment for this item in this turn.' };
    attachment = pdfs.find((x) => x.id === chosen && !x.deleted);
  }
  signal?.throwIfAborted();
  if (!attachment) return { error: 'No readable attachment for item ' + id };
  try {
    const result = await run(attachment);
    signal?.throwIfAborted();
    return { itemId: id, ...attachmentSource(attachment), title: getItem(attachment.parentID || id)?.getField('title'), ...result };
  } finally {
    ctx?.progress?.('read', -1, 0, options.toolCallId);
  }
}

const readTool = defineDocumentTool({
  description:
    'Read text and/or a numbered figure index. Explicitly request fullText:true, figures:true, pageRange or lineRange. Ranges support disjoint positions like 5-10,15,20-25. Pass remainingPageRange or remainingLineRange back as the corresponding range when truncated. Use get_items for metadata.',
  inputSchema: readSchema,
  globalInputSchema: globalReadSchema,
  contextSchema: readToolContextSchema,
  execute: async (input: ReadPayload, options: ToolOptions) =>
    withAttachment(input, options, input.pageRange || input.figures ? 'pdf' : 'text', async (item) => {
      const signal = options.abortSignal,
        progress = toolProgress(options);
      let budget = readBudget(options);
      let index;
      if (input.figures) {
        try {
          index = await figureIndex(item.id, input.pageRange, signal, progress);
          budget -= estimateTextTokens(JSON.stringify(index));
          if (budget < 0) return { error: 'Figure index exceeds budget. Request fewer pages with pageRange.', totalPages: index.totalPages };
        } catch (error) {
          signal?.throwIfAborted();
          index = { figureIndexComplete: false, figureError: String(error) };
        }
      }
      if (!input.fullText && !input.pageRange && !input.lineRange) return index;
      return { ...index, ...(await readItemText(item, input, budget, readPDFPages, signal, progress)) };
    }),
});

const figureTool = defineDocumentTool({
  description:
    'Get a numbered figure image by printed label. For panels, inspect the returned full figure. Cross-page figures can return multiple images. Requires vision. For unnumbered or ambiguous images use capture_page.',
  inputSchema: getFigureSchema,
  globalInputSchema: getFigureSchema.extend({ itemId: explicitItemIdSchema }),
  contextSchema: readToolContextSchema.extend({ imageSupport: z.boolean() }),
  toModelOutput: ({ output }) => capturePageOutputToModelOutput(output),
  execute: async (input: GetFigurePayload, options: ToolOptions<ReadToolContext & { imageSupport: boolean }>) => {
    if (!options.context?.imageSupport) return { error: 'Vision is required. Use read with figures:true for captions.' };
    return withAttachment(input, options, 'pdf', (item) =>
      getNumberedFigure(item.id, input.figureNumber, options.abortSignal, toolProgress(options))
    );
  },
});

export const globTool = defineSharedTool({
  description: 'Search Zotero by keyword or RE2 pattern. Returns lightweight matches and nextOffset. Use get_items for abstracts and attachment IDs.',
  inputSchema: globSchema,
  execute: (input: GlobPayload, options: ToolOptions) => searchLibraryItems(input, options.abortSignal),
});

function itemsTool(globalAssistant: boolean) {
  return defineSharedTool({
    description:
      'Get metadata, abstracts and attachment status. Use source selected for library selection, current for the reader, or itemIds for known IDs. Paginate via nextOffset keeping the selection unchanged.' +
      (globalAssistant ? ' Explicit source or itemIds required.' : ' Defaults to current article.'),
    inputSchema: itemsSchema(globalAssistant),
    contextSchema: documentToolContextSchema,
    execute: (input: GetItemsPayload, options: ToolOptions<DocumentToolContext>) => {
      const current = globalAssistant && input.source === 'current' ? snapshotGlobalReaderContext()?.attachmentId : options.context?.defaultItemId;
      return getLibraryItems(input, current, readBudget(options), options.abortSignal);
    },
  });
}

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
  execute: async (input: SearchPapersPayload, options: { abortSignal?: AbortSignal }) => searchCrossrefPapers(input, { signal: options.abortSignal }),
});

export const addPaperTool = defineSharedTool({
  description:
    'Add one paper to the Zotero user library from a DOI and the exact title returned by search_papers. The tool checks the whole library, including Trash, for a matching DOI or normalized title before making changes. A DUPLICATE_ITEM error is terminal: report the existing item and do not retry. Successful items are filed under the root collection “AI 下载文献”. Always report whether fullTextDownloaded is true; if warningCode is NO_FULL_TEXT_ATTACHMENT, explicitly tell the user that the item was added but no PDF/EPUB full-text attachment was downloaded.',
  inputSchema: addPaperSchema,
  contextSchema: addPaperToolContextSchema,
  execute: async (input: AddPaperPayload, options: { context?: AddPaperToolContext }) => {
    const key = JSON.stringify({ doi: input.doi.trim().toLowerCase(), title: input.title.trim() });
    if (options.context?.deduplicateWrite) {
      return options.context.deduplicateWrite(key, () => addPaperToZotero(input));
    }
    return addPaperToZotero(input);
  },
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

/**
 * Convert capture_page tool output into AI SDK 7's tagged `file` content output
 * so models receive an actual image without duplicating raw base64 in JSON text.
 */
export function capturePageOutputToModelOutput(output: any): ToolResultOutput {
  if (!output || typeof output !== 'object' || Array.isArray(output)) {
    return { type: 'json', value: output ?? null };
  }
  const { rest, pictures } = splitToolPictures(output);
  if (!pictures.length) return { type: 'json', value: rest };
  return {
    type: 'content',
    value: [
      { type: 'text', text: JSON.stringify(rest) },
      ...pictures.map(({ mimeType, data }) => ({ type: 'file' as const, mediaType: mimeType, data: { type: 'data' as const, data } })),
    ],
  };
}

const capturePageTool = defineDocumentTool({
  description:
    'Capture a specific page of a PDF as an image and display it in the chat. Use this when the user wants to see or analyze a figure, table, diagram, or other visual content from a document. If the target PDF is not open in a reader, it is opened automatically in a background tab without switching away from the current tab. The returned pageNumber can be used with read with pageRange or grep/read searches to inspect the same page, nearby caption, and in-text references before explaining the image. Note: this tool produces an image output and requires a vision-capable model. If the current model does not support image input, you should inform the user and handle the request using text-only tools (grep, read) instead, or ask the user to switch to a vision model.',
  inputSchema: capturePageSchema,
  globalInputSchema: capturePageSchema.extend({ itemId: explicitItemIdSchema }),
  contextSchema: capturePageToolContextSchema,
  toModelOutput: ({ output }) => capturePageOutputToModelOutput(output),
  execute: async (input: CapturePagePayload, options: { context?: CapturePageToolContext }) => {
    const ctx = options.context;
    const itemId = ctx?.sessionKind === 'global-agent' ? documentToolItemId(input.itemId, ctx) : input.itemId;
    if (!(ctx?.imageSupport ?? false)) {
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
    } else if (ctx?.sourceTabId) {
      reader = getReaderByTabId(ctx.sourceTabId) as _ZoteroTypes.ReaderInstance<'pdf'> | null;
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
    get_items: itemsTool(scope === 'global'),
    get_figure: figureTool[scope],
    glob: globTool,
    tree: treeTool,
    search_papers: searchPapersTool,
    add_paper: addPaperTool,
    translate: translateTool,
    capture_page: capturePageTool[scope],
  };
}
