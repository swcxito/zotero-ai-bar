import { asSchema, type ModelMessage } from 'ai';
import type { Session } from '../chatManager';
import type { ChatUIMessageChunk } from '../../types/chatUIMessage';
import { createAgentToolsContext, executeSharedTool, getSharedToolDefinitions } from '../agentTools';
import type { AgyToolResult, AgyToolServer } from './protocol';

const MAX_TOOL_CALLS = 30;

function toolError(text: string): AgyToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** JSON text for the model; a captured page (dataUrl) is also sent as an image. */
export function agyToolOutput(output: unknown): AgyToolResult {
  const { dataUrl, ...rest } =
    output && typeof output === 'object' && !Array.isArray(output) ? (output as Record<string, unknown>) : { value: output };
  const content: AgyToolResult['content'] = [{ type: 'text', text: JSON.stringify(rest) }];
  const image = typeof dataUrl === 'string' && /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (image) content.push({ type: 'image', mimeType: image[1], data: image[2] });
  return { content };
}

/**
 * AI Bar's Agent tools for one Antigravity turn: the same handlers, validation
 * and limits as the API, Codex, and Claude Code paths. Emits standard
 * `UIMessageChunk` tool events into the unified host stream runner.
 */
export function zoteroAgyToolServer(
  session: Session,
  signal: AbortSignal | undefined,
  messages: ModelMessage[],
  beforeTool: () => Promise<void> = async () => {},
  emitChunk?: (chunk: ChatUIMessageChunk) => void
): AgyToolServer {
  const definitions = getSharedToolDefinitions(session.kind);
  const toolsContext = createAgentToolsContext(session, { imageSupport: true, turnSignal: signal });
  const writes = new Map<string, Promise<AgyToolResult>>();
  let count = 0;
  let questionQueue = Promise.resolve();
  const pushChunk = (chunk: ChatUIMessageChunk) => {
    if (emitChunk) emitChunk(chunk);
    else session.pending?.streamRunner?.chunks.push(chunk);
  };

  return {
    tools: Object.entries(definitions).map(([name, definition]) => ({
      name,
      description: definition.description,
      inputSchema: asSchema(definition.inputSchema).jsonSchema,
    })),
    call(name, args, toolUseId) {
      const writeKey = name === 'add_paper' ? JSON.stringify(args) : undefined;
      if (writeKey && writes.has(writeKey)) return writes.get(writeKey)!;
      const definition = Object.hasOwn(definitions, name) ? definitions[name] : undefined;
      if (!definition) return Promise.resolve(toolError(`Unknown tool: ${name}`));
      const callNumber = ++count;
      if (callNumber > MAX_TOOL_CALLS)
        return Promise.resolve(toolError('Tool call limit reached for this turn. Answer with the information already gathered.'));
      const execute = async (): Promise<AgyToolResult> => {
        if (signal?.aborted) return toolError('操作已取消。');
        await beforeTool();
        if (signal?.aborted) return toolError('操作已取消。');
        const toolCallId = toolUseId ?? `agy-tool-${callNumber}`;
        if (name !== 'ask_user') {
          pushChunk({ type: 'tool-input-available', toolCallId, toolName: name, input: args ?? {}, dynamic: true } as ChatUIMessageChunk);
        }
        try {
          const output = await executeSharedTool(definition, args, {
            context: (toolsContext as Record<string, unknown>)[name],
            abortSignal: signal,
            toolCallId,
            messages,
          });
          if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
          if (name !== 'ask_user') {
            pushChunk({ type: 'tool-output-available', toolCallId, toolName: name, output: output ?? {}, dynamic: true } as ChatUIMessageChunk);
          }
          return agyToolOutput(output);
        } catch (error) {
          const message = signal?.aborted ? '操作已取消。' : (error as Error).message || 'Tool failed.';
          if (!signal?.aborted && name !== 'ask_user') {
            pushChunk({ type: 'tool-output-available', toolCallId, toolName: name, output: { error: message }, dynamic: true } as ChatUIMessageChunk);
          }
          return toolError(message);
        }
      };
      const work = name === 'ask_user' ? questionQueue.then(execute) : execute();
      if (name === 'ask_user')
        questionQueue = work.then(
          () => undefined,
          () => undefined
        );
      if (writeKey) writes.set(writeKey, work);
      return work;
    },
  };
}
