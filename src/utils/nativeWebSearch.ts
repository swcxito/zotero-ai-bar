export type NativeWebSearchKind = 'google' | 'openai' | 'anthropic';

export interface NativeWebSearchQuery {
  providerId: string;
  npm?: string;
  modelId: string;
  hasFunctionTools: boolean;
}

const GOOGLE_LATEST_ALIASES = new Set(['gemini-flash-latest', 'gemini-flash-lite-latest', 'gemini-pro-latest']);

/**
 * Resolves whether the selected official API model should attach a provider-native
 * web search tool. Only official Google, OpenAI, and Anthropic providers are matched
 * so third-party Anthropic/OpenAI-compatible endpoints (e.g. MiniMax) never receive
 * unsupported server tool schemas.
 *
 * For Google, `@ai-sdk/google` only supports combining `googleSearch` with custom
 * function declarations on Gemini 3+; on Gemini 2.x it drops function declarations
 * when a provider tool is present, so Agent mode skips `googleSearch` on Gemini 2.x
 * to keep Zotero tools working.
 */
export function resolveNativeWebSearchKind(params: NativeWebSearchQuery): NativeWebSearchKind | undefined {
  const lower = params.modelId.trim().toLowerCase();
  if (!lower) return undefined;

  if (params.providerId === 'google' && params.npm === '@ai-sdk/google') {
    if (/embedding|tts|native-audio|image|gemma/.test(lower)) return undefined;
    const isGemini3orNewer = /gemini-(?:3|4)/.test(lower);
    const isGemini2orNewer = isGemini3orNewer || lower.includes('gemini-2') || GOOGLE_LATEST_ALIASES.has(lower);
    if (params.hasFunctionTools) return isGemini3orNewer ? 'google' : undefined;
    return isGemini2orNewer ? 'google' : undefined;
  }

  if (params.providerId === 'openai' && params.npm === '@ai-sdk/openai') {
    if (/^(?:o1(?:$|-)|o3-mini(?:$|-)|gpt-3\.5|gpt-4(?:$|-turbo)|gpt-4\.1-nano(?:$|-))|embedding|image/.test(lower)) {
      return undefined;
    }
    return 'openai';
  }

  if (params.providerId === 'anthropic' && params.npm === '@ai-sdk/anthropic') {
    if (/^claude-3-(?:opus|sonnet|haiku)-|^claude-3-5-sonnet-20240620$/.test(lower)) {
      return undefined;
    }
    return 'anthropic';
  }

  return undefined;
}
