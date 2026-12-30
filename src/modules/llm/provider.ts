// SPDX-License-Identifier: AGPL-3.0-only
import { wrapLanguageModel, type LanguageModel, type ModelMessage, type TimeoutConfiguration } from 'ai';
import { compatibleToolImages } from './toolImages';
import {
  getModelStructuredOutputSupport,
  getModelMetadata,
  PROVIDER_ENV_KEY_MAP,
  resolveApiUrl,
  type ModelSelect,
  type ProviderId,
} from '../../utils/providers';
import { getPref } from '../../utils/prefs';
import { codexString } from '../codex/i18n';
import type { Session } from '../chatManager';
import { resolveNativeWebSearchKind } from '../../utils/nativeWebSearch';
import { debugLog, preloadLLMRuntime } from './runtime';

const SDK_CACHE: Record<string, any> = {};
export type ReasoningEffort = Session['thinkingEffort'];
export type SdkReasoningOption = 'provider-default' | 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export function mergePromptCacheProviderOptions(providerOptions: Record<string, any>, providerId: string, cacheKey: string): Record<string, any> {
  const result = { ...providerOptions };
  if (providerId === 'openai') {
    result.openai = { ...result.openai, promptCacheKey: cacheKey };
  } else if (providerId === 'anthropic') {
    result.anthropic = { ...result.anthropic, cacheControl: { type: 'ephemeral' } };
  }
  return result;
}

/**
 * Resolve the SDK package identifier (`npm`) for a provider/model selection.
 * Falls back to `@ai-sdk/openai-compatible` for custom providers.
 */
export function resolveProviderNpm(selection: Pick<ModelSelect, 'providerId'>): string | undefined {
  const commonProvider = typeof addon !== 'undefined' ? addon.data?.commonProviders?.[selection.providerId] : undefined;
  if (commonProvider?.npm) return commonProvider.npm;
  switch (selection.providerId) {
    case 'openai':
      return '@ai-sdk/openai';
    case 'anthropic':
    case 'minimax':
    case 'minimax-cn':
    case 'minimax-coding-plan':
    case 'minimax-cn-coding-plan':
      return '@ai-sdk/anthropic';
    case 'google':
      return '@ai-sdk/google';
    case 'google-vertex':
      return '@ai-sdk/google-vertex';
    case 'google-vertex-anthropic':
      return '@ai-sdk/google-vertex/anthropic';
    case 'azure':
    case 'azure-cognitive-services':
      return '@ai-sdk/azure';
    case 'amazon-bedrock':
      return '@ai-sdk/amazon-bedrock';
    case 'xai':
      return '@ai-sdk/xai';
    case 'openrouter':
      return '@openrouter/ai-sdk-provider';
    default:
      return '@ai-sdk/openai-compatible';
  }
}

/**
 * OpenAI-compatible and custom gateway endpoints occasionally mishandle the
 * separated `instructions` / `system` option when system content is empty or
 * re-ordered. Keep our trusted system message inside `messages` with
 * `allowSystemInMessages: true` for those endpoints, and use AI SDK 7's
 * top-level `instructions` option for native providers.
 */
export function usesTrustedSystemInMessages(npm: string | undefined): boolean {
  return !npm || npm === '@ai-sdk/openai-compatible' || npm === 'ai-gateway-provider';
}

export function splitSystemAndConversationMessages(messages: readonly ModelMessage[]): {
  instructions?: string;
  messages: ModelMessage[];
} {
  const systemParts: string[] = [];
  const rest: ModelMessage[] = [];
  for (const message of messages) {
    if (message.role === 'system') {
      if (typeof message.content === 'string' && message.content.length > 0) systemParts.push(message.content);
    } else {
      rest.push(message);
    }
  }
  return {
    instructions: systemParts.length ? systemParts.join('\n\n') : undefined,
    messages: rest,
  };
}

/**
 * Build prompt options without duplicating or dropping system instructions.
 */
export function buildPromptTransportOptions(
  messages: readonly ModelMessage[],
  npm: string | undefined
): { instructions?: string; messages: ModelMessage[]; allowSystemInMessages?: true } {
  const { instructions, messages: conversationMessages } = splitSystemAndConversationMessages(messages);
  if (usesTrustedSystemInMessages(npm) && instructions) {
    return {
      messages: [{ role: 'system', content: instructions }, ...conversationMessages],
      allowSystemInMessages: true,
    };
  }
  return {
    ...(instructions ? { instructions } : {}),
    messages: conversationMessages,
  };
}

/**
 * Separate stream-level timeouts from user cancellation, active reasoning,
 * user-facing prompts (`ask_user`), manual PDF selection (`read`), and long
 * downloads (`add_paper`). Never apply a uniform short total/step timeout.
 */
export function buildTimeoutConfig(params: {
  kind: 'chat' | 'agent' | 'translation' | 'compaction';
  effort?: ReasoningEffort;
}): TimeoutConfiguration<any> {
  const reasoningActive = params.effort !== undefined && params.effort !== 'none';
  if (params.kind === 'compaction') {
    return {
      firstChunkMs: 60_000,
      chunkMs: 45_000,
    };
  }
  if (params.kind === 'translation') {
    return {
      firstChunkMs: reasoningActive ? 120_000 : 60_000,
      chunkMs: 60_000,
    };
  }
  const base: TimeoutConfiguration<any> = {
    firstChunkMs: reasoningActive ? 180_000 : 90_000,
    chunkMs: reasoningActive ? 90_000 : 60_000,
  };
  if (params.kind === 'agent') {
    // Only bound non-interactive local/search tools; ask_user, read (manual PDF
    // picker), capture_page, and add_paper intentionally have no forced timeout.
    base.tools = {
      grepMs: 60_000,
      globMs: 30_000,
      treeMs: 30_000,
      get_selected_itemsMs: 15_000,
      search_papersMs: 45_000,
    };
  }
  return base;
}

export function resolveModelSelection(modelKey?: string): ModelSelect {
  const active = addon.data.userProviderConfigV2?.active;
  if (modelKey) {
    const separator = modelKey.indexOf('::');
    if (separator > 0 && separator < modelKey.length - 2) {
      const candidate = {
        providerId: modelKey.slice(0, separator) as ProviderId,
        modelId: modelKey.slice(separator + 2),
      };
      const exists = addon.data.userProviderConfigV2?.addedModels.some(
        (model) => model.providerId === candidate.providerId && model.id === candidate.modelId && model.enabled !== false
      );
      if (exists) return candidate;
      debugLog('[zaibar-llm] configured translation model is unavailable: ' + modelKey);
    }
  }
  if (!active) throw new Error('No active model selected.');
  return active;
}

export function isQwenMtModel(selection: Pick<ModelSelect, 'modelId'>): boolean {
  const modelId = selection.modelId.trim().toLowerCase();
  return /^qwen-mt(?:$|[-_.])/.test(modelId);
}

const ALIBABA_THINKING_PROVIDERS = new Set(['alibaba', 'alibaba-cn', 'alibaba-coding-plan', 'alibaba-coding-plan-cn']);
const ZHIPU_THINKING_PROVIDERS = new Set(['zhipuai', 'zhipuai-coding-plan', 'zai', 'zai-coding-plan']);

/**
 * Map Zotero AI Bar's reasoning effort levels (`none | low | medium | high | xhigh`)
 * onto AI SDK 7's top-level `reasoning` option wherever supported natively,
 * preserving only necessary provider-specific parameters (Google `includeThoughts`,
 * OpenRouter `reasoning`, and Alibaba/Zhipu domestic options) without emitting
 * mutually conflicting fields.
 */
export function resolveReasoningConfig(
  selection: ModelSelect,
  effort: ReasoningEffort
): { reasoning?: SdkReasoningOption; providerOptions: Record<string, any> } {
  if (isQwenMtModel(selection)) return { providerOptions: {} };

  const { providerId } = selection;
  const npm = resolveProviderNpm(selection);
  const metadata = typeof addon !== 'undefined' ? getModelMetadata(selection) : undefined;
  const shouldEmitNone = metadata?.reasoning !== false;

  // Domestic OpenAI-compatible providers with custom request body parameters
  // (omit top-level `reasoning` so `reasoning_effort` does not conflict).
  if (ALIBABA_THINKING_PROVIDERS.has(providerId)) {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return { providerOptions: { [providerId]: { enable_thinking: effort !== 'none' } } };
  }
  if (ZHIPU_THINKING_PROVIDERS.has(providerId)) {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return {
      providerOptions: {
        [providerId]: { thinking: { type: effort === 'none' ? 'disabled' : 'adaptive' } },
      },
    };
  }

  // OpenRouter v3 reads `providerOptions.openrouter.reasoning` rather than top-level `reasoning`.
  if (npm === '@openrouter/ai-sdk-provider' || providerId === 'openrouter') {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return {
      providerOptions: {
        openrouter: {
          reasoning: effort === 'none' ? { enabled: false } : { effort },
        },
      },
    };
  }

  // Google & Google Vertex: top-level `reasoning` maps to thinkingLevel (Gemini 3+)
  // or thinkingBudget (Gemini 2.5); `thinkingConfig.includeThoughts` controls
  // whether thought summaries stream without conflicting with level/budget.
  if (npm === '@ai-sdk/google' || npm === '@ai-sdk/google-vertex' || npm === '@ai-sdk/google-vertex/edge') {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return {
      reasoning: effort,
      providerOptions: {
        google: {
          thinkingConfig: {
            includeThoughts: effort !== 'none',
          },
        },
      },
    };
  }

  // Native v7 providers with full top-level `reasoning` support:
  // - @ai-sdk/openai (auto-sets reasoningSummary: 'detailed' when reasoning !== 'none')
  // - @ai-sdk/anthropic & @ai-sdk/google-vertex/anthropic (adaptive/budget/disabled)
  // - @ai-sdk/azure, @ai-sdk/amazon-bedrock, @ai-sdk/xai
  if (
    npm === '@ai-sdk/openai' ||
    npm === '@ai-sdk/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic/edge' ||
    npm === '@ai-sdk/azure' ||
    npm === '@ai-sdk/amazon-bedrock' ||
    npm === '@ai-sdk/xai'
  ) {
    if (effort === 'none' && !shouldEmitNone) return { providerOptions: {} };
    return {
      reasoning: effort,
      providerOptions: {},
    };
  }

  // Generic OpenAI-compatible / custom Base URL endpoints: only send top-level
  // `reasoning` (mapped to `reasoning_effort`) when explicitly enabled, so
  // endpoints that reject `reasoning_effort: "none"` continue working cleanly.
  if (effort !== 'none') {
    return {
      reasoning: effort,
      providerOptions: {},
    };
  }
  return { providerOptions: {} };
}

export function buildRequestSettings(selection: ModelSelect, effort: ReasoningEffort, chatSession?: Session) {
  const { reasoning, providerOptions: baseProviderOptions } = resolveReasoningConfig(selection, effort);
  let providerOptions = { ...baseProviderOptions };
  if (chatSession) {
    const key = `${chatSession.conversationId ?? chatSession.id}:${selection.providerId}:${selection.modelId}`;
    providerOptions = mergePromptCacheProviderOptions(providerOptions, selection.providerId, key);
  }
  return {
    ...(reasoning !== undefined ? { reasoning } : {}),
    providerOptions,
    maxOutputTokens: getMaxOutputTokensWithThinkingHeadroom(effort, selection),
  };
}

export function resolveTranslationThinkingEffort(
  depth: 'minimum' | 'follow-chat',
  chatEffort: ReasoningEffort,
  selection: ModelSelect
): ReasoningEffort {
  if (depth === 'follow-chat') return chatEffort;
  if (getModelMetadata(selection)?.reasoning !== true) return 'none';
  return providerCanDisableThinking(selection) ? 'none' : 'low';
}

export function providerCanDisableThinking(selection: ModelSelect): boolean {
  const { providerId, modelId } = selection;
  if (providerId === 'codex-subscription') {
    throw new Error(codexString('codex-error-api-backend', 'Codex 订阅模型必须通过本地运行时连接，不能使用 API 后端。'));
  }
  const npm = resolveProviderNpm(selection);
  if (npm === '@ai-sdk/google' || npm === '@ai-sdk/google-vertex' || npm === '@ai-sdk/google-vertex/edge') {
    const normalizedModelId = modelId.toLowerCase();
    // Gemini 3 and Gemini 2.5 Pro expose a minimum thinking level rather than a true off state.
    return !normalizedModelId.startsWith('gemini-3') && !normalizedModelId.includes('gemini-2.5-pro');
  }
  if (
    ALIBABA_THINKING_PROVIDERS.has(providerId) ||
    ZHIPU_THINKING_PROVIDERS.has(providerId) ||
    npm === '@openrouter/ai-sdk-provider' ||
    npm === '@ai-sdk/openai' ||
    npm === '@ai-sdk/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic' ||
    npm === '@ai-sdk/google-vertex/anthropic/edge' ||
    npm === '@ai-sdk/azure' ||
    npm === '@ai-sdk/amazon-bedrock' ||
    npm === '@ai-sdk/xai'
  ) {
    return true;
  }
  return false;
}

function getMaxOutputTokensWithThinkingHeadroom(effort: ReasoningEffort, selection: ModelSelect): number | undefined {
  let maxOutputTokens = getConfiguredMaxOutputTokens();
  if (maxOutputTokens === undefined || effort === 'none') return maxOutputTokens;

  const npm = resolveProviderNpm(selection);
  if (npm === '@ai-sdk/anthropic' || npm === '@ai-sdk/google-vertex/anthropic' || npm === '@ai-sdk/google-vertex/anthropic/edge') {
    const budgetMap: Record<Exclude<ReasoningEffort, 'none'>, number> = { low: 2048, medium: 4096, high: 8192, xhigh: 16384 };
    const thinkingBudget = budgetMap[effort];
    if (maxOutputTokens <= thinkingBudget) maxOutputTokens = thinkingBudget + 2000;
  } else if (npm === '@ai-sdk/google' || npm === '@ai-sdk/google-vertex' || npm === '@ai-sdk/google-vertex/edge') {
    const budgetMap: Record<Exclude<ReasoningEffort, 'none'>, number> = { low: 512, medium: 2048, high: 4096, xhigh: 8192 };
    const thinkingBudget = budgetMap[effort];
    if (maxOutputTokens <= thinkingBudget) maxOutputTokens = thinkingBudget + 2000;
  } else if (
    effort !== 'low' &&
    (npm === '@ai-sdk/openai' || npm === '@ai-sdk/azure' || npm === '@openrouter/ai-sdk-provider' || npm === '@ai-sdk/xai')
  ) {
    const minHeadroom = effort === 'xhigh' ? 16000 : effort === 'high' ? 10000 : 6000;
    if (maxOutputTokens < minHeadroom) maxOutputTokens = minHeadroom;
  }
  return maxOutputTokens;
}

function getConfiguredMaxOutputTokens(): number | undefined {
  if (!getPref('llm.maxTokensEnabled')) return undefined;
  const configured = getPref('llm.maxTokens');
  return configured > 0 ? configured : 2000;
}

export function buildModelSettings(selection: ModelSelect = resolveModelSelection()) {
  const temperatureEnabled = getPref('llm.temperatureEnabled');
  if (!temperatureEnabled) {
    debugLog('[zaibar-llm] temperature disabled by user setting');
    return {};
  }
  const temp100 = getPref('llm.temperature100');
  const modelMetadata = getModelMetadata(selection);
  if (modelMetadata?.temperature === false) {
    debugLog('[zaibar-llm] temperature disabled for active model');
    return {};
  }
  return { temperature: temp100 / 100 };
}

function parseVertexCredentials(providerEnv: Record<string, string>) {
  const raw = providerEnv['GOOGLE_APPLICATION_CREDENTIALS']?.trim();
  if (raw && raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.client_email === 'string' && typeof parsed?.private_key === 'string') {
        return {
          clientEmail: parsed.client_email,
          privateKey: parsed.private_key,
          ...(typeof parsed.private_key_id === 'string' ? { privateKeyId: parsed.private_key_id } : {}),
        };
      }
    } catch {
      // Fall through to standard env/default auth when credentials are not inline JSON.
    }
  }
  if (providerEnv['GOOGLE_CLIENT_EMAIL'] && providerEnv['GOOGLE_PRIVATE_KEY']) {
    return {
      clientEmail: providerEnv['GOOGLE_CLIENT_EMAIL'],
      privateKey: providerEnv['GOOGLE_PRIVATE_KEY'],
      ...(providerEnv['GOOGLE_PRIVATE_KEY_ID'] ? { privateKeyId: providerEnv['GOOGLE_PRIVATE_KEY_ID'] } : {}),
    };
  }
  return undefined;
}

export async function createProvider(
  npm: string | undefined,
  opts: {
    providerId: string;
    modelId: string;
    providerEnv: Record<string, string>;
    baseUrl?: string;
    supportsStructuredOutputs?: boolean;
    fetch?: typeof fetch;
  }
): Promise<LanguageModel> {
  const { providerId, modelId, providerEnv, baseUrl } = opts;
  const fetchOption = opts.fetch ? { fetch: opts.fetch } : {};
  debugLog('[zaibar-llm] createProvider providerId=' + providerId + ', npm=' + npm + ', modelId=' + modelId);

  switch (npm) {
    case '@ai-sdk/amazon-bedrock': {
      const { createAmazonBedrock } = (SDK_CACHE['@ai-sdk/amazon-bedrock'] ??= await import('@ai-sdk/amazon-bedrock'));
      if (providerEnv['AWS_BEARER_TOKEN_BEDROCK']) {
        return createAmazonBedrock({
          region: providerEnv['AWS_REGION'],
          apiKey: providerEnv['AWS_BEARER_TOKEN_BEDROCK'],
          ...fetchOption,
        })(modelId as any);
      }
      return createAmazonBedrock({
        region: providerEnv['AWS_REGION'],
        accessKeyId: providerEnv['AWS_ACCESS_KEY_ID'],
        secretAccessKey: providerEnv['AWS_SECRET_ACCESS_KEY'],
        sessionToken: providerEnv['AWS_SESSION_TOKEN'] || undefined,
        ...fetchOption,
      })(modelId as any);
    }

    case '@ai-sdk/azure': {
      const { createAzure } = (SDK_CACHE['@ai-sdk/azure'] ??= await import('@ai-sdk/azure'));
      return createAzure({
        resourceName: providerEnv['AZURE_RESOURCE_NAME'] || providerEnv['AZURE_COGNITIVE_SERVICES_RESOURCE_NAME'],
        apiKey: providerEnv['AZURE_API_KEY'] || providerEnv['AZURE_COGNITIVE_SERVICES_API_KEY'],
        ...(baseUrl ? { baseURL: resolveApiUrl(baseUrl, providerEnv) } : {}),
        ...fetchOption,
      })(modelId as any);
    }

    case '@ai-sdk/google-vertex':
    case '@ai-sdk/google-vertex/edge': {
      const { createVertex } = (SDK_CACHE['@ai-sdk/google-vertex/edge'] ??= await import('@ai-sdk/google-vertex/edge'));
      const googleCredentials = parseVertexCredentials(providerEnv);
      return createVertex({
        project: providerEnv['GOOGLE_VERTEX_PROJECT'],
        location: providerEnv['GOOGLE_VERTEX_LOCATION'],
        ...(providerEnv['GOOGLE_VERTEX_API_KEY'] ? { apiKey: providerEnv['GOOGLE_VERTEX_API_KEY'] } : {}),
        ...(googleCredentials ? { googleCredentials } : {}),
        ...(baseUrl ? { baseURL: resolveApiUrl(baseUrl, providerEnv) } : {}),
        ...fetchOption,
      })(modelId as any);
    }

    case '@ai-sdk/google-vertex/anthropic':
    case '@ai-sdk/google-vertex/anthropic/edge': {
      const { createVertexAnthropic } = (SDK_CACHE['@ai-sdk/google-vertex/anthropic/edge'] ??= await import('@ai-sdk/google-vertex/anthropic/edge'));
      const googleCredentials = parseVertexCredentials(providerEnv);
      return createVertexAnthropic({
        project: providerEnv['GOOGLE_VERTEX_PROJECT'],
        location: providerEnv['GOOGLE_VERTEX_LOCATION'],
        ...(googleCredentials ? { googleCredentials } : {}),
        ...(baseUrl ? { baseURL: resolveApiUrl(baseUrl, providerEnv) } : {}),
        ...fetchOption,
      })(modelId as any);
    }

    case 'ai-gateway-provider': {
      const createOpenAICompatible = await loadSDK('@ai-sdk/openai-compatible');
      return createOpenAICompatible({
        name: providerId,
        includeUsage: true,
        supportsStructuredOutputs: opts.supportsStructuredOutputs,
        apiKey: providerEnv['CLOUDFLARE_API_TOKEN'],
        baseURL: `https://gateway.ai.cloudflare.com/v1/${providerEnv['CLOUDFLARE_ACCOUNT_ID']}/${providerEnv['CLOUDFLARE_GATEWAY_ID']}`,
        ...fetchOption,
      })(modelId as any);
    }

    default:
      return createGenericProvider(npm, opts);
  }
}

/**
 * Resolve the API key for a provider. Prefer the canonical env name from
 * PROVIDER_ENV_KEY_MAP; fall back to the first non-empty value so legacy
 * keys (e.g. GOOGLE_GENERATIVE_AI_API_KEY) still work after rename.
 */
function resolveProviderApiKey(providerId: string, providerEnv: Record<string, string>): string {
  const canonical = PROVIDER_ENV_KEY_MAP[providerId];
  if (canonical && providerEnv[canonical]) return providerEnv[canonical];
  for (const v of Object.values(providerEnv)) {
    if (v) return v;
  }
  return '';
}

/** Unified factory for openai, anthropic, xai, openrouter, google, openai-compatible */
async function createGenericProvider(
  npm: string | undefined,
  opts: {
    providerId: string;
    modelId: string;
    providerEnv: Record<string, string>;
    baseUrl?: string;
    supportsStructuredOutputs?: boolean;
    fetch?: typeof fetch;
  }
): Promise<LanguageModel> {
  const { providerId, modelId, providerEnv, baseUrl } = opts;

  const apiKey = resolveProviderApiKey(providerId, providerEnv);
  if (!apiKey) throw new Error(`API key not configured for ${providerId}`);

  const cfg: Record<string, unknown> = { apiKey };
  if (npm !== '@ai-sdk/xai' && npm !== '@openrouter/ai-sdk-provider') {
    cfg.name = providerId;
  }
  if (npm === '@openrouter/ai-sdk-provider') {
    cfg.compatibility = 'strict';
  }
  if (npm === '@ai-sdk/openai-compatible' || !npm) {
    cfg.includeUsage = true;
    cfg.supportsStructuredOutputs = opts.supportsStructuredOutputs === true;
  }
  if (baseUrl) cfg.baseURL = resolveApiUrl(baseUrl, providerEnv);
  if (opts.fetch) cfg.fetch = opts.fetch;

  const sdk = await loadSDK(npm || '@ai-sdk/openai-compatible');
  return sdk(cfg as any)(modelId as any);
}

async function loadSDK(npm: string): Promise<(cfg: Record<string, unknown>) => any> {
  switch (npm) {
    case '@ai-sdk/openai':
      return (SDK_CACHE['@ai-sdk/openai'] ??= await import('@ai-sdk/openai')).createOpenAI;
    case '@ai-sdk/anthropic':
      return (SDK_CACHE['@ai-sdk/anthropic'] ??= await import('@ai-sdk/anthropic')).createAnthropic;
    case '@ai-sdk/xai':
      return (SDK_CACHE['@ai-sdk/xai'] ??= await import('@ai-sdk/xai')).createXai;
    case '@openrouter/ai-sdk-provider':
      return (SDK_CACHE['@openrouter/ai-sdk-provider'] ??= await import('@openrouter/ai-sdk-provider')).createOpenRouter;
    case '@ai-sdk/google':
      return (SDK_CACHE['@ai-sdk/google'] ??= await import('@ai-sdk/google')).createGoogleGenerativeAI;
    default: {
      const { createOpenAICompatible } = (SDK_CACHE['@ai-sdk/openai-compatible'] ??= await import('@ai-sdk/openai-compatible'));
      return (config) => {
        const provider = createOpenAICompatible(config);
        return (modelId: string) => wrapLanguageModel({ model: provider(modelId), middleware: compatibleToolImages });
      };
    }
  }
}

export async function buildNativeWebSearchTools(selection: ModelSelect, hasFunctionTools: boolean): Promise<Record<string, any> | undefined> {
  const commonProvider = addon.data.commonProviders?.[selection.providerId];
  const kind = resolveNativeWebSearchKind({
    providerId: selection.providerId,
    npm: commonProvider?.npm,
    modelId: selection.modelId,
    hasFunctionTools,
  });
  if (!kind) return undefined;
  switch (kind) {
    case 'google': {
      const mod = (SDK_CACHE['@ai-sdk/google'] ??= await import('@ai-sdk/google'));
      return { google_search: mod.google.tools.googleSearch({}) };
    }
    case 'openai': {
      const mod = (SDK_CACHE['@ai-sdk/openai'] ??= await import('@ai-sdk/openai'));
      return { web_search: mod.openai.tools.webSearch({}) };
    }
    case 'anthropic': {
      const mod = (SDK_CACHE['@ai-sdk/anthropic'] ??= await import('@ai-sdk/anthropic'));
      return { web_search: mod.anthropic.tools.webSearch_20250305({}) };
    }
  }
}

export async function createModel(selection: ModelSelect = resolveModelSelection()): Promise<LanguageModel> {
  await preloadLLMRuntime();
  debugLog('[zaibar-llm] createModel start');

  const v2 = addon.data.userProviderConfigV2;
  if (!v2) throw new Error('Model configuration is unavailable.');

  const { providerId, modelId } = selection;
  debugLog('[zaibar-llm] createModel active=' + providerId + '/' + modelId);
  const providerEnv = v2.env[providerId] ?? {};
  const commonProvider = addon.data.commonProviders?.[providerId];
  const addedProvider = v2.addedProviders[providerId];

  let npm: string | undefined;
  let baseUrl: string | undefined;
  let resolvedModelId: string;

  if (commonProvider) {
    const model = commonProvider.models[modelId];
    if (!model && Object.keys(commonProvider.models).length > 0) {
      const userAdded = v2.addedModels.find((m) => m.providerId === providerId && m.id === modelId);
      if (!userAdded) throw new Error(`Model not found: ${modelId}`);
    }
    npm = commonProvider.npm;
    baseUrl = commonProvider.api;
    resolvedModelId = modelId;
  } else if (addedProvider) {
    const model = v2.addedModels.find((m) => m.providerId === providerId && m.id === modelId);
    if (!model?.name) throw new Error(`Model not found: ${modelId}`);
    if (!addedProvider.api) throw new Error(`Base URL not configured for ${providerId}`);
    baseUrl = addedProvider.api;
    resolvedModelId = model.id;
  } else {
    throw new Error(`Provider or model not found: ${providerId}/${modelId}`);
  }

  debugLog('[zaibar-llm] createModel provider npm=' + npm + ', baseUrl=' + (baseUrl ? 'yes' : 'no'));
  const supportsStructuredOutputs = getModelStructuredOutputSupport(selection) === true;
  const model = await createProvider(npm, {
    providerId,
    modelId: resolvedModelId,
    providerEnv,
    baseUrl,
    supportsStructuredOutputs,
  });
  debugLog('[zaibar-llm] createModel done');
  return model;
}
