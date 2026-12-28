import { assert } from 'chai';
import { analyzeModelName } from '../../../src/utils/modelAnalyzer';

describe('modelAnalyzer', function () {
  const testCases: Array<{
    input: string;
    expected: { family: string; type: string; version: string; variantParts?: string[]; typeParts?: string[] };
  }> = [
    { input: '', expected: { family: 'custom', type: '', version: '' } },
    { input: 'claude-opus-4-6', expected: { family: 'claude', type: 'opus', version: '4.6' } },
    { input: 'qwen3-coder-next', expected: { family: 'qwen', type: 'coder', version: '3' } },
    { input: 'riverflow-v2-fast', expected: { family: 'riverflow', type: 'fast', version: '2' } },
    { input: 'kimi-k2.5', expected: { family: 'kimi', type: '', version: 'k2.5' } },
    { input: 'minimax-m2-her', expected: { family: 'minimax', type: 'her', version: 'm2' } },
    { input: 'qwen-flash-260101', expected: { family: 'qwen', type: 'flash', version: '' } },
    { input: 'gpt-5.2', expected: { family: 'gpt', type: '', version: '5.2' } },
    { input: 'gemini-3-pro-preview', expected: { family: 'gemini', type: 'pro', version: '3' } },
    { input: 'openrouter/pony-alpha', expected: { family: 'pony', type: '', version: '' } },
    { input: 'anthropic/claude-opus-4.6', expected: { family: 'claude', type: 'opus', version: '4.6' } },
    { input: 'stepfun/step-3.5-flash:free', expected: { family: 'step', type: 'flash', version: '3.5' } },
    { input: 'liquid/lfm-2.5-1.2b-thinking:free', expected: { family: 'lfm', type: 'thinking', version: '2.5' } },
    { input: 'palmyra-x5', expected: { family: 'palmyra', type: '', version: 'x5' } },
    { input: 'gpt-5.2-codex', expected: { family: 'gpt', type: 'codex', version: '5.2' } },
    { input: 'x-ai/grok-code-fast-1', expected: { family: 'grok', type: 'fast', version: '1' } },
    {
      input: 'Qwen3-ASR-Flash',
      expected: { family: 'qwen', type: 'flash', version: '3', variantParts: ['ASR'], typeParts: ['Flash'] },
    },
    {
      input: 'Qwen3-Omni-Flash-Realtime',
      expected: { family: 'qwen', type: 'flash', version: '3', variantParts: ['Omni'], typeParts: ['Flash', 'Realtime'] },
    },
    {
      input: 'Qwen3-Mega-Flash',
      expected: { family: 'qwen', type: 'flash', version: '3', variantParts: ['Mega'], typeParts: ['Flash'] },
    },
  ];

  it('parses model family, type, version, and variant parts across providers', function () {
    for (const { input, expected } of testCases) {
      const result = analyzeModelName(input);
      assert.equal(result.family, expected.family, `family for ${input}`);
      assert.equal(result.type, expected.type, `type for ${input}`);
      assert.equal(result.version, expected.version, `version for ${input}`);
      if (expected.variantParts) assert.deepEqual(result.variantParts, expected.variantParts, `variantParts for ${input}`);
      if (expected.typeParts) assert.deepEqual(result.typeParts, expected.typeParts, `typeParts for ${input}`);
    }
  });
});
