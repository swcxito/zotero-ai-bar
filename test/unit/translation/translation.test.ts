import { assert } from 'chai';
import { buildStructuredTranslationPrompt, getTranslationModelKey, isSingleWordSelection, usesLexicalPrompt } from '../../../src/utils/translation';

describe('translation routing', function () {
  describe('single-word detection', function () {
    it('recognizes words in space-delimited writing systems', function () {
      for (const word of ['translation', "don't", 'state-of-the-art', 'перевод', 'ترجمة', 'अनुवाद', '번역']) {
        assert.isTrue(isSingleWordSelection(word), word);
      }
    });

    it('recognizes compact CJK words without treating sentences as words', function () {
      for (const word of ['翻译', '人工智能', '人工知能', 'コンピューター']) {
        assert.isTrue(isSingleWordSelection(word), word);
      }
      assert.isFalse(isSingleWordSelection('今天天气很好'));
      assert.isFalse(isSingleWordSelection('今日は晴れです'));
      assert.isFalse(isSingleWordSelection('コンピューターを使う'));
    });

    it('uses dictionary segmentation for scripts that do not require spaces', function () {
      assert.isTrue(isSingleWordSelection('ภาษา'), 'Thai word');
      assert.isFalse(isSingleWordSelection('ฉันรักคุณ'), 'Thai phrase');
      assert.isTrue(isSingleWordSelection('ភាសាខ្មែរ'), 'Khmer word');
    });

    it('rejects phrases, punctuation, numbers, and symbols', function () {
      for (const text of ['two words', 'word.', '123', 'hello!', 'ภาษา!', '🙂']) {
        assert.isFalse(isSingleWordSelection(text), text);
      }
    });
  });

  describe('translation prompt selection', function () {
    it('routes words, abbreviations and short technical phrases to dictionary instructions', function () {
      for (const text of [
        'yield',
        'ORX',
        'μLED',
        'U.S.',
        'current-integrating summer',
        'line of sight',
        'injection of holes',
        'series\nresistance',
        '光致发光量子产率',
      ]) {
        assert.isTrue(usesLexicalPrompt(text), text);
      }
    });

    it('routes prose, lists and titles to academic instructions', function () {
      for (const text of [
        'Gain increases.',
        'The results are consistent',
        'We measured gain',
        '本文研究了光接收机',
        '温度升高。',
        'A\n\nB',
        '• gain\n• loss',
        'A review on high-resolution CMOS delay lines',
      ]) {
        assert.isFalse(usesLexicalPrompt(text), text);
      }
      assert.isFalse(usesLexicalPrompt('Optical\nReceivers', '<i>Optical</i> receivers'));
      assert.isTrue(usesLexicalPrompt('optical receivers', 'A study of optical receivers'));
    });

    it('substitutes the target language without copying the source or title into instructions', function () {
      const lexical = buildStructuredTranslationPrompt('日本語', 'ORX', 'Receiver design');
      const academic = buildStructuredTranslationPrompt('zh-CN', 'Receiver design', 'Receiver design');
      assert.include(lexical, 'otherMeanings');
      assert.include(lexical, '日本語');
      assert.notInclude(lexical, 'ORX');
      assert.include(academic, '句式转换');
      assert.include(academic, 'zh-CN');
      assert.notInclude(academic, 'Receiver design');
    });
  });

  describe('dedicated-model selection', function () {
    const base = {
      useAlternativeModel: true,
      useModelForWords: false,
      modelKey: 'provider::translator',
    };

    it('keeps single words on the default model unless explicitly enabled', function () {
      assert.isUndefined(getTranslationModelKey({ ...base, selectedText: 'translation' }));
      assert.equal(getTranslationModelKey({ ...base, selectedText: 'translation', useModelForWords: true }), base.modelKey);
    });

    it('uses the dedicated model for non-word translations', function () {
      assert.equal(getTranslationModelKey({ ...base, selectedText: 'Translate this sentence.' }), base.modelKey);
    });

    it('does not override the model when dedicated translation is disabled', function () {
      assert.isUndefined(getTranslationModelKey({ ...base, selectedText: 'Translate this sentence.', useAlternativeModel: false }));
    });
  });
});
