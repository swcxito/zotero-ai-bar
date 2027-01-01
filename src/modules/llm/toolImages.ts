// SPDX-License-Identifier: AGPL-3.0-only
import type { LanguageModelMiddleware } from 'ai';

/**
 * Standard Chat Completions only supports text in a tool reply. Move captured
 * images to a transport-only user message after the whole parallel tool group.
 * SDK step history, retry boundaries and the UI keep the original tool parts.
 */
export const compatibleToolImages: LanguageModelMiddleware = {
  transformParams: async ({ params }) => {
    const prompt: typeof params.prompt = [];
    type UserMessage = Extract<(typeof prompt)[number], { role: 'user' }>;
    let images: UserMessage['content'] = [];
    for (const [index, message] of params.prompt.entries()) {
      if (message.role !== 'tool') {
        prompt.push(message);
        continue;
      }
      const content = message.content.map((part) => {
        if (part.type !== 'tool-result' || !['capture_page', 'get_figure'].includes(part.toolName) || part.output.type !== 'content') return part;
        const text: string[] = [];
        const start = images.length;
        for (const item of part.output.value) {
          if (item.type === 'text') text.push(item.text);
          if (item.type === 'file' && item.mediaType.startsWith('image/') && item.data.type === 'data') {
            images.push({ type: 'text', text: `PDF capture from tool call ${part.toolCallId}:` }, item);
          }
        }
        if (images.length === start) return part;
        return { ...part, output: { type: 'text' as const, value: text.join('\n') || 'PDF capture attached.' } };
      });
      prompt.push({ ...message, content });
      if (images.length && params.prompt[index + 1]?.role !== 'tool') {
        prompt.push({ role: 'user', content: images });
        images = [];
      }
    }
    return { ...params, prompt };
  },
};
