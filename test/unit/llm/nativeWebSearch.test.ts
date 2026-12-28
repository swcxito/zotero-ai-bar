import { assert } from 'chai';
import { resolveNativeWebSearchKind } from '../../../src/utils/nativeWebSearch';

describe('nativeWebSearch', function () {
  it('enables Google Search on Gemini 2+ in plain mode and restricts Agent mode to Gemini 3+ to preserve Zotero tools', function () {
    assert.equal(
      resolveNativeWebSearchKind({ providerId: 'google', npm: '@ai-sdk/google', modelId: 'gemini-2.5-pro', hasFunctionTools: false }),
      'google'
    );
    assert.equal(
      resolveNativeWebSearchKind({ providerId: 'google', npm: '@ai-sdk/google', modelId: 'gemini-flash-latest', hasFunctionTools: false }),
      'google'
    );
    // Gemini 2.x drops functionDeclarations in @ai-sdk/google when combined with provider tools.
    assert.isUndefined(
      resolveNativeWebSearchKind({ providerId: 'google', npm: '@ai-sdk/google', modelId: 'gemini-2.5-pro', hasFunctionTools: true })
    );
    // Gemini 3+ supports combining googleSearch with function tools.
    assert.equal(
      resolveNativeWebSearchKind({ providerId: 'google', npm: '@ai-sdk/google', modelId: 'gemini-3-flash-preview', hasFunctionTools: true }),
      'google'
    );
    assert.equal(
      resolveNativeWebSearchKind({ providerId: 'google', npm: '@ai-sdk/google', modelId: 'gemini-3.1-pro-preview', hasFunctionTools: false }),
      'google'
    );
    // Unsupported Google models are skipped.
    assert.isUndefined(
      resolveNativeWebSearchKind({ providerId: 'google', npm: '@ai-sdk/google', modelId: 'gemini-1.5-pro', hasFunctionTools: false })
    );
    assert.isUndefined(
      resolveNativeWebSearchKind({ providerId: 'google', npm: '@ai-sdk/google', modelId: 'gemini-2.5-flash-image', hasFunctionTools: false })
    );
    assert.isUndefined(
      resolveNativeWebSearchKind({ providerId: 'google', npm: '@ai-sdk/google', modelId: 'gemma-3n-e4b-it', hasFunctionTools: false })
    );
  });

  it('enables OpenAI web search for supported Responses models and skips unsupported legacy/nano models', function () {
    for (const modelId of ['gpt-4o', 'gpt-4.1', 'gpt-4.1-mini', 'gpt-5', 'gpt-5.4', 'o3', 'o4-mini']) {
      assert.equal(resolveNativeWebSearchKind({ providerId: 'openai', npm: '@ai-sdk/openai', modelId, hasFunctionTools: false }), 'openai');
      assert.equal(resolveNativeWebSearchKind({ providerId: 'openai', npm: '@ai-sdk/openai', modelId, hasFunctionTools: true }), 'openai');
    }
    for (const modelId of ['o1', 'o1-mini', 'o1-preview', 'o3-mini', 'gpt-3.5-turbo', 'gpt-4', 'gpt-4-turbo', 'gpt-4.1-nano', 'gpt-image-1']) {
      assert.isUndefined(resolveNativeWebSearchKind({ providerId: 'openai', npm: '@ai-sdk/openai', modelId, hasFunctionTools: false }));
    }
  });

  it('enables Anthropic web search only for official Anthropic models that support web_search_20250305', function () {
    for (const modelId of [
      'claude-3-5-sonnet-20241022',
      'claude-3-5-haiku-latest',
      'claude-3-7-sonnet-20250219',
      'claude-sonnet-4-6',
      'claude-opus-4-7',
    ]) {
      assert.equal(resolveNativeWebSearchKind({ providerId: 'anthropic', npm: '@ai-sdk/anthropic', modelId, hasFunctionTools: false }), 'anthropic');
      assert.equal(resolveNativeWebSearchKind({ providerId: 'anthropic', npm: '@ai-sdk/anthropic', modelId, hasFunctionTools: true }), 'anthropic');
    }
    for (const modelId of ['claude-3-opus-20240229', 'claude-3-sonnet-20240229', 'claude-3-haiku-20240307', 'claude-3-5-sonnet-20240620']) {
      assert.isUndefined(resolveNativeWebSearchKind({ providerId: 'anthropic', npm: '@ai-sdk/anthropic', modelId, hasFunctionTools: false }));
    }
  });

  it('never enables native web search for third-party providers even when sharing the Anthropic or OpenAI SDK', function () {
    assert.isUndefined(
      resolveNativeWebSearchKind({ providerId: 'minimax', npm: '@ai-sdk/anthropic', modelId: 'MiniMax-M2.5', hasFunctionTools: false })
    );
    assert.isUndefined(
      resolveNativeWebSearchKind({ providerId: 'deepseek', npm: '@ai-sdk/openai-compatible', modelId: 'deepseek-chat', hasFunctionTools: false })
    );
    assert.isUndefined(
      resolveNativeWebSearchKind({ providerId: 'openrouter', npm: '@openrouter/ai-sdk-provider', modelId: 'openai/gpt-5', hasFunctionTools: false })
    );
  });
});
