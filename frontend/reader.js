import { renderBulletin } from './bulletin.js';

const params = new URLSearchParams(location.search);
const handoverId = params.get('h') || params.get('id') || params.get('token') || '';

const LS_READER_ID = 'field-bulletin-reader-id';

function ensureReaderId() {
  let id = localStorage.getItem(LS_READER_ID);
  if (!id) {
    id =
      (globalThis.crypto?.randomUUID ? crypto.randomUUID() : 'rdr-' + Date.now().toString(16) + Math.random().toString(16).slice(2, 12));
    localStorage.setItem(LS_READER_ID, id);
  }
  return id;
}

const readerId = ensureReaderId();

const loadingEl = document.querySelector('#loading');
const errorBox = document.querySelector('#error-box');
const errorMessage = document.querySelector('#error-message');
const docEl = document.querySelector('#reader-doc');
const titleEl = document.querySelector('#doc-title');
const idEl = document.querySelector('#doc-id');
const timeEl = document.querySelector('#doc-time');
const parasEl = document.querySelector('#doc-paras');
const hashEl = document.querySelector('#doc-hash');
const articleEl = document.querySelector('#article');
const statusEl = document.querySelector('#read-status');
const statusTextEl = document.querySelector('#read-status-text');
const receiptIdEl = document.querySelector('#read-receipt-id');
const markReadBtn = document.querySelector('#mark-read');

function formatTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function showError(message) {
  loadingEl.hidden = true;
  docEl.hidden = true;
  errorBox.hidden = false;
  errorMessage.textContent = message || '链接无效或交班不存在。';
}

function applyReceipt(receipt) {
  if (!receipt) return;
  statusEl.classList.add('done');
  statusEl.classList.remove('unread');
  statusTextEl.textContent = `已于 ${formatTime(receipt.readAt)} 提交已读`;
  receiptIdEl.textContent = `回执 ${receipt.id}`;
  markReadBtn.disabled = true;
  markReadBtn.textContent = '已提交已读';
}

let currentData = null;

function renderDoc(data) {
  currentData = data;
  document.title = `${data.title} · 交班阅览`;
  titleEl.textContent = data.title;
  idEl.textContent = data.id;
  timeEl.textContent = formatTime(data.createdAt);
  parasEl.textContent = `${data.paragraphCount} 段`;
  hashEl.textContent = data.bodyHash;
  hashEl.title = data.bodyHash;

  // 渲染服务端实际交付的 bodyHtml（前端白名单渲染作为第二道防线）。
  renderBulletin(articleEl, data.bodyHtml);

  loadingEl.hidden = true;
  errorBox.hidden = true;
  docEl.hidden = false;

  if (data.myReceipt) applyReceipt(data.myReceipt);
}

async function loadHandover() {
  if (!handoverId) {
    showError('链接中缺少交班编号（应为 /reader.html?h=xxxx）。');
    return;
  }
  try {
    const res = await fetch(`/api/bulletin/read/${encodeURIComponent(handoverId)}?readerId=${encodeURIComponent(readerId)}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      showError(payload?.message || `阅览资料调取失败（HTTP ${res.status}）`);
      return;
    }
    renderDoc(payload);
  } catch (err) {
    showError(`网络错误，无法调取交班资料：${err.message}`);
  }
}

markReadBtn.addEventListener('click', async () => {
  if (!currentData || markReadBtn.disabled) return;
  markReadBtn.disabled = true;
  markReadBtn.textContent = '提交中…';
  try {
    const res = await fetch(`/api/bulletin/read/${encodeURIComponent(handoverId)}/receipts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ readerId }),
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      markReadBtn.disabled = false;
      markReadBtn.textContent = '提交已读';
      alert(payload?.message || `已读提交失败（HTTP ${res.status}）`);
      return;
    }
    applyReceipt(payload.receipt);
  } catch (err) {
    markReadBtn.disabled = false;
    markReadBtn.textContent = '提交已读';
    alert(`已读提交失败：${err.message}`);
  }
});

loadHandover();
