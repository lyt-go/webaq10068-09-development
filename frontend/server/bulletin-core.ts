/**
 * 现场简报交班 —— 服务端核心（零第三方依赖）。
 *
 * 职责：
 *  1. sanitizeBulletinHtml：把编辑稿 HTML 清洗成“审读交付版”。
 *     - <aside>、<script>、样式/批注类标记等“编辑私有块”连同其子树整体删除；
 *     - 只保留允许的排版标签 P / EM / STRONG / BR，属性全部剥离；
 *     - 其余未知标签解包（保留正文文字）。
 *     清洗在服务端完成，因此 <aside>只供编辑查看</aside> 之类内容根本不会进入
 *     阅览页接口的响应体，而不是靠页面 CSS 隐藏。
 *  2. BulletinStore：交班稿（不可变快照）与已读回执的 JSON 持久化。
 *  3. createBulletinApi：与框架无关的 Node HTTP 路由处理器，供 Vite 插件与
 *     backend/server.mjs 共用。
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

// ---------------------------------------------------------------------------
// 清洗
// ---------------------------------------------------------------------------

/** 允许交付给审读侧的排版标签（与前端 bulletin.js 的白名单保持一致）。 */
export const ALLOWED_TAGS = new Set(['p', 'em', 'strong', 'br']);

/** 这些元素即使没有任何 class，也按“整棵子树删除”处理。 */
const REMOVE_SUBTREE_TAGS = new Set([
  'aside',
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'link',
  'meta',
  'template',
  'noscript',
  'noembed',
  'noframes',
  'svg',
  'math',
  'title',
  'head',
  'body',
  'html',
]);

/** class / 属性命中即视为编辑批注或编辑私有标记，整棵子树删除。 */
const EDITOR_CLASS_PATTERN =
  /(^|[\s_-])(aside|annotation|annotations|annotated|annotation-note|editor-only|editor_only|editor-note|editor_notes|only-editor|editorial-note|internal-note|private-note|comment|comments|editor-comment|批注|编辑批注|编辑注记|仅供编辑|只供编辑|编辑查看)([\s_-]|$)/i;

const VOID_TAGS = new Set(['br', 'img', 'hr', 'input', 'meta', 'link', 'area', 'base', 'col', 'embed', 'source', 'track', 'wbr']);

export interface SanitizedBulletin {
  /** 仅含白名单标签的交付 HTML。 */
  html: string;
  /** 交付正文的纯文本。 */
  text: string;
  /** 交付版中的段落数（<p> 数量）。 */
  paragraphCount: number;
  firstParagraph: string;
  lastParagraph: string;
  /** 被整体移除的编辑私有块数量。 */
  removedEditorBlocks: number;
}

interface HtmlToken {
  kind: 'tag' | 'comment';
  start: number;
  end: number;
  raw: string;
  name?: string;
  closing?: boolean;
  selfClosing?: boolean;
  attrs?: Map<string, string>;
}

function parseAttributes(inner: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    const name = m[1].toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    attrs.set(name, value);
  }
  return attrs;
}

/** 把 HTML 切成注释 / 标签 token，标签结束符识别考虑引号内的 '>'。 */
function tokenizeHtml(html: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  const n = html.length;
  let i = 0;
  while (i < n) {
    if (html[i] !== '<') {
      i += 1;
      continue;
    }
    // 注释
    if (html.startsWith('!--', i + 1)) {
      const end = html.indexOf('-->', i + 4);
      const stop = end === -1 ? n : end + 3;
      tokens.push({ kind: 'comment', start: i, end: stop, raw: html.slice(i, stop) });
      i = stop;
      continue;
    }
    // CDATA
    if (html.startsWith('![CDATA[', i + 1)) {
      const end = html.indexOf(']]>', i + 9);
      const stop = end === -1 ? n : end + 3;
      tokens.push({ kind: 'comment', start: i, end: stop, raw: html.slice(i, stop) });
      i = stop;
      continue;
    }
    // 普通标签：扫描到未被引号包裹的 '>'
    let j = i + 1;
    let quote: '"' | "'" | null = null;
    while (j < n) {
      const ch = html[j];
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch as '"' | "'";
      } else if (ch === '>') {
        j += 1;
        break;
      }
      j += 1;
    }
    const raw = html.slice(i, j);
    const isClosing = raw.startsWith('</');
    const nameMatch = /^<\/?\s*([a-zA-Z][a-zA-Z0-9-]*)/.exec(raw);
    const name = nameMatch ? nameMatch[1].toLowerCase() : undefined;
    const selfClosing = /\/\s*>$/.test(raw);
    const inner = raw.replace(/^<\/?\s*[a-zA-Z][a-zA-Z0-9-]*/, '').replace(/\/?\s*>$/, '');
    tokens.push({
      kind: 'tag',
      start: i,
      end: j,
      raw,
      name,
      closing: isClosing,
      selfClosing,
      attrs: parseAttributes(inner),
    });
    i = j;
  }
  return tokens;
}

function isEditorOnlyOpen(name: string | undefined, attrs: Map<string, string> | undefined): boolean {
  if (!name) return false;
  if (REMOVE_SUBTREE_TAGS.has(name)) return true;
  if (attrs) {
    if (attrs.has('data-editor-only') || attrs.has('data-annotation') || attrs.has('data-annotations') || attrs.has('data-editor-note') || attrs.has('data-note')) {
      return true;
    }
    const cls = attrs.get('class') ?? '';
    if (cls && EDITOR_CLASS_PATTERN.test(cls)) return true;
    const id = attrs.get('id') ?? '';
    if (/^(aside|editor-only|annotation|comment|private-note)/i.test(id)) return true;
  }
  return false;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function plainTextFromHtml(html: string): string {
  const withBreaks = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/(?:div|li|h[1-6]|tr)>/gi, '\n');
  return decodeEntities(withBreaks.replace(/<[^>]*>/g, '')).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

function paragraphTexts(html: string): string[] {
  const out: string[] = [];
  const re = /<p>([\s\S]*?)<\/p>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const text = decodeEntities(m[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
    out.push(text);
  }
  return out;
}

/**
 * 清洗编辑稿。算法维护元素栈：一旦处于“编辑私有块”内，其中的文字与标签
 * 全部丢弃；块外只重建白名单标签，其余标签解包保留文字。
 */
export function sanitizeBulletinHtml(raw: unknown): SanitizedBulletin {
  const input = typeof raw === 'string' ? raw : String(raw ?? '');
  const tokens = tokenizeHtml(input);

  interface Frame {
    name: string;
    deleted: boolean;
  }
  const stack: Frame[] = [];
  let output = '';
  let cursor = 0;
  let removedEditorBlocks = 0;

  const insideDeleted = (): boolean => stack.some((f) => f.deleted);

  const appendText = (text: string) => {
    if (!insideDeleted()) output += text;
  };

  for (const tok of tokens) {
    appendText(input.slice(cursor, tok.start));
    cursor = tok.end;

    if (tok.kind === 'comment') {
      // 批注类 HTML 注释（如 <!-- 批注：… -->）一律不交付。
      continue;
    }

    const name = tok.name ?? '';
    if (tok.closing) {
      for (let k = stack.length - 1; k >= 0; k -= 1) {
        if (stack[k].name === name) {
          const frame = stack[k];
          stack.length = k;
          // 白名单元素的闭合标签需要重建；被删除块内的闭合标签不输出。
          if (!frame.deleted && ALLOWED_TAGS.has(name) && name !== 'br') {
            output += `</${name}>`;
          }
          break;
        }
      }
      continue;
    }

    const inheritedDeleted = insideDeleted();
    const editorBlock = !inheritedDeleted && isEditorOnlyOpen(name, tok.attrs);
    const deleted = inheritedDeleted || editorBlock;
    if (editorBlock) removedEditorBlocks += 1;

    const isVoid = VOID_TAGS.has(name);
    if (!tok.selfClosing && !isVoid) {
      stack.push({ name, deleted });
    }

    if (deleted) continue;

    if (ALLOWED_TAGS.has(name)) {
      if (name === 'br') {
        output += '<br>';
      } else {
        // 白名单标签：剥离全部属性后重建。
        output += `<${name}>`;
      }
    }
    // 非白名单标签（且非删除块）：解包，其子内容照常输出。
  }
  appendText(input.slice(cursor));

  // 规整 <br> 等可能出现的空白；不改变段落结构。
  const html = output.replace(/<br\s*>/g, '<br>');
  const paragraphs = paragraphTexts(html);
  const text = plainTextFromHtml(html);

  return {
    html,
    text,
    paragraphCount: paragraphs.length,
    firstParagraph: paragraphs[0] ?? '',
    lastParagraph: paragraphs.length > 1 ? paragraphs[paragraphs.length - 1] ?? '' : paragraphs[0] ?? '',
    removedEditorBlocks,
  };
}

// ---------------------------------------------------------------------------
// 领域类型与持久化
// ---------------------------------------------------------------------------

export interface BulletinAnnotation {
  id: string;
  text: string;
  createdAt: number;
}

export interface ReadReceipt {
  id: string;
  handoverId: string;
  /** 回执对应的交付正文哈希（= 接班人实际读到的那一版）。 */
  bodyHash: string;
  paragraphCount: number;
  /** 审读浏览器自生成的匿名标识（按浏览器配置隔离）。 */
  readerId: string | null;
  readAt: number;
  userAgent: string;
}

export interface Handover {
  id: string;
  /** 单调递增的交班序号。 */
  sequence: number;
  title: string;
  /** 编辑原稿（含 <aside>、批注标记）——仅编辑台接口可读。 */
  draftContent: string;
  /** 结构化批注——仅编辑台保存与展示。 */
  annotations: BulletinAnnotation[];
  /** 服务端清洗后的交付快照。 */
  bodyHtml: string;
  bodyText: string;
  bodyHash: string;
  paragraphCount: number;
  firstParagraph: string;
  lastParagraph: string;
  /** 若本次交班由更正后的第一份稿件重新发出，指向原交班 id。 */
  parentId: string | null;
  createdAt: number;
  receipts: ReadReceipt[];
}

interface StoreFile {
  version: 1;
  sequence: number;
  handovers: Handover[];
}

export interface CreateHandoverInput {
  title: string;
  content: string;
  annotations?: Array<{ text?: string } | string>;
  parentId?: string | null;
}

const ID_PREFIX = { handover: 'h_', receipt: 'r_' } as const;

function newId(prefix: string): string {
  return prefix + randomBytes(6).toString('hex');
}

export class BulletinStore {
  private readonly dataFile: string;
  private data: StoreFile;

  constructor(dataFile: string) {
    this.dataFile = dataFile;
    this.data = this.load();
  }

  private load(): StoreFile {
    try {
      if (existsSync(this.dataFile)) {
        const parsed = JSON.parse(readFileSync(this.dataFile, 'utf8')) as StoreFile;
        if (parsed && Array.isArray(parsed.handovers)) {
          return { version: 1, sequence: Number(parsed.sequence) || parsed.handovers.length, handovers: parsed.handovers };
        }
      }
    } catch (err) {
      // 数据文件损坏时不要阻断服务：备份后重建。
      const backup = this.dataFile + '.corrupt-' + Date.now();
      try {
        writeFileSync(backup, readFileSync(this.dataFile));
      } catch {
        /* ignore */
      }
      console.error('[bulletin] failed to load store, rebuilding:', err);
    }
    return { version: 1, sequence: 0, handovers: [] };
  }

  private persist(): void {
    mkdirSync(dirname(this.dataFile), { recursive: true });
    const tmp = this.dataFile + '.tmp';
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    renameSync(tmp, this.dataFile);
  }

  reset(): void {
    this.data = { version: 1, sequence: 0, handovers: [] };
    this.persist();
  }

  listHandovers(): Handover[] {
    return [...this.data.handovers].sort((a, b) => b.sequence - a.sequence);
  }

  getHandover(id: string): Handover | undefined {
    return this.data.handovers.find((h) => h.id === id);
  }

  getReceipt(receiptId: string): { receipt: ReadReceipt; handover: Handover } | undefined {
    for (const handover of this.data.handovers) {
      const receipt = handover.receipts.find((r) => r.id === receiptId);
      if (receipt) return { receipt, handover };
    }
    return undefined;
  }

  createHandover(input: CreateHandoverInput): Handover {
    const title = (input.title ?? '').toString().trim() || '北岭步道';
    const content = typeof input.content === 'string' ? input.content : '';
    const clean = sanitizeBulletinHtml(content);
    if (clean.html.trim() === '' || clean.paragraphCount === 0) {
      throw new BulletinValidationError('没有可交班的正文段落：原稿中的内容均为编辑私有标记或批注，不能作为交班正文交付。');
    }

    const annotations: BulletinAnnotation[] = Array.isArray(input.annotations)
      ? input.annotations
          .map((a) => (typeof a === 'string' ? { text: a } : { text: a?.text ?? '' }))
          .map((a) => a.text.trim())
          .filter((t) => t.length > 0)
          .slice(0, 200)
          .map((text) => ({ id: newId('an_'), text: text.slice(0, 2000), createdAt: Date.now() }))
      : [];

    this.data.sequence += 1;
    const now = Date.now();
    const handover: Handover = {
      id: newId(ID_PREFIX.handover),
      sequence: this.data.sequence,
      title: title.slice(0, 200),
      draftContent: content,
      annotations,
      bodyHtml: clean.html,
      bodyText: clean.text,
      bodyHash: createHash('sha256').update(clean.html, 'utf8').digest('hex'),
      paragraphCount: clean.paragraphCount,
      firstParagraph: clean.firstParagraph.slice(0, 300),
      lastParagraph: clean.lastParagraph.slice(0, 300),
      parentId: input.parentId ? String(input.parentId) : null,
      createdAt: now,
      receipts: [],
    };
    this.data.handovers.push(handover);
    this.persist();
    return handover;
  }

  addReceipt(handoverId: string, opts: { readerId?: string | null; userAgent?: string }): { receipt: ReadReceipt; created: boolean } {
    const handover = this.getHandover(handoverId);
    if (!handover) throw new BulletinNotFoundError('交班不存在或链接有误');

    const readerId = opts.readerId ? String(opts.readerId).slice(0, 128) : null;
    if (readerId) {
      const existing = handover.receipts.find((r) => r.readerId === readerId);
      if (existing) return { receipt: existing, created: false };
    }

    const receipt: ReadReceipt = {
      id: newId(ID_PREFIX.receipt),
      handoverId: handover.id,
      bodyHash: handover.bodyHash,
      paragraphCount: handover.paragraphCount,
      readerId,
      readAt: Date.now(),
      userAgent: (opts.userAgent ?? '').slice(0, 300),
    };
    handover.receipts.push(receipt);
    this.persist();
    return { receipt, created: true };
  }
}

export class BulletinValidationError extends Error {}
export class BulletinNotFoundError extends Error {}

// ---------------------------------------------------------------------------
// HTTP 路由
// ---------------------------------------------------------------------------

const MAX_BODY_BYTES = 16 * 1024 * 1024;

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BulletinValidationError('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>);
      } catch {
        reject(new BulletinValidationError('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function summarizeHandover(h: Handover) {
  const latest = h.receipts.length > 0 ? h.receipts[h.receipts.length - 1] : null;
  return {
    id: h.id,
    sequence: h.sequence,
    title: h.title,
    createdAt: h.createdAt,
    parentId: h.parentId,
    paragraphCount: h.paragraphCount,
    bodyHash: h.bodyHash,
    firstParagraph: h.firstParagraph,
    lastParagraph: h.lastParagraph,
    annotationCount: h.annotations.length,
    editorBlocksRemoved: undefined,
    receiptCount: h.receipts.length,
    read: latest !== null,
    latestReceipt: latest
      ? { id: latest.id, readAt: latest.readAt, readerId: latest.readerId, bodyHash: latest.bodyHash }
      : null,
    receipts: h.receipts.map((r) => ({
      id: r.id,
      readAt: r.readAt,
      readerId: r.readerId,
      bodyHash: r.bodyHash,
      paragraphCount: r.paragraphCount,
    })),
  };
}

/** 审读侧投影：只含允许交付的字段，绝不包含原稿 / 批注 / aside 原始内容。 */
function readerProjection(h: Handover, readerId: string | null) {
  const mine = readerId ? h.receipts.find((r) => r.readerId === readerId) : undefined;
  return {
    id: h.id,
    sequence: h.sequence,
    title: h.title,
    bodyHtml: h.bodyHtml,
    bodyText: h.bodyText,
    bodyHash: h.bodyHash,
    paragraphCount: h.paragraphCount,
    firstParagraph: h.firstParagraph,
    lastParagraph: h.lastParagraph,
    createdAt: h.createdAt,
    shareUrl: `/reader.html?h=${h.id}`,
    myReceipt: mine ? { id: mine.id, readAt: mine.readAt } : null,
  };
}

export interface BulletinApi {
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  store: BulletinStore;
}

export function createBulletinApi(options: { dataFile: string }): BulletinApi {
  const store = new BulletinStore(options.dataFile);

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      const url = new URL(req.url ?? '/', 'http://bulletin.local');
      const pathname = url.pathname;
      const method = (req.method ?? 'GET').toUpperCase();
      const host = req.headers.host ?? '127.0.0.1:5173';
      const userAgent = Array.isArray(req.headers['user-agent']) ? req.headers['user-agent'].join(' ') : req.headers['user-agent'] ?? '';

      // 健康检查
      if (method === 'GET' && pathname === '/api/bulletin/health') {
        sendJson(res, 200, { ok: true, service: 'field-bulletin' });
        return;
      }

      // 编辑台：交班列表（摘要，不含正文大字段）
      if (method === 'GET' && pathname === '/api/bulletin/desk/handovers') {
        sendJson(res, 200, { handovers: store.listHandovers().map(summarizeHandover) });
        return;
      }

      // 编辑台：清空全部交班记录（验收 / 重跑场景用）
      if (method === 'POST' && pathname === '/api/bulletin/desk/reset') {
        store.reset();
        sendJson(res, 200, { ok: true });
        return;
      }

      // 编辑台：按回执查询“关联的实读正文”
      const receiptMatch = /^\/api\/bulletin\/desk\/receipts\/([A-Za-z0-9_]+)$/.exec(pathname);
      if (method === 'GET' && receiptMatch) {
        const found = store.getReceipt(receiptMatch[1]);
        if (!found) {
          sendJson(res, 404, { error: 'receipt_not_found', message: '查不到该回执' });
          return;
        }
        const { receipt, handover } = found;
        sendJson(res, 200, {
          receipt: {
            id: receipt.id,
            handoverId: receipt.handoverId,
            readAt: receipt.readAt,
            readerId: receipt.readerId,
            userAgent: receipt.userAgent,
            bodyHash: receipt.bodyHash,
            paragraphCount: receipt.paragraphCount,
          },
          handover: {
            id: handover.id,
            sequence: handover.sequence,
            title: handover.title,
            createdAt: handover.createdAt,
            // 回执关联的、接班人实际读到的那一版交付正文快照
            bodyHtml: handover.bodyHtml,
            bodyText: handover.bodyText,
            bodyHash: handover.bodyHash,
            paragraphCount: handover.paragraphCount,
            firstParagraph: handover.firstParagraph,
            lastParagraph: handover.lastParagraph,
          },
        });
        return;
      }

      // 编辑台：单次交班完整记录（含编辑原稿与批注，仅编辑台使用）
      const deskHandoverMatch = /^\/api\/bulletin\/desk\/handovers\/([A-Za-z0-9_]+)$/.exec(pathname);
      if (method === 'GET' && deskHandoverMatch) {
        const h = store.getHandover(deskHandoverMatch[1]);
        if (!h) {
          sendJson(res, 404, { error: 'handover_not_found' });
          return;
        }
        sendJson(res, 200, { handover: h });
        return;
      }

      // 编辑台：分享 / 核对并生成一次交班快照
      if (method === 'POST' && pathname === '/api/bulletin/handovers') {
        const body = await readJsonBody(req);
        const handover = store.createHandover({
          title: typeof body.title === 'string' ? body.title : '',
          content: typeof body.content === 'string' ? body.content : '',
          annotations: Array.isArray(body.annotations) ? (body.annotations as Array<{ text?: string } | string>) : [],
          parentId: typeof body.parentId === 'string' ? body.parentId : null,
        });
        sendJson(res, 201, {
          handover: summarizeHandover(handover),
          url: `/reader.html?h=${handover.id}`,
          absoluteUrl: `http://${host}/reader.html?h=${handover.id}`,
        });
        return;
      }

      // 审读侧：读取某次交班的实际交付资料（服务端已清洗）
      const readMatch = /^\/api\/bulletin\/read\/([A-Za-z0-9_]+)$/.exec(pathname);
      if (method === 'GET' && readMatch) {
        const h = store.getHandover(readMatch[1]);
        if (!h) {
          sendJson(res, 404, { error: 'handover_not_found', message: '交班链接无效或该交班不存在' });
          return;
        }
        const readerId = url.searchParams.get('readerId');
        sendJson(res, 200, readerProjection(h, readerId));
        return;
      }

      // 审读侧：提交已读回执
      const receiptPostMatch = /^\/api\/bulletin\/read\/([A-Za-z0-9_]+)\/receipts$/.exec(pathname);
      if (method === 'POST' && receiptPostMatch) {
        const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
        const readerId = typeof body.readerId === 'string' ? body.readerId : url.searchParams.get('readerId');
        try {
          const { receipt, created } = store.addReceipt(receiptPostMatch[1], { readerId, userAgent });
          sendJson(res, created ? 201 : 200, {
            created,
            receipt: {
              id: receipt.id,
              handoverId: receipt.handoverId,
              bodyHash: receipt.bodyHash,
              paragraphCount: receipt.paragraphCount,
              readAt: receipt.readAt,
            },
          });
        } catch (err) {
          if (err instanceof BulletinNotFoundError) sendJson(res, 404, { error: 'handover_not_found', message: err.message });
          else throw err;
        }
        return;
      }

      sendJson(res, 404, { error: 'unknown_api_route', path: pathname });
    } catch (err) {
      if (err instanceof BulletinValidationError) {
        sendJson(res, 400, { error: 'validation_error', message: err.message });
        return;
      }
      console.error('[bulletin-api]', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error' });
      else res.end();
    }
  };

  return { handle, store };
}
