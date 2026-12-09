// 简报正文渲染。
//
// 两种渲染口径：
//  - renderDraft：编辑台“原稿预览”。保留允许的排版标签 P / EM / STRONG / BR，
//    其余标签解包、文字保留，因此编辑自己能看到 <aside> 里的私有内容与批注文字。
//  - renderBulletin（审读口径）：在白名单之外，对 <aside>、批注标记等
//    “编辑私有块”连同子树整体丢弃，作为最后一道浏览器侧防线。
//    注意：真正的交班交付在服务端 bulletin-core.sanitizeBulletinHtml 已完成清洗，
//    审读接口的响应体里根本不会出现这些内容。

const ALLOWED = new Set(['P', 'EM', 'STRONG', 'BR']);

const EDITOR_ONLY_TAGS = new Set([
  'ASIDE', 'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'TEMPLATE',
  'NOSCRIPT', 'SVG', 'MATH', 'LINK', 'META',
]);

const EDITOR_CLASS_RE = /(annotation|annotations|editor-only|editor_only|editor-note|only-editor|editorial-note|internal-note|private-note|comment|comments|批注|编辑批注|编辑注记|仅供编辑|只供编辑|编辑查看)/i;

function isEditorOnlyElement(element) {
  if (EDITOR_ONLY_TAGS.has(element.nodeName)) return true;
  const cls = element.getAttribute('class') ?? '';
  if (cls && EDITOR_CLASS_RE.test(cls)) return true;
  if (
    element.hasAttribute('data-editor-only') ||
    element.hasAttribute('data-annotation') ||
    element.hasAttribute('data-annotations') ||
    element.hasAttribute('data-editor-note')
  ) {
    return true;
  }
  const id = element.getAttribute('id') ?? '';
  return /^(aside|editor-only|annotation|comment|private-note)/i.test(id);
}

function copyContent(node, stripEditorOnly) {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(node.data ?? '');
  }
  if (node.nodeType === Node.COMMENT_NODE) {
    // HTML 注释（含批注注释）不渲染。
    return document.createDocumentFragment();
  }
  if (node.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
    // <template>.content 根节点：继续递归其子节点。
    const root = document.createDocumentFragment();
    for (const child of Array.from(node.childNodes)) {
      root.append(copyContent(child, stripEditorOnly));
    }
    return root;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return document.createDocumentFragment();
  }

  if (stripEditorOnly && isEditorOnlyElement(node)) {
    // 编辑私有块：整棵子树丢弃，而不是只藏掉样式。
    return document.createDocumentFragment();
  }

  const result = ALLOWED.has(node.nodeName)
    ? document.createElement(node.nodeName.toLowerCase())
    : document.createDocumentFragment();

  for (const child of Array.from(node.childNodes)) {
    result.append(copyContent(child, stripEditorOnly));
  }
  return result;
}

function render(article, text, stripEditorOnly) {
  const input = document.createElement('template');
  input.innerHTML = String(text ?? '');
  article.replaceChildren(copyContent(input.content, stripEditorOnly));
}

/** 审读侧渲染：白名单排版 + 编辑私有块整树剔除。 */
export function renderBulletin(article, text) {
  render(article, text, true);
}

/** 编辑台原稿预览：白名单排版，其余内容（含 aside / 批注文字）照常可见。 */
export function renderDraft(article, text) {
  render(article, text, false);
}
