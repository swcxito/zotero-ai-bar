import { assert } from 'chai';
import { renderMarkdown } from '../../../src/utils/markdown';
import { getAgentInstructionsPrompt } from '../../../src/utils/prompts';

describe('Markdown rendering', function () {
  const scope = globalThis as any;
  let createdZotero = false;

  beforeEach(function () {
    createdZotero = !scope.Zotero;
    if (createdZotero) {
      scope.Zotero = { Prefs: { get: () => true } };
    }
  });

  afterEach(function () {
    if (createdZotero) {
      delete scope.Zotero;
    }
  });

  describe('CJK bold labels', function () {
    it('renders the screenshot labels as bold without inserting spaces', async function () {
      const labels = ['单片集成：', '倒装芯片封装：', '晶圆键合：'];
      const descriptions = ['重点是“在同一芯片上制造”。', '重点是“用微凸点组装和连接独立芯片”。', '重点是“通过表面键合结合晶圆或器件层”。'];
      const html = await renderMarkdown(labels.map((label, index) => `- **${label}**${descriptions[index]}`).join('\n'));

      assert.include(html, '<ul>');
      labels.forEach((label, index) => {
        assert.include(html, `<li><strong>${label}</strong>${descriptions[index]}</li>`);
      });
      assert.notInclude(html, '**');
    });

    it('handles ordered, nested and loose lists as well as paragraphs', async function () {
      for (const source of ['1. **术语：**解释', '- Parent\n  - **术语：**解释', '- **术语：**解释\n\n- Other', '这是**术语：**解释']) {
        assert.include(await renderMarkdown(source), '<strong>术语：</strong>解释');
      }
    });

    it('preserves quotes, nested emphasis and supplementary CJK characters', async function () {
      assert.include(await renderMarkdown('- **“术语”**解释'), '<strong>“术语”</strong>解释');
      assert.include(await renderMarkdown('- **外层 *内层*：**解释'), '<strong>外层 <em>内层</em>：</strong>解释');
      assert.include(await renderMarkdown('- ***术语：***解释'), '<em><strong>术语：</strong></em>解释');
      assert.include(await renderMarkdown('- **术语：**𠀀解释 **other**'), '<strong>术语：</strong>𠀀解释 <strong>other</strong>');
      assert.include(await renderMarkdown('- **术语：**English'), '<strong>术语：</strong>English');
    });

    it('retains standard emphasis and incomplete or escaped delimiters', async function () {
      assert.include(await renderMarkdown('- **术语：** 解释'), '<strong>术语：</strong> 解释');
      assert.include(await renderMarkdown('- **bold:**text'), '**bold:**text');
      assert.include(await renderMarkdown('- **术语：'), '**术语：');
      assert.include(await renderMarkdown('- \\*\\*术语：\\*\\*解释'), '**术语：**解释');
    });

    it('keeps code, link destinations and raw HTML handling intact', async function () {
      assert.include(await renderMarkdown('`**术语：**解释`'), '<code>**术语：**解释</code>');
      const fenced = await renderMarkdown('```text\n**术语：**解释\n```');
      assert.include(fenced, '**术语：**解释');
      assert.notInclude(fenced, '<strong>');
      assert.include(await renderMarkdown('[link](https://example.org/**术语：**解释)'), `href="${encodeURI('https://example.org/**术语：**解释')}"`);
      assert.include(await renderMarkdown('- **术语：**<b>解释</b>'), '&lt;b&gt;解释&lt;/b&gt;');
    });

    it('renders formulas and citation pills alongside bold labels', async function () {
      const html = await renderMarkdown('- **公式：**这里是 $E=mc^2$ [cite:p2]');
      assert.include(html, '<strong>公式：</strong>这里是');
      assert.include(html, 'class="katex"');
      assert.include(html, 'class="zaibar-cite"');
      assert.include(html, 'data-page="2"');
    });
  });

  describe('Citation marker parsing and prompt formatting', function () {
    let restore: (() => void) | undefined;

    beforeEach(function () {
      const items = new Map<number, any>([
        [8, { id: 8, isAttachment: () => false, getField: (field: string) => (field === 'title' ? 'A low power 10 Gb/s serial link' : '') }],
        [10, { id: 10, isAttachment: () => false, getField: (field: string) => (field === 'title' ? 'A 64-Gb/s PAM-4 transmitter' : '') }],
        [
          11,
          {
            id: 11,
            parentID: 8,
            attachmentContentType: 'application/pdf',
            isAttachment: () => true,
            getField: (field: string) => (field === 'title' ? 'Paper 8 PDF' : ''),
          },
        ],
      ]);
      const zotero = scope.Zotero;
      const hadItems = 'Items' in zotero;
      const originalItems = zotero.Items;
      const originalGet = originalItems?.get;
      const hadPdfWorker = 'PDFWorker' in zotero;
      const originalPdfWorker = zotero.PDFWorker;
      const originalGetFullText = originalPdfWorker?.getFullText;
      const hadFullText = 'FullText' in zotero;
      const originalFullText = zotero.FullText;
      const originalGetItemCacheFile = originalFullText?.getItemCacheFile;

      if (originalItems) {
        originalItems.get = (id: number) => items.get(id) ?? null;
      } else {
        zotero.Items = { get: (id: number) => items.get(id) ?? null };
      }
      if (originalPdfWorker) {
        originalPdfWorker.getFullText = async (id: number) => (id === 11 ? { text: 'line1\nline2\fline3\nline4' } : undefined);
      } else {
        zotero.PDFWorker = { getFullText: async (id: number) => (id === 11 ? { text: 'line1\nline2\fline3\nline4' } : undefined) };
      }
      if (originalFullText) {
        originalFullText.getItemCacheFile = () => undefined;
      }

      restore = () => {
        if (originalItems) originalItems.get = originalGet;
        else if (!hadItems) delete zotero.Items;
        if (originalPdfWorker) originalPdfWorker.getFullText = originalGetFullText;
        else if (!hadPdfWorker) delete zotero.PDFWorker;
        if (originalFullText) originalFullText.getItemCacheFile = originalGetItemCacheFile;
        else if (!hadFullText) delete zotero.FullText;
      };
    });

    afterEach(function () {
      restore?.();
      restore = undefined;
    });

    it('renders item citations when models copy literal optional title brackets', async function () {
      const markdown = [
        '1. [cite:8[|A low power 10 Gb/s serial link transmitter in 90-nm CMOS]]',
        '2. [cite:10[|A high-output-swing 64-Gb/s PAM-4 transmitter]]',
      ].join('\n');
      const html = await renderMarkdown(markdown);

      assert.notInclude(html, '[cite:');
      assert.notInclude(html, ']]');
      assert.include(html, '<span class="zaibar-cite" data-item-id="8">A low power 10 Gb/s serial link</span>');
      assert.include(html, '<span class="zaibar-cite" data-item-id="10">A 64-Gb/s PAM-4 transmitter</span>');
    });

    it('renders bracketed optional page/line slots and cross-doc page ranges', async function () {
      const html = await renderMarkdown(
        'See [cite:8:5[|Paper A]], [cite:8[:6][|Paper A]], [cite:8:p7-9|Paper A], [cite:8[:L3][|Paper A]], [cite:11[:L3][|Paper A]], and [cite:10[|Paper B]].'
      );

      assert.notInclude(html, '[cite:');
      assert.include(html, 'data-item-id="8" data-page="5"');
      assert.include(html, 'data-item-id="8" data-page="6"');
      assert.include(html, 'data-item-id="8" data-page="7" data-page-range="7-9"');
      assert.include(html, 'data-item-id="8" data-line="3"');
      assert.include(html, 'data-item-id="11" data-page="2"');
      assert.include(html, 'data-item-id="10"');
    });

    it('keeps surrounding brackets and code spans intact', async function () {
      const bracketed = await renderMarkdown('[see [cite:8|Paper A]]');
      assert.include(bracketed, '[see <span class="zaibar-cite" data-item-id="8">A low power 10 Gb/s serial link</span>]');

      const inlineCode = await renderMarkdown('`[cite:8[|Paper A]]`');
      assert.include(inlineCode, '<code>[cite:8[|Paper A]]</code>');
      assert.notInclude(inlineCode, 'zaibar-cite');
    });

    it('does not teach nested BNF brackets inside citation marker prompts', function () {
      for (const globalAssistant of [false, true]) {
        const prompt = getAgentInstructionsPrompt(globalAssistant);
        assert.notInclude(prompt, '[|');
        assert.notInclude(prompt, '[:');
        assert.include(prompt, '[cite:<itemId>|<title>]');
        assert.include(prompt, '[cite:<itemId>:L<line>|<title>]');
      }
    });
  });
});
