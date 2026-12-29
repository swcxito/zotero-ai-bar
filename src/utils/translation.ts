import { z } from 'zod';

export const otherMeaningSchema = z.object({
  pos: z.string().min(1).describe('English part-of-speech abbreviation, such as n., v., adj., or adv.'),
  translatedText: z.array(z.string().min(1)).min(1).describe('One or more concise alternative meanings written in the requested target language.'),
});

export const translationFields = {
  originalText: z.string(),
  translatedText: z.string().min(1).describe('The primary translation written in the requested target language.'),
  targetLanguage: z.string(),
  pronunciation: z.string(),
  pos: z.string(),
  explanation: z.string(),
  fullForm: z.string(),
  otherMeanings: z.array(otherMeaningSchema),
};
const translationBaseSchema = z.object({
  originalText: translationFields.originalText.optional(),
  translatedText: translationFields.translatedText,
  targetLanguage: translationFields.targetLanguage.optional(),
});
export const translationResultSchema = z.discriminatedUnion('textType', [
  translationBaseSchema.extend({
    textType: z.literal('word'),
    examples: z.array(z.string()).optional(),
    pronunciation: translationFields.pronunciation.optional(),
    pos: translationFields.pos.optional().describe('Conventional English part-of-speech abbreviation.'),
    explanation: translationFields.explanation
      .optional()
      .describe('Only explain specialized, idiomatic or context-dependent meanings; omit ordinary dictionary explanations.'),
    otherMeanings: translationFields.otherMeanings.optional(),
  }),
  translationBaseSchema.extend({
    textType: z.literal('abbreviation'),
    fullForm: translationFields.fullForm.min(1),
    explanation: translationFields.explanation.min(1),
  }),
  translationBaseSchema.extend({ textType: z.literal('text') }),
]);

// The strict wire format requires all fields; empty scalars/arrays represent inapplicable dictionary fields.
const { targetLanguage: _targetLanguage, ...wireFields } = translationFields;
export const translationWireSchema = z.object({ textType: z.enum(['word', 'abbreviation', 'text']), ...wireFields }).strict();

export type TranslationResult = z.infer<typeof translationResultSchema>;

const POS_ABBREVIATIONS: Record<string, string> = {
  n: 'n.',
  noun: 'n.',
  名词: 'n.',
  v: 'v.',
  verb: 'v.',
  动词: 'v.',
  vt: 'vt.',
  transitiveverb: 'vt.',
  verbtransitive: 'vt.',
  及物动词: 'vt.',
  vi: 'vi.',
  intransitiveverb: 'vi.',
  verbintransitive: 'vi.',
  不及物动词: 'vi.',
  adj: 'adj.',
  adjective: 'adj.',
  形容词: 'adj.',
  adv: 'adv.',
  adverb: 'adv.',
  副词: 'adv.',
  prep: 'prep.',
  preposition: 'prep.',
  介词: 'prep.',
  pron: 'pron.',
  pronoun: 'pron.',
  代词: 'pron.',
  conj: 'conj.',
  conjunction: 'conj.',
  连词: 'conj.',
  interj: 'interj.',
  interjection: 'interj.',
  感叹词: 'interj.',
  aux: 'aux.',
  auxiliary: 'aux.',
  auxiliaryverb: 'aux.',
  助动词: 'aux.',
  det: 'det.',
  determiner: 'det.',
  限定词: 'det.',
  num: 'num.',
  numeral: 'num.',
  number: 'num.',
  数词: 'num.',
  art: 'art.',
  article: 'art.',
  冠词: 'art.',
  modal: 'modal v.',
  modalverb: 'modal v.',
  情态动词: 'modal v.',
  phrasalverb: 'phr. v.',
  短语动词: 'phr. v.',
};

/** Normalize model-produced POS labels to compact English dictionary abbreviations. */
export function normalizePartOfSpeech(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const parts = value.trim().split(/\s*[/,;|]\s*/);
  if (parts.length > 1) {
    const normalizedParts = parts.map(normalizeSinglePartOfSpeech).filter((part): part is string => Boolean(part));
    return normalizedParts.length === parts.length ? normalizedParts.join('/') : undefined;
  }
  return normalizeSinglePartOfSpeech(value);
}

function normalizeSinglePartOfSpeech(value: string): string | undefined {
  const key = value.toLowerCase().replace(/[.\s_()-]/g, '');
  return POS_ABBREVIATIONS[key];
}

export interface TranslationRequestMeta {
  manual?: boolean;
  includeHistory?: boolean;
  selectedText: string;
  targetLanguage: string;
  /** Optional providerId::modelId used only for this translation request. */
  modelKey?: string;
}

const CJK_WORD_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{M}々〆ヵヶー]+$/u;
const LEXICAL_WORD_RE = /^[\p{L}\p{M}\p{N}]+(?:['’ʼ\-‐‑][\p{L}\p{M}\p{N}]+)*$/u;
const DICTIONARY_SEGMENTATION_SCRIPTS: ReadonlyArray<[RegExp, string, number]> = [
  [/\p{Script=Thai}/u, 'th', 8],
  [/\p{Script=Lao}/u, 'lo', 8],
  [/\p{Script=Khmer}/u, 'km', 12],
  [/\p{Script=Myanmar}/u, 'my', 9],
];

/**
 * Determine whether a selection is one lexical word without consulting a model.
 *
 * Space-delimited writing systems use a Unicode-aware token rule. CJK text and
 * scripts that normally omit spaces need their own branches: CJK accepts one
 * local word segment (plus compact four-character compounds), while Southeast
 * Asian scripts use the runtime's locale dictionary segmenter.
 */
export function isSingleWordSelection(text: string): boolean {
  const value = text.trim().normalize('NFC');
  if (!value || /\s/u.test(value) || !/\p{L}/u.test(value)) return false;

  if (CJK_WORD_RE.test(value)) {
    const segmentCount = countWordSegments(value, /\p{Script=Hiragana}|\p{Script=Katakana}/u.test(value) ? 'ja' : 'zh');
    // Gecko 115 lacks Intl.Segmenter. Allow compact katakana loanwords without accepting mixed-script sentences.
    if (segmentCount === 0 && /^\p{Script=Katakana}[\p{Script=Katakana}ー]{0,11}$/u.test(value)) return true;
    return segmentCount === 1 || Array.from(value).length <= 4;
  }

  // Reject sentence punctuation and symbols before dictionary segmentation;
  // Intl.Segmenter intentionally ignores them when reporting word-like parts.
  if (!LEXICAL_WORD_RE.test(value)) return false;

  for (const [script, locale, compactWordLimit] of DICTIONARY_SEGMENTATION_SCRIPTS) {
    if (script.test(value)) {
      // Firefox/ICU versions differ in which dictionaries they ship. Keep a
      // conservative script-specific fallback for common compact words.
      return countWordSegments(value, locale) === 1 || Array.from(value).length <= compactWordLimit;
    }
  }

  return true;
}

function countWordSegments(text: string, locale: string): number {
  const Segmenter = (
    Intl as typeof Intl & {
      Segmenter?: new (
        locale: string,
        options: { granularity: 'word' }
      ) => {
        segment(input: string): Iterable<{ isWordLike?: boolean }>;
      };
    }
  ).Segmenter;
  if (!Segmenter) return 0;
  return Array.from(new Segmenter(locale, { granularity: 'word' }).segment(text)).filter((segment) => segment.isWordLike).length;
}

/** Resolve the per-request model override from deterministic settings and text classification. */
export function getTranslationModelKey(params: {
  selectedText: string;
  useAlternativeModel: boolean;
  useModelForWords: boolean;
  modelKey: string;
}): string | undefined {
  if (!params.useAlternativeModel || !params.modelKey) return undefined;
  if (!params.useModelForWords && isSingleWordSelection(params.selectedText)) return undefined;
  return params.modelKey;
}

export const TRANSLATION_SYSTEM_PROMPT = 'You are a dedicated translation engine.';

// Reader titles may contain HTML formatting or different PDF line breaks.
// The title is used locally for routing only, never appended to the prompt.
function titleKey(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/<[^>]+>/g, '')
    .replace(/[\s\p{P}]/gu, '')
    .toLowerCase();
}

/** Prefer the academic prompt for prose. Short phrases still use the user's non-word model settings. */
export function usesLexicalPrompt(selectedText: string, sourceLabel?: string): boolean {
  const text = selectedText.trim();
  if (!text || text.length > 100) return false;
  if (sourceLabel && titleKey(text) === titleKey(sourceLabel)) return false;
  if (isSingleWordSelection(text) || /^(?:[A-Za-z]\.){2,}$/.test(text)) return true;

  // Allow a soft PDF line wrap, but not paragraph breaks, lists or sentence punctuation.
  if (/\n\s*\n|[。！？?!；;：:，、,•▪]|\.(?:\s|$)|^[-*]\s/u.test(text)) return false;
  const words = text.split(/\s+/u);
  if (words.length > 6 || !/\p{L}/u.test(text)) return false;
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) {
    return text.length <= 12 && !/本文|本研究|表明|发现|我们|可以|随着|了$/.test(text);
  }
  // Catch short clauses even when the selection ends just before the full stop.
  return !/^(?:we|they|it|this study)\b|\b(?:is|are|was|were|has|have|had|does|did|can|could|may|might|will|would|should|must)\b/iu.test(text);
}

export function buildStructuredTranslationPrompt(targetLanguage: string, selectedText: string, sourceLabel?: string): string {
  if (usesLexicalPrompt(selectedText, sourceLabel)) {
    return `将选区译为 ${targetLanguage}，上下文只用于判定义项和词性。
单词的 translatedText 只写该词在原句中的简明对译，不带入相邻词的含义。先判断它在固定搭配或专业术语中的作用，必要时在 explanation 中说明整个搭配的译法。主释义与解释须一致。给出原词音标和实际词性，其他常用义放入 otherMeanings，不重复主释义。
缩写优先采用文中给出的全称，否则按学科和搭配判断。证据不足时明确标注不确定性，不编造唯一全称。
多词短语按 text 整体翻译，只给出选区对应的自然译法，保留修饰关系。遵循指定输出格式。`;
  }

  return `将选中内容译为 ${targetLanguage}。只翻译选区，上下文仅用于消歧。先理解完整语义，再按目标语言的学术表达习惯组织译文，做到准确、通顺、简洁。

【选义与术语】
根据学科、研究对象和搭配确定词义。固定搭配整体理解，复合术语先找中心词，再辨明修饰关系，区分实体、工艺、属性及作用对象。采用本领域通行译名，同一概念保持一致。
正文中的缩写沿用原文。选区未给出全称时，保留缩写，不自行补全。仅当单独选中缩写时，结合上下文提供全称和释义，无法确定时明确说明。

【句式转换】
先找主干，理清动作的主体、对象、指代及条件范围，再决定语序和分句。
英译汉时，将表示动作的抽象名词或介词结构适当转为动词。长定语和插入成分可拆成分句，条件、原因可放在对应结果之前。并列讨论多个对象或阶段时，让各自的条件、现象和解释相互对应。被动句可转为主动句或无主句，减少连续的“的”和“对……进行……”。
汉译英时，先确定主语和核心谓语。无主句可用研究对象作主语，根据表达重心选择语态。将联系紧密的短句用从句或非谓语结构衔接，区分已完成的实验与一般规律，选用恰当时态。
只补出语义明确且译文必需的成分，省去重复表达，保留定义、对比和限定信息。正反转换时核对否定范围。

【校核】
保持推测、相关和因果的区别。核对比较基准、变化量与最终值、数值、单位、公式和引用。保留段落和列表层级，修复明确的 PDF 断词和异常换行。
单词给出符合语境的简明释义，短语整体翻译，标题凝练并保留研究范围。遵循指定输出格式，正文译文不附解释或分析。`;
}

/**
 * Best-effort repair for providers that wrap JSON in prose/Markdown despite
 * receiving a structured-output schema.
 */
export function repairTranslationResult(raw: string): TranslationResult | undefined {
  for (const candidate of getJsonCandidates(raw)) {
    try {
      const parsed = JSON.parse(candidate);
      const result = normalizeTranslationResultCandidate(parsed);
      if (result) return result;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

/**
 * Keep a usable translation card when optional dictionary fields are malformed.
 * Partial JSON commonly contains unfinished array entries; those entries must
 * not invalidate an otherwise complete translatedText.
 */
export function normalizeTranslationResultCandidate(value: unknown, originalText?: string): TranslationResult | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  if (originalText !== undefined) candidate.originalText = originalText;

  for (const key of ['originalText', 'targetLanguage', 'pronunciation', 'pos', 'explanation', 'fullForm']) {
    const field = candidate[key];
    if (field !== undefined && (typeof field !== 'string' || !field.trim())) delete candidate[key];
  }

  if (candidate.textType === 'word') {
    if (Array.isArray(candidate.examples)) candidate.examples = candidate.examples.filter((item) => typeof item === 'string' && item.trim());
    else delete candidate.examples;
    const normalizedPos = normalizePartOfSpeech(candidate.pos);
    if (normalizedPos) candidate.pos = normalizedPos;
    else delete candidate.pos;
  }

  if (Array.isArray(candidate.otherMeanings)) {
    const validMeanings = candidate.otherMeanings
      .map((meaning) => {
        if (!meaning || typeof meaning !== 'object') return undefined;
        const pos = typeof (meaning as any).pos === 'string' ? (meaning as any).pos.trim() : '';
        const translatedText = Array.isArray((meaning as any).translatedText)
          ? (meaning as any).translatedText
              .filter((text: unknown): text is string => typeof text === 'string' && Boolean(text.trim()))
              .map((text: string) => text.trim())
          : [];
        return pos && translatedText.length > 0 ? { pos, translatedText } : undefined;
      })
      .filter((meaning): meaning is { pos: string; translatedText: string[] } => Boolean(meaning));
    const normalizedMeanings = validMeanings
      .map((meaning) => ({ ...meaning, pos: normalizePartOfSpeech(meaning.pos) }))
      .filter((meaning): meaning is { pos: string; translatedText: string[] } => Boolean(meaning.pos));
    if (normalizedMeanings.length > 0) candidate.otherMeanings = normalizedMeanings;
    else delete candidate.otherMeanings;
  } else {
    delete candidate.otherMeanings;
  }

  const result = translationResultSchema.safeParse(candidate);
  return result.success ? result.data : undefined;
}

/** Extract a readable translation without ever exposing a JSON envelope. */
export function extractTranslationFallback(raw: string): string | undefined {
  const trimmed = stripCodeFence(raw).trim();
  if (!trimmed) return undefined;

  for (const candidate of getJsonCandidates(trimmed)) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && typeof parsed.translatedText === 'string' && parsed.translatedText.trim()) {
        return parsed.translatedText.trim();
      }
    } catch {
      // Keep looking for a readable non-JSON fallback.
    }
  }

  // Recover the completed translatedText field even when the surrounding
  // JSON object is truncated or otherwise invalid.
  const translatedTextMatch = trimmed.match(/"translatedText"\s*:\s*("(?:\\.|[^"\\])*")/);
  if (translatedTextMatch) {
    try {
      const translatedText = JSON.parse(translatedTextMatch[1]);
      if (typeof translatedText === 'string' && translatedText.trim()) return translatedText.trim();
    } catch {
      // Continue to the plain-text fallback rules below.
    }
  }

  // Do not leak malformed structured output into the chat UI.
  if (trimmed.startsWith('{') || trimmed.startsWith('[') || /"(?:translatedText|textType|originalText)"\s*:/.test(trimmed)) return undefined;
  return trimmed;
}

function getJsonCandidates(raw: string): string[] {
  const stripped = stripCodeFence(raw).trim();
  const candidates = stripped ? [stripped] : [];
  const object = extractOutermostObject(stripped);
  if (object && object !== stripped) candidates.push(object);
  return candidates;
}

function stripCodeFence(raw: string): string {
  const match = raw.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return match ? match[1] : raw;
}

function extractOutermostObject(raw: string): string | undefined {
  const start = raw.indexOf('{');
  if (start < 0) return undefined;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < raw.length; i++) {
    const char = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return raw.slice(start, i + 1);
  }
  return undefined;
}
