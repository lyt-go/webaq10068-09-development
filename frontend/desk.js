import { renderBulletin, renderDraft } from './bulletin.js';

const $ = (sel, root = document) => root.querySelector(sel);

const LS_DRAFT = 'field-bulletin';
const LS_TITLE = 'field-bulletin-title';
const LS_ANNOTATIONS = 'field-bulletin-annotations';

const DEFAULT_TITLE = '北岭步道';
const DEFAULT_DRAFT =
  '<p>北岭步道今日全线开放，晨间巡护已完成。</p>' +
  '<p>第一观景台至三号岔口路段清扫完毕，扶手牢固。</p>' +
  '<p>提醒接班同事留意午后阵雨，溪桥段注意防滑。</p>';

const titleInput = $('#title');
const draftInput = $('#draft');
const published = $('#published');
const saveState = $('#save-state');
const toastEl = $('#toast');

let toastTimer = null;
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('error', isError);
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function shortId(id, n = 10) {
  return id && id.length > n + 2 ? id.slice(0, n + 2) + '…' : id;
}

function makeId(prefix) {
  if (globalThis.crypto?.randomUUID) return prefix + crypto.randomUUID().replace(/-/g, '').slice(0, 12);
  return prefix + Date.now().toString(16) + Math.random().toString(16).slice(2, 10);
}

// ---------------------------------------------------------------------------
// 本地草稿（同浏览器保存 / 跨标签页同步）
// ---------------------------------------------------------------------------

titleInput.value = localStorage.getItem(LS_TITLE) ?? DEFAULT_TITLE;
draftInput.value = localStorage.getItem(LS_DRAFT) ?? DEFAULT_DRAFT;

let annotations = loadAnnotations();

function loadAnnotations() {
  try {
    const raw = localStorage.getItem(LS_ANNOTATIONS);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((a) => a && typeof a.text === 'string').map((a) => ({ id: a.id || makeId('an_'), text: a.text, createdAt: a.createdAt || Date.now() }))
      : [];
  } catch {
    return [];
  }
}

function persistLocalDraft() {
  localStorage.setItem(LS_TITLE, titleInput.value);
  localStorage.setItem(LS_DRAFT, draftInput.value);
  localStorage.setItem(LS_ANNOTATIONS, JSON.stringify(annotations));
}

function refreshDraftPreview() {
  renderDraft(published, draftInput.value);
}

refreshDraftPreview();

draftInput.addEventListener('input', () => {
  persistLocalDraft();
  refreshDraftPreview();
  saveState.textContent = '草稿已自动暂存到本浏览器';
});
titleInput.addEventListener('input', persistLocalDraft);

$('#save').addEventListener('click', () => {
  persistLocalDraft();
  refreshDraftPreview();
  saveState.textContent = `已于 ${formatTime(Date.now())} 保存`;
  toast('简报草稿已保存在本浏览器');
});

// 另一个已打开的编辑台标签页保存时，本页同步正文（修复“旧标签停在初始简报”）。
window.addEventListener('storage', (event) => {
  if (event.key === LS_DRAFT && event.newValue !== null && document.activeElement !== draftInput) {
    draftInput.value = event.newValue;
    refreshDraftPreview();
  }
  if (event.key === LS_TITLE && event.newValue !== null && document.activeElement !== titleInput) {
    titleInput.value = event.newValue;
  }
  if (event.key === LS_ANNOTATIONS) {
    annotations = loadAnnotations();
    renderAnnotations();
  }
});

// ---------------------------------------------------------------------------
// 批注（结构化，仅编辑台）
// ---------------------------------------------------------------------------

const annotationList = $('#annotation-list');
const annotationForm = $('#annotation-form');
const annotationInput = $('#annotation-input');

function renderAnnotations() {
  annotationList.replaceChildren();
  if (annotations.length === 0) {
    const li = document.createElement('li');
    li.style.background = 'transparent';
    li.style.border = 'none';
    li.style.padding = '0';
    li.className = 'muted';
    li.textContent = '暂无批注。批注只保存在编辑台，交班时不会发送给审读侧。';
    annotationList.append(li);
    return;
  }
  for (const anno of annotations) {
    const li = document.createElement('li');
    const text = document.createElement('span');
    text.className = 'anno-text';
    const meta = document.createElement('span');
    meta.className = 'anno-meta';
    meta.textContent = formatTime(anno.createdAt);
    text.append(meta, document.createTextNode(anno.text));
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn small danger';
    del.textContent = '删除';
    del.addEventListener('click', () => {
      annotations = annotations.filter((a) => a.id !== anno.id);
      persistLocalDraft();
      renderAnnotations();
    });
    li.append(text, del);
    annotationList.append(li);
  }
}

annotationForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const text = annotationInput.value.trim();
  if (!text) return;
  annotations.unshift({ id: makeId('an_'), text, createdAt: Date.now() });
  annotationInput.value = '';
  persistLocalDraft();
  renderAnnotations();
  toast('批注已留在编辑台');
});

renderAnnotations();

// ---------------------------------------------------------------------------
// API 封装
// ---------------------------------------------------------------------------

async function apiJson(path, options) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    /* 非 JSON 响应 */
  }
  if (!res.ok) {
    const message = payload?.message || payload?.error || `请求失败（HTTP ${res.status}）`;
    throw new Error(message);
  }
  return payload;
}

// ---------------------------------------------------------------------------
// 分享交班
// ---------------------------------------------------------------------------

const shareBtn = $('#share');

shareBtn.addEventListener('click', async () => {
  const title = titleInput.value.trim();
  const content = draftInput.value;
  if (!title) {
    toast('请先填写简报标题', true);
    titleInput.focus();
    return;
  }
  if (!content.trim()) {
    toast('简报正文为空，无法交班', true);
    draftInput.focus();
    return;
  }

  shareBtn.disabled = true;
  const originalText = shareBtn.textContent;
  shareBtn.textContent = '正在核对并生成交班快照…';
  try {
    persistLocalDraft();
    const result = await apiJson('/api/bulletin/handovers', {
      method: 'POST',
      body: JSON.stringify({
        title,
        content,
        annotations: annotations.map((a) => a.text),
      }),
    });
    toast(`已生成交班链接：${result.handover.id}`);
    await refreshHandovers({ highlightId: result.handover.id });
    const card = handoverList.querySelector(`[data-handover-id="${result.handover.id}"]`);
    card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    toast(err.message || '交班失败', true);
  } finally {
    shareBtn.disabled = false;
    shareBtn.textContent = originalText;
  }
});

// ---------------------------------------------------------------------------
// 交班记录列表
// ---------------------------------------------------------------------------

const handoverList = $('#handover-list');
const listUpdated = $('#list-updated');
let handovers = [];
const detailCache = new Map(); // id -> { delivery: string, raw: Handover }
let signature = '';

function statusBadge(h) {
  if (h.read) {
    return `<span class="badge read"><span class="dot"></span>已读 · 回执 ${escapeHtml(shortId(h.latestReceipt?.id, 8))}</span>`;
  }
  return `<span class="badge unread"><span class="dot"></span>未读</span>`;
}

function receiptItems(h) {
  if (!h.receipts || h.receipts.length === 0) return '';
  const items = h.receipts
    .map(
      (r) => `
      <li>
        <span class="rid">${escapeHtml(r.id)}</span>
        <span>已于 ${escapeHtml(formatTime(r.readAt))} 提交已读</span>
        ${r.readerId ? `<span class="muted">读者 ${escapeHtml(shortId(r.readerId, 6))}</span>` : ''}
        <button type="button" class="btn small" data-action="receipt-detail" data-receipt-id="${escapeHtml(r.id)}">查询关联实读正文</button>
      </li>`,
    )
    .join('');
  return `<ul class="receipt-list">${items}</ul>`;
}

function cardTemplate(h) {
  const url = `/reader.html?h=${h.id}`;
  const absolute = `${location.origin}${url}`;
  return `
  <article class="handover-card ${h.read ? 'is-read' : 'is-unread'}" data-handover-id="${escapeHtml(h.id)}">
    <div class="card-head">
      <h3>${escapeHtml(h.title)}</h3>
      ${statusBadge(h)}
      <span class="muted">交班 #${h.sequence}</span>
    </div>
    <dl class="card-meta">
      <div><dt>交班编号</dt><dd>${escapeHtml(h.id)}</dd></div>
      <div><dt>分享时间</dt><dd class="plain">${escapeHtml(formatTime(h.createdAt))}</dd></div>
      <div><dt>正文段落</dt><dd>${h.paragraphCount}</dd></div>
      <div><dt>交付正文哈希</dt><dd title="${escapeHtml(h.bodyHash)}">${escapeHtml(shortId(h.bodyHash, 12))}</dd></div>
      <div><dt>篇首</dt><dd class="plain" style="font-family:inherit">${escapeHtml(h.firstParagraph.slice(0, 48) || '—')}</dd></div>
      <div><dt>篇末</dt><dd class="plain" style="font-family:inherit">${escapeHtml(h.lastParagraph.slice(0, 48) || '—')}</dd></div>
    </dl>
    <div class="link-row">
      <a class="reader-link" href="${escapeHtml(url)}" target="_blank" rel="noopener" data-action="open-reader">🔗 打开阅览页（接班人）</a>
      <input class="reader-url" type="text" readonly value="${escapeHtml(absolute)}" aria-label="交班阅览链接" />
      <button type="button" class="btn small" data-action="copy-link">复制链接</button>
    </div>
    <div class="card-actions">
      <button type="button" class="btn small" data-action="view-delivery">查看审读交付正文</button>
      <button type="button" class="btn small" data-action="view-draft">查看编辑原稿与批注（编辑台）</button>
    </div>
    ${receiptItems(h)}
    <div class="detail-panel" data-detail hidden></div>
  </article>`;
}

function renderHandoverList(highlightId) {
  if (handovers.length === 0) {
    handoverList.innerHTML = `<div class="empty-state">还没有交班记录。在上方填写并核对简报后，点击“核对并生成交班链接”。</div>`;
    return;
  }
  handoverList.innerHTML = handovers.map(cardTemplate).join('');
  if (highlightId) {
    const card = handoverList.querySelector(`[data-handover-id="${highlightId}"]`);
    card?.classList.add('just-created');
  }
}

async function refreshHandovers({ highlightId, force = false } = {}) {
  try {
    const data = await apiJson('/api/bulletin/desk/handovers');
    handovers = data.handovers || [];
    const sig = handovers
      .map((h) => `${h.id}:${h.receipts.map((r) => `${r.id}@${r.readAt}`).join('|')}`)
      .join(';;');
    if (force || sig !== signature || highlightId) {
      signature = sig;
      renderHandoverList(highlightId);
      // 恢复已展开的详情
      for (const h of handovers) {
        const cached = detailCache.get(h.id);
        if (cached?.openMode) await renderCardDetail(h.id, cached.openMode, true);
      }
    }
    listUpdated.textContent = `上次刷新 ${formatTime(Date.now())} · 每 5 秒自动刷新`;
  } catch (err) {
    listUpdated.textContent = `刷新失败：${err.message}`;
  }
}

async function fetchHandoverDetail(id) {
  const cached = detailCache.get(id);
  if (cached?.full) return cached.full;
  const data = await apiJson(`/api/bulletin/desk/handovers/${encodeURIComponent(id)}`);
  const entry = detailCache.get(id) || { openMode: null };
  entry.full = data.handover;
  detailCache.set(id, entry);
  return data.handover;
}

async function renderCardDetail(id, mode, keepOpen = false) {
  const card = handoverList.querySelector(`[data-handover-id="${CSS.escape(id)}"]`);
  const panel = card?.querySelector('[data-detail]');
  if (!card || !panel) return;
  const entry = detailCache.get(id) || {};

  if (!keepOpen && entry.openMode === mode && !panel.hidden) {
    panel.hidden = true;
    entry.openMode = null;
    detailCache.set(id, entry);
    return;
  }

  panel.hidden = false;
  panel.innerHTML = `<div class="muted">正在加载…</div>`;
  const h = await fetchHandoverDetail(id);
  entry.openMode = mode;
  detailCache.set(id, entry);

  const tabs = `
    <div class="detail-tabs">
      <button type="button" class="btn small ${mode === 'delivery' ? 'active' : ''}" data-tab="delivery">审读交付版（接口实际发出）</button>
      <button type="button" class="btn small ${mode === 'draft' ? 'active' : ''}" data-tab="draft">编辑原稿 + 批注（仅编辑台）</button>
    </div>`;

  if (mode === 'delivery') {
    panel.innerHTML = `${tabs}<div class="detail-body"><div class="bulletin-body" data-delivery-body></div></div>`;
    renderBulletin(panel.querySelector('[data-delivery-body]'), h.bodyHtml);
  } else {
    const annoHtml = (h.annotations || [])
      .map((a) => `<div class="anno-item">📝 ${escapeHtml(a.text)}</div>`)
      .join('') || '<p class="muted">本次交班没有结构化批注。</p>';
    panel.innerHTML = `${tabs}
      <div class="detail-body raw">
        <p class="preview-title">编辑原稿（服务端保存，审读接口不返回）</p>
        <pre class="raw-html">${escapeHtml(h.draftContent)}</pre>
        <div class="anno-block"><p class="preview-title">结构化批注（${h.annotations.length}）</p>${annoHtml}</div>
      </div>`;
  }
}

// 事件委托：复制链接 / 展开详情 / 回执查询
handoverList.addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-action]');
  if (!btn) return;
  const card = btn.closest('.handover-card');
  const id = card?.dataset.handoverId;
  const action = btn.dataset.action;

  if (action === 'copy-link') {
    const input = card.querySelector('.reader-url');
    try {
      await navigator.clipboard.writeText(input.value);
      toast('交班阅览链接已复制');
    } catch {
      input.select();
      document.execCommand('copy');
      toast('链接已选中，请按 Ctrl/Cmd+C 复制');
    }
    return;
  }

  if (action === 'view-delivery' && id) {
    await renderCardDetail(id, 'delivery');
    return;
  }
  if (action === 'view-draft' && id) {
    await renderCardDetail(id, 'draft');
    return;
  }
  if (action === 'receipt-detail') {
    await lookupReceipt(btn.dataset.receiptId);
    document.getElementById('receipt-query-form').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
});

// 详情面板内的 tab 切换
handoverList.addEventListener('click', async (event) => {
  const tab = event.target.closest('button[data-tab]');
  if (!tab) return;
  const panel = tab.closest('[data-detail]');
  const card = tab.closest('.handover-card');
  const id = card?.dataset.handoverId;
  if (id) await renderCardDetail(id, tab.dataset.tab);
});

$('#refresh-list').addEventListener('click', () => refreshHandovers({ force: true }));

$('#reset-all').addEventListener('click', async () => {
  if (!confirm('确定清空全部交班记录与回执？此操作只影响本机服务端数据，用于重新验收。')) return;
  await apiJson('/api/bulletin/desk/reset', { method: 'POST' });
  detailCache.clear();
  signature = '';
  $('#receipt-result').hidden = true;
  $('#receipt-result').replaceChildren();
  await refreshHandovers({ force: true });
  toast('已清空全部交班记录');
});

// ---------------------------------------------------------------------------
// 回执查询：回执 -> 关联的实读正文
// ---------------------------------------------------------------------------

const receiptForm = $('#receipt-query-form');
const receiptIdInput = $('#receipt-id');
const receiptResult = $('#receipt-result');

async function lookupReceipt(receiptId) {
  const rid = (receiptId || receiptIdInput.value).trim();
  if (!rid) {
    toast('请输入回执编号', true);
    return;
  }
  receiptResult.hidden = false;
  receiptResult.innerHTML = `<div class="muted">正在查询回执 ${escapeHtml(rid)} …</div>`;
  try {
    const data = await apiJson(`/api/bulletin/desk/receipts/${encodeURIComponent(rid)}`);
    const { receipt, handover } = data;
    receiptResult.innerHTML = `
      <div class="result-head">
        <h3>回执关联的实读正文</h3>
        <span class="badge read"><span class="dot"></span>已读</span>
      </div>
      <dl class="kv-grid">
        <div><div class="k">回执编号</div><div class="v">${escapeHtml(receipt.id)}</div></div>
        <div><div class="k">所属交班</div><div class="v">${escapeHtml(handover.id)} · ${escapeHtml(handover.title)}</div></div>
        <div><div class="k">提交时间</div><div class="v" style="font-family:inherit">${escapeHtml(formatTime(receipt.readAt))}</div></div>
        <div><div class="k">实读段落数</div><div class="v">${receipt.paragraphCount}</div></div>
        <div><div class="k">实读正文哈希</div><div class="v" title="${escapeHtml(receipt.bodyHash)}">${escapeHtml(receipt.bodyHash)}</div></div>
        <div><div class="k">读者标识</div><div class="v">${escapeHtml(receipt.readerId || '（未记录）')}</div></div>
      </dl>
      <p class="muted">以下正文即该回执对应的交付快照（接班人从原链接读到并提交已读的那一版）：</p>
      <div class="detail-body"><div class="bulletin-body" data-receipt-body></div></div>`;
    renderBulletin(receiptResult.querySelector('[data-receipt-body]'), handover.bodyHtml);
  } catch (err) {
    receiptResult.innerHTML = `<div class="error-box" style="padding:18px"><h2 style="font-size:15px">查无此回执</h2><p>${escapeHtml(err.message)}</p></div>`;
  }
}

receiptForm.addEventListener('submit', (event) => {
  event.preventDefault();
  lookupReceipt();
});

// ---------------------------------------------------------------------------
// 自动刷新（接班人在另一浏览器提交已读后，编辑台无需重开即可见）
// ---------------------------------------------------------------------------

refreshHandovers({ force: true });
setInterval(() => refreshHandovers(), 5000);
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refreshHandovers();
});
window.addEventListener('focus', () => refreshHandovers());
