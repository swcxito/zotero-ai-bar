import { asSchema, type ModelMessage } from 'ai';
import type { Session } from './chatManager';
import type { ChatUIMessageChunk } from '../types/chatUIMessage';
import { createAgentToolsContext, executeSharedTool, getSharedToolDefinitions } from './agentTools';

export interface SubscriptionToolResult {
  content: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>;
  isError?: boolean;
}

export interface SubscriptionToolServer {
  tools: Array<{ name: string; description: string; inputSchema: unknown }>;
  call(name: string, args: unknown, toolUseId: string | undefined): Promise<SubscriptionToolResult>;
}

const MAX_TOOL_CALLS = 30;

function toolError(text: string): SubscriptionToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

/** JSON text for the model; a captured page (dataUrl) is also sent as an image. */
function toolOutput(output: unknown): SubscriptionToolResult {
  const { dataUrl, ...rest } =
    output && typeof output === 'object' && !Array.isArray(output) ? (output as Record<string, unknown>) : { value: output };
  const content: SubscriptionToolResult['content'] = [{ type: 'text', text: JSON.stringify(rest) }];
  const image = typeof dataUrl === 'string' && /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (image) content.push({ type: 'image', mimeType: image[1], data: image[2] });
  return { content };
}

/** One tool budget, question queue and set of idempotent writes per local CLI turn. */
function createSubscriptionToolServer(
  backend: 'claude' | 'agy',
  session: Session,
  signal: AbortSignal | undefined,
  messages: ModelMessage[],
  beforeTool: () => Promise<void> = async () => {},
  emitChunk?: (chunk: ChatUIMessageChunk) => void
): SubscriptionToolServer {
  const definitions = getSharedToolDefinitions(session.kind);
  const toolsContext = createAgentToolsContext(session, { imageSupport: true, turnSignal: signal });
  const writes = new Map<string, Promise<SubscriptionToolResult>>();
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
      const execute = async (): Promise<SubscriptionToolResult> => {
        if (signal?.aborted) return toolError('操作已取消。');
        await beforeTool();
        if (signal?.aborted) return toolError('操作已取消。');
        const toolCallId = toolUseId ?? `${backend}-tool-${callNumber}`;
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
          return toolOutput(output);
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

export const zoteroToolServer = createSubscriptionToolServer.bind(null, 'claude');
export const zoteroAgyToolServer = createSubscriptionToolServer.bind(null, 'agy');
