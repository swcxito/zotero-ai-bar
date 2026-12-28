import { assert } from 'chai';
import { isReplyStylePrompt, isToolbarPrompt, normalizeUserPromptType, USER_PROMPT_TYPES } from '../../../src/utils/userPrompts';
import type { UserPrompt } from '../../../src/types';

function makePrompt(overrides: Partial<UserPrompt> = {}): UserPrompt {
  return {
    id: 'p1',
    name: 'Prompt',
    description: '',
    prompt: 'Do something useful.',
    ...overrides,
  };
}

describe('userPrompts', function () {
  it('exposes general, tool, and style in order', function () {
    assert.deepEqual([...USER_PROMPT_TYPES], ['general', 'tool', 'style']);
  });

  it('normalizes missing or unrecognized prompt types to general', function () {
    assert.equal(normalizeUserPromptType(undefined), 'general');
    assert.equal(normalizeUserPromptType(null), 'general');
    assert.equal(normalizeUserPromptType(''), 'general');
    assert.equal(normalizeUserPromptType('unknown'), 'general');
    assert.equal(normalizeUserPromptType('general'), 'general');
    assert.equal(normalizeUserPromptType('tool'), 'tool');
    assert.equal(normalizeUserPromptType('style'), 'style');
  });

  it('filters toolbar prompts to general (including legacy) and tool with content', function () {
    assert.isTrue(isToolbarPrompt(makePrompt()));
    assert.isTrue(isToolbarPrompt(makePrompt({ type: 'general' })));
    assert.isTrue(isToolbarPrompt(makePrompt({ type: 'tool' })));
    assert.isFalse(isToolbarPrompt(makePrompt({ type: 'style' })));
    assert.isFalse(isToolbarPrompt(makePrompt({ type: 'tool', prompt: '   ' })));
    assert.isFalse(isToolbarPrompt(makePrompt({ prompt: '' })));
  });

  it('filters reply style prompts to general (including legacy) and style with content', function () {
    assert.isTrue(isReplyStylePrompt(makePrompt()));
    assert.isTrue(isReplyStylePrompt(makePrompt({ type: 'general' })));
    assert.isTrue(isReplyStylePrompt(makePrompt({ type: 'style' })));
    assert.isFalse(isReplyStylePrompt(makePrompt({ type: 'tool' })));
    assert.isFalse(isReplyStylePrompt(makePrompt({ type: 'style', prompt: '   ' })));
    assert.isFalse(isReplyStylePrompt(makePrompt({ prompt: '' })));
  });
});
