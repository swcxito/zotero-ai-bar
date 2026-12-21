/**
 * Deterministic offline replay fixtures shared by functional regression tests
 * and before/after streaming performance benchmarks. Contains synthetic prose
 * only — no real keys, accounts, or private literature.
 */

export interface ReplayChunkEvent {
  kind:
    | 'reasoning-start'
    | 'reasoning-delta'
    | 'reasoning-end'
    | 'text-delta'
    | 'tool-call'
    | 'tool-result'
    | 'tool-error'
    | 'source-url'
    | 'source-document'
    | 'translation-partial'
    | 'translation-final'
    | 'ask-user'
    | 'abort';
  id?: string;
  text?: string;
  phase?: 'commentary' | 'final_answer';
  toolCallId?: string;
  toolName?: string;
  input?: any;
  output?: any;
  error?: string;
  url?: string;
  title?: string;
  mediaType?: string;
  filename?: string;
  translation?: Record<string, any>;
  questions?: any[];
}

export function buildSmallDeltasFixture(count = 500): { events: ReplayChunkEvent[]; expectedText: string } {
  const units = ['深度', '学习', '模型', '在', '文献', '分析', '中', '展示', '了', '稳定', '表现', '。', ' '];
  const events: ReplayChunkEvent[] = [];
  let expectedText = '';
  for (let i = 0; i < count; i++) {
    const piece = units[i % units.length];
    expectedText += piece;
    events.push({ kind: 'text-delta', id: 'txt-1', text: piece });
  }
  return { events, expectedText };
}

export function buildLongMarkdownFixture(deltaCount = 120): { events: ReplayChunkEvent[]; expectedText: string } {
  const paragraph = '这是一段用于流式渲染性能验证的合成学术文本，涵盖公式、代码、引用与表格结构。'.repeat(3);
  const section =
    `## 章节分析\n\n${paragraph}\n\n行内公式 $E = mc^2$ 与块级公式：\n\n$$\n\\sum_{i=1}^{n} \\alpha_i x_i = \\beta\n$$\n\n` +
    '```ts\nexport function score(x: number): number {\n  return Math.round(x * 100) / 100;\n}\n```\n\n' +
    '| 指标 | 数值 |\n| --- | --- |\n| 精确率 | 0.94 |\n| 召回率 | 0.91 |\n\n' +
    '详见 [cite:p2] 与 [参考链接](https://example.org/paper)。\n\n';
  const expectedText = section.repeat(24);
  const step = Math.max(1, Math.ceil(expectedText.length / deltaCount));
  const events: ReplayChunkEvent[] = [];
  for (let offset = 0; offset < expectedText.length; offset += step) {
    events.push({ kind: 'text-delta', id: 'md-1', text: expectedText.slice(offset, offset + step) });
  }
  return { events, expectedText };
}

export function buildMultiToolInterleavedFixture(): { events: ReplayChunkEvent[]; expectedAnswer: string } {
  const events: ReplayChunkEvent[] = [
    { kind: 'reasoning-start', id: 'r-1' },
    { kind: 'reasoning-delta', id: 'r-1', text: '先规划检索步骤：' },
    { kind: 'reasoning-delta', id: 'r-1', text: '并行读取第 2 页与检索关键词。' },
    { kind: 'reasoning-end', id: 'r-1' },
    { kind: 'text-delta', id: 't-pre', phase: 'commentary', text: '我将同时检索方法与读取第 2 页。' },
    { kind: 'tool-call', toolCallId: 'call-a', toolName: 'read', input: { pageNumber: 2 } },
    { kind: 'tool-call', toolCallId: 'call-b', toolName: 'grep', input: { pattern: 'attention', maxResults: 10 } },
    // Out-of-order return: call-b finishes before call-a.
    {
      kind: 'tool-result',
      toolCallId: 'call-b',
      toolName: 'grep',
      input: { pattern: 'attention', maxResults: 10 },
      output: { matches: 2, excerpts: [{ line: 12, page: 2, excerpt: 'Self-attention scales cleanly.' }] },
    },
    {
      kind: 'tool-result',
      toolCallId: 'call-a',
      toolName: 'read',
      input: { pageNumber: 2 },
      output: { itemId: 42, pageNumber: 2, text: 'Page 2 content describing experimental controls.' },
    },
    { kind: 'source-url', id: 'src-1', url: 'https://example.org/study', title: 'Example Study' },
    { kind: 'text-delta', id: 't-final', phase: 'final_answer', text: '<!-- zaibar:final -->\n' },
    { kind: 'text-delta', id: 't-final', phase: 'final_answer', text: '综合第 2 页正文与检索结果，实验采用了对照组设计。' },
  ];
  return { events, expectedAnswer: '综合第 2 页正文与检索结果，实验采用了对照组设计。' };
}

export function buildHugeToolOutputFixture(
  cjkChars = 65536,
  trailingDeltas = 200
): {
  events: ReplayChunkEvent[];
  hugeText: string;
  expectedAnswer: string;
} {
  const hugeText = '文'.repeat(cjkChars);
  const events: ReplayChunkEvent[] = [
    { kind: 'tool-call', toolCallId: 'huge-read-1', toolName: 'read', input: { itemId: 42, pageNumber: 1 } },
    {
      kind: 'tool-result',
      toolCallId: 'huge-read-1',
      toolName: 'read',
      input: { itemId: 42, pageNumber: 1 },
      output: { itemId: 42, attachmentId: 99, pageNumber: 1, text: hugeText },
    },
    { kind: 'text-delta', id: 't-after-huge', phase: 'final_answer', text: '<!-- zaibar:final -->\n' },
  ];
  let answer = '';
  for (let i = 0; i < trailingDeltas; i++) {
    const piece = i % 20 === 19 ? '。\n\n' : '摘要片段';
    answer += piece;
    events.push({ kind: 'text-delta', id: 't-after-huge', phase: 'final_answer', text: piece });
  }
  return { events, hugeText, expectedAnswer: answer.trim() };
}
