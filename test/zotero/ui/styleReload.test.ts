import { assert } from 'chai';
import { refreshStyles } from '../../../src/runtime/styleReload';
import { uiContentUrl } from '../../../src/utils/contentUrl';

describe('live CSS replacement', function () {
  it('keeps chat nodes, draft selection, scroll positions and cascade order across repeated swaps', async function () {
    const doc = Zotero.getMainWindow().document;
    const html = (tag: string) => doc.createElementNS('http://www.w3.org/1999/xhtml', tag) as HTMLElement;
    const host = html('div');
    host.style.cssText = 'position:fixed;top:0;left:0;width:240px;';
    doc.documentElement.append(host);
    try {
      const root = host.attachShadow({ mode: 'open' });
      const link = html('link') as HTMLLinkElement;
      link.rel = 'stylesheet';
      link.href = uiContentUrl + 'scripts/ui.css';
      const untouched = html('link') as HTMLLinkElement;
      untouched.rel = 'stylesheet';
      untouched.href = uiContentUrl + 'styles/skins.css';
      const input = html('textarea') as HTMLTextAreaElement;
      const messages = html('div');
      messages.className = 'message-container';
      messages.style.cssText = 'display:block;height:80px;overflow:auto;';
      const turn = html('div');
      turn.style.height = '900px';
      turn.textContent = 'A conversation in progress';
      messages.append(turn);
      root.append(link, untouched, messages, input);
      input.value = 'unsent draft';
      input.setSelectionRange(2, 6);
      messages.scrollTop = 175;
      for (const version of ['one', 'two']) {
        const url = link.href + '?zaibar-css=' + version;
        await refreshStyles([root], new Map([[link.href, url]]));
        assert.equal(root.querySelector('link')!.href, url);
        assert.equal(root.querySelectorAll('link').length, 2);
        assert.equal(root.querySelectorAll('link')[1], untouched);
        assert.equal(root.querySelector('textarea'), input);
        assert.equal(input.value, 'unsent draft');
        assert.deepEqual([input.selectionStart, input.selectionEnd], [2, 6]);
        assert.equal(messages.firstElementChild, turn);
        assert.equal(messages.scrollTop, 175);
      }
      messages.scrollTop = messages.scrollHeight;
      await refreshStyles([root], new Map([[link.href, link.href + '?zaibar-css=bottom']]));
      assert.closeTo(messages.scrollHeight - messages.clientHeight - messages.scrollTop, 0, 1);
    } finally {
      host.remove();
    }
  });
});
