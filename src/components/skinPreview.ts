import { getChatUI, ownChatView } from './chatRuntime';
import { ChatBox, finishChatMessage, disposeChatMessage } from './chatBox';
import { ToolCallBox } from './toolCallBox';
import { renderMarkdown } from '../utils/markdown';
import { attachMarkdownHandlers } from '../modules/chatUI';

/** Fixed, local-only conversation used to inspect development skins. */
const PREVIEW_ANSWER = `# 长距离依赖与注意力

Transformer 使用**自注意力**让序列中任意两个位置直接交换信息；它仍然需要位置编码，才能区分词的顺序。[cite:p2]

## 文字与段落

这是*斜体*、**粗体**、***粗斜体***、~~删除线~~、\`行内代码\`、[普通链接](https://example.org)和自动链接 https://example.org。这里有一个换行，
下一行继续说明；H<sub>2</sub>O 展示下标。内联公式 $\\mathrm{Attention}(Q,K,V)$ 应保持清晰。

> 引用：RNN 必须沿时间步传递状态；注意力机制可以直接计算两个位置间的关联。
>
> 第二段用于检查较长引用的背景、边框和文字对比度。

### 列表与任务

- 无序列表第一项
  - 嵌套列表，检查缩进与行距
- 无序列表第二项

1. 有序列表第一项
2. 有序列表第二项

- [x] 已阅读论文
- [ ] 对比不同序列长度

#### 引用与表格

文献定位标记 [cite:p2-3] 和上面的独立引用，分别展示行内及正文中的引用样式。

| 结构 | 信息路径 | 并行性 |
| :--- | ---: | :---: |
| RNN | 随距离增长 | 低 |
| 自注意力 | 直接连接 | 高 |

##### 代码

\`\`\`python
scores = query @ key.T / math.sqrt(dim)
weights = softmax(scores, axis=-1)
context = weights @ value
\`\`\`

###### 公式与媒体

$$
\\operatorname{Attention}(Q,K,V)=\\operatorname{softmax}\\left(\\frac{QK^T}{\\sqrt{d_k}}\\right)V
$$

![插件图标](chrome://zaibar/content/icons/favicon.svg)

---

**结论：**单层注意力中的信息传递路径很短，但计算和内存开销仍随序列长度变化。`;

export function createSkinPreview(doc: Document): HTMLElement {
  const container = doc.createElement('div');
  container.classList.add('zaibar-skin-preview', 'message-container');
  container.setAttribute('aria-label', '皮肤预览');

  const user = ChatBox({
    doc,
    isUser: true,
    message: { text: 'Transformer 为什么不需要循环结构？请结合论文解释它处理长距离依赖的优势，并给我一个直观例子。' },
  });
  const tool = ToolCallBox({
    doc,
    toolName: 'search_papers',
    summary: '已完成 · 找到 3 篇相关文献',
    details: 'Attention Is All You Need (2017)\n相关文献 2 篇\n页码与引用信息已读取',
    isExpanded: true,
  });

  const assistant = ChatBox({ doc, response: 'saved' });
  const content = assistant.querySelector<HTMLElement>('.chat-message-content')!;
  assistant.dataset.markdown = PREVIEW_ANSWER;
  finishChatMessage(assistant);
  void renderMarkdown(PREVIEW_ANSWER).then((html) => {
    if (!container.isConnected) return;
    content.innerHTML = html;
    attachMarkdownHandlers(content);
  });

  const shortUser = ChatBox({ doc, isUser: true, message: { text: '再简短总结一下。' } });
  const messages = [user, tool, assistant, shortUser];
  const destroy = getChatUI(doc).mountSkinPreview(container, messages);
  ownChatView(container, () => {
    for (const message of messages) disposeChatMessage(message);
    destroy();
  });
  return container;
}
