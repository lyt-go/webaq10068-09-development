/**
 * 现场简报交班 —— 端到端验收脚本（Playwright，零业务依赖于被测代码之外）。
 *
 * 完整复现任务场景：
 *  1. 编辑台创建短简报（含 <aside>只供编辑查看</aside>、批注标记、结构化批注）
 *     与 1800 段长简报，标题均为“北岭步道”，各生成交班链接；
 *  2. 两个从未打开过编辑台的独立浏览器分别访问两份交班，校验篇首/篇末、
 *     1800 段渲染，并直接检查阅览接口“实际交付的响应体”不含任何编辑私有内容；
 *  3. 接班人 A 打开第一份后，编辑更正第一份并另发同名交班稿（H3）；
 *  4. A 从原链接提交已读，编辑台凭回执查回关联的实读正文，H2/H3 保持未读；
 *  5. 校验两个审读浏览器的独立读者标识与独立已读状态。
 *
 * 运行（先在 5173 启动 `cd frontend && npm run dev`；浏览器目录会自动回退到
 * /opt/s11-playwright-browsers，也可用 PLAYWRIGHT_BROWSERS_PATH 覆盖）：
 *   node scripts/verify-bulletin.mjs
 * 或：
 *   make verify-bulletin
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 本镜像的浏览器预装在 /opt/s11-playwright-browsers。必须在 import Playwright
// 之前确定 PLAYWRIGHT_BROWSERS_PATH（其浏览器注册表在模块加载时读取该变量）：
// 若环境变量指向的目录里没有 chromium 构建（如残留的 /tmp/s11-tool-cache 路径），
// 回退到预装目录。
function hasChromiumBuild(dir) {
  try {
    return readdirSync(dir).some((name) => /^chromium(?:_headless_shell)?-\d+/.test(name));
  } catch {
    return false;
  }
}
const ambientBrowserPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
if (!ambientBrowserPath || !hasChromiumBuild(ambientBrowserPath)) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = hasChromiumBuild('/opt/s11-playwright-browsers')
    ? '/opt/s11-playwright-browsers'
    : ambientBrowserPath || '/opt/s11-playwright-browsers';
}

// 动态导入：确保上面的浏览器路径解析先于 Playwright 注册表初始化。
const { chromium } = await import('/usr/local/lib/node_modules/playwright/index.mjs');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173';
const ARTIFACT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'artifacts');
mkdirSync(ARTIFACT_DIR, { recursive: true });

const results = [];
const pageErrors = [];
function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail: String(detail ?? '').slice(0, 800) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  —— ${String(detail).slice(0, 240)}` : ''}`);
  if (!ok) process.exitCode = 1;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, options) {
  const res = await fetch(BASE + path, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  return { status: res.status, text, json };
}

function buildShortHtml() {
  return [
    '<p>【短简报·篇首】北岭步道第一次交班，2026-12-09 早巡天气晴。SHORT_HEAD_7a21</p>',
    '<p>步道全线畅通，第一观景台补给点物资正常。</p>',
    '<p><strong>注意</strong>：溪桥段有落叶，已安排清扫。</p>',
    '<aside>只供编辑查看</aside>',
    '<p class="annotation">批注标记文本 ANNOTATION_SECRET_9f3c（不应交付）</p>',
    '<!-- 批注注释 COMMENT_SECRET_2b8e（不应交付） -->',
    '<p>【短简报·篇末】短简报结束 SHORT_TAIL_5d90，请接班人逐项核对。</p>',
  ].join('\n');
}

function buildCorrectedShortHtml() {
  return [
    '<p>【短简报·篇首·更正版】北岭步道第一次交班（内容已更正），2026-12-09 早巡天气晴。CORRECTED_H1_V2_88e2</p>',
    '<p>步道全线畅通，第一观景台补给点物资正常。</p>',
    '<p><strong>更正</strong>：溪桥段落叶已清扫完毕，防滑提示保留。</p>',
    '<aside>只供编辑查看（更正稿私有备注）</aside>',
    '<p>【短简报·篇末·更正版】CORRECTED_TAIL_99f1，以此更正稿另发同名交班。</p>',
  ].join('\n');
}

function buildLongHtml() {
  const head = '<p>【长简报·篇首】北岭步道 1800 段长交班，篇首标记 LONG_HEAD_1800_a1，巡护总览开始。</p>';
  const middle = [];
  for (let i = 2; i <= 1799; i += 1) {
    middle.push(`<p>第 ${i} 段：北岭步道巡护记录编号 P${String(i).padStart(4, '0')}，里程 ${(i * 0.37).toFixed(2)} 公里，沿途设施状态正常。</p>`);
    if (i === 900) {
      middle.push('<aside>只供编辑查看</aside>');
    }
  }
  const tail = '<p>【长简报·篇末】第 1800 段：北岭步道长交班篇末标记 LONG_TAIL_1800_b2，全部 1800 段到此结束。</p>';
  return [head, ...middle, tail].join('\n');
}

function isReadGet(resp, id) {
  try {
    const u = new URL(resp.url());
    return u.pathname === `/api/bulletin/read/${id}` && resp.request().method() === 'GET';
  } catch { return false; }
}
function isReceiptPost(resp, id) {
  try {
    const u = new URL(resp.url());
    return u.pathname === `/api/bulletin/read/${id}/receipts` && resp.request().method() === 'POST';
  } catch { return false; }
}

let editorBrowser, browserA, browserB, deskPage;
const report = { base: BASE, startedAt: new Date().toISOString(), checks: results };

try {
  // ---- 0. 干净起点 ----
  const reset = await api('/api/bulletin/desk/reset', { method: 'POST' });
  check('重置服务端交班数据', reset.status === 200 && reset.json?.ok === true, `HTTP ${reset.status}`);
  const health = await api('/api/bulletin/health');
  check('API 健康检查', health.status === 200 && health.json?.ok === true);

  // ---- 1. 编辑台：短简报 H1 ----
  editorBrowser = await chromium.launch({ headless: true });
  const editorCtx = await editorBrowser.newContext({ viewport: { width: 1280, height: 900 } });
  deskPage = await editorCtx.newPage();
  const desk = deskPage;
  deskPage.on('pageerror', (err) => pageErrors.push(`desk: ${err.message}`));
  const deskNav = [];
  editorCtx.on('request', (req) => { if (!req.url().includes('/api/')) deskNav.push(req.url()); });

  await desk.goto(`${BASE}/desk.html`, { waitUntil: 'domcontentloaded' });
  await desk.waitForSelector('#title', { timeout: 15000 });
  await desk.waitForSelector('#draft');
  check('编辑台页面加载', (await desk.title()).includes('现场简报编辑台'));
  check('标题输入框默认北岭步道', (await desk.inputValue('#title')) === '北岭步道');

  await desk.fill('#title', '北岭步道');

  // 结构化批注（留在编辑台的数据）
  await desk.fill('#annotation-input', '结构化批注 SECRET_NOTE_4c77：三号岔口监控待修，勿交班');
  await desk.click('#annotation-form button[type="submit"]');
  await desk.waitForSelector('.annotation-list li', { timeout: 5000 });
  const annoText = await desk.locator('#annotation-list').textContent();
  check('结构化批注显示在编辑台', annoText.includes('SECRET_NOTE_4c77'));

  const shortHtml = buildShortHtml();
  await desk.fill('#draft', shortHtml);
  await sleep(150);
  const deskPreviewText = await desk.locator('#published').textContent();
  check('编辑台原稿预览仍可见 aside 私有内容（编辑侧不隐藏）', deskPreviewText.includes('只供编辑查看'));

  const shareRespPromise = desk.waitForResponse(
    (r) => { try { return new URL(r.url()).pathname === '/api/bulletin/handovers' && r.request().method() === 'POST'; } catch { return false; } },
    { timeout: 15000 },
  );
  await desk.click('#share');
  const shareResp1 = await shareRespPromise;
  const share1 = await shareResp1.json();
  check('短简报分享返回 201', shareResp1.status() === 201, `HTTP ${shareResp1.status()}`);
  const h1 = share1.handover;
  check('H1 是新交班记录且标题为北岭步道', h1.id.startsWith('h_') && h1.title === '北岭步道', h1.id);
  check('H1 摘要段落数为 4（annotation 段被剔除）', h1.paragraphCount === 4, `paragraphCount=${h1.paragraphCount}`);
  check('H1 返回阅览链接', share1.url === `/reader.html?h=${h1.id}`, share1.url);
  await desk.waitForSelector(`[data-handover-id="${h1.id}"]`, { timeout: 10000 });
  const h1Url = `${BASE}${share1.url}`;

  // ---- 2. 编辑台：1800 段长简报 H2（同名） ----
  const longHtml = buildLongHtml();
  await desk.fill('#draft', longHtml);
  await sleep(150);
  const shareResp2Promise = desk.waitForResponse(
    (r) => { try { return new URL(r.url()).pathname === '/api/bulletin/handovers' && r.request().method() === 'POST'; } catch { return false; } },
    { timeout: 15000 },
  );
  await desk.click('#share');
  const shareResp2 = await shareResp2Promise;
  const share2 = await shareResp2.json();
  const h2 = share2.handover;
  check('长简报分享返回 201', shareResp2.status() === 201);
  check('H2 标题同样为北岭步道', h2.title === '北岭步道');
  check('H2 段落数恰为 1800', h2.paragraphCount === 1800, `paragraphCount=${h2.paragraphCount}`);
  check('两次交班是不同记录', h1.id !== h2.id, `${h1.id} vs ${h2.id}`);
  await desk.waitForSelector(`[data-handover-id="${h2.id}"]`, { timeout: 10000 });
  const h2Url = `${BASE}${share2.url}`;

  const listAfterTwo = await api('/api/bulletin/desk/handovers');
  const idsAfterTwo = listAfterTwo.json.handovers.map((h) => h.id);
  check('编辑台列表含两次同名交班', idsAfterTwo.includes(h1.id) && idsAfterTwo.includes(h2.id) && idsAfterTwo.length === 2, idsAfterTwo.join(','));

  // ---- 3. 浏览器 A（全新实例，从未打开编辑台）访问 H1 ----
  browserA = await chromium.launch({ headless: true });
  const ctxA = await browserA.newContext({ viewport: { width: 1200, height: 900 } });
  const pageA = await ctxA.newPage();
  pageA.on('pageerror', (err) => pageErrors.push(`readerA: ${err.message}`));
  const navA = [];
  ctxA.on('request', (req) => navA.push(req.url()));

  const readRespAPromise = pageA.waitForResponse((r) => isReadGet(r, h1.id), { timeout: 20000 });
  await pageA.goto(h1Url, { waitUntil: 'domcontentloaded' });
  await pageA.waitForSelector('#reader-doc:not([hidden])', { timeout: 20000 });
  const readRespA = await readRespAPromise;
  const rawA = await readRespA.text();
  writeFileSync(join(ARTIFACT_DIR, 'reader-h1-response.json'), rawA);
  const payloadA = JSON.parse(rawA);

  check('A 阅览页标题渲染为北岭步道', (await pageA.textContent('#doc-title')) === '北岭步道');
  check('A 页面正文含短简报篇首标记', await pageA.evaluate((m) => document.getElementById('article').textContent.includes(m), 'SHORT_HEAD_7a21'));
  check('A 页面正文含短简报篇末标记', await pageA.evaluate((m) => document.getElementById('article').textContent.includes(m), 'SHORT_TAIL_5d90'));
  check('A 渲染段落数为 4', await pageA.locator('#article p').count() === 4);
  check('A 页面未渲染 aside 私有句', !(await pageA.evaluate(() => document.getElementById('article').textContent.includes('只供编辑查看'))));
  check('A 页面未渲染批注标记文本', !(await pageA.evaluate(() => document.getElementById('article').textContent.includes('ANNOTATION_SECRET_9f3c'))));
  check('A 页面初始状态为未提交已读', (await pageA.textContent('#read-status-text')).includes('尚未提交'));
  const readerIdA = await pageA.evaluate(() => localStorage.getItem('field-bulletin-reader-id'));
  check('A 拥有独立读者标识', typeof readerIdA === 'string' && readerIdA.length > 8, readerIdA);

  // —— 关键：实际交付的响应体核查 ——
  check('【响应体】H1 接口 HTTP 200 且为 JSON', readRespA.status() === 200 && rawA.trimStart().startsWith('{'));
  check('【响应体】H1 不含 <aside> 标签', !/<aside/i.test(rawA), `contains aside: ${/<aside/i.test(rawA)}`);
  check('【响应体】H1 不含“只供编辑查看”', !rawA.includes('只供编辑查看'));
  check('【响应体】H1 不含批注段文本', !rawA.includes('ANNOTATION_SECRET_9f3c'));
  check('【响应体】H1 不含 HTML 批注注释', !rawA.includes('COMMENT_SECRET_2b8e'));
  check('【响应体】H1 不含结构化批注', !rawA.includes('SECRET_NOTE_4c77'));
  check('【响应体】H1 不返回 draftContent 字段', !rawA.includes('draftContent'));
  check('【响应体】H1 不返回 annotations 字段', !rawA.includes('annotations'));
  check('【响应体】H1 交付段落数=4 且含篇首篇末', payloadA.paragraphCount === 4 && payloadA.bodyHtml.includes('SHORT_HEAD_7a21') && payloadA.bodyHtml.includes('SHORT_TAIL_5d90'));
  check('【响应体】H1 仅含白名单标签', !/<(?!\/?(p|em|strong|br)\b)[a-zA-Z/!]/i.test(payloadA.bodyHtml.replace(/<\/?(?:p|em|strong|br)[^>]*>/g, '')));
  await pageA.screenshot({ path: join(ARTIFACT_DIR, 'reader-h1.png'), fullPage: true });

  // ---- 4. 浏览器 B（第二个全新实例，从未打开编辑台）访问 H2 ----
  browserB = await chromium.launch({ headless: true });
  const ctxB = await browserB.newContext({ viewport: { width: 1200, height: 1200 } });
  const pageB = await ctxB.newPage();
  pageB.on('pageerror', (err) => pageErrors.push(`readerB: ${err.message}`));
  const navB = [];
  ctxB.on('request', (req) => navB.push(req.url()));

  const readRespBPromise = pageB.waitForResponse((r) => isReadGet(r, h2.id), { timeout: 30000 });
  await pageB.goto(h2Url, { waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('#reader-doc:not([hidden])', { timeout: 30000 });
  const readRespB = await readRespBPromise;
  const rawB = await readRespB.text();
  writeFileSync(join(ARTIFACT_DIR, 'reader-h2-response.json'), rawB);
  const payloadB = JSON.parse(rawB);

  check('B 阅览页标题同样为北岭步道', (await pageB.textContent('#doc-title')) === '北岭步道');
  check('B 渲染的 <p> 恰为 1800 段', await pageB.locator('#article p').count() === 1800);
  check('B 正文可读长简报篇首', await pageB.evaluate((m) => document.getElementById('article').textContent.includes(m), 'LONG_HEAD_1800_a1'));
  check('B 正文可读长简报篇末', await pageB.evaluate((m) => document.getElementById('article').textContent.includes(m), 'LONG_TAIL_1800_b2'));
  check('B 正文包含中段编号 P0900 附近', await pageB.evaluate(() => document.getElementById('article').textContent.includes('P0900')));
  check('B 页面未渲染 aside 私有句', !(await pageB.evaluate(() => document.getElementById('article').textContent.includes('只供编辑查看'))));
  check('B 页面初始状态为未提交已读', (await pageB.textContent('#read-status-text')).includes('尚未提交'));
  const readerIdB = await pageB.evaluate(() => localStorage.getItem('field-bulletin-reader-id'));
  check('B 拥有与 A 不同的独立读者标识', readerIdB && readerIdB !== readerIdA, `${readerIdA} vs ${readerIdB}`);

  check('【响应体】H2 不含 <aside> 与私有句', !/<aside/i.test(rawB) && !rawB.includes('只供编辑查看'));
  check('【响应体】H2 段落数=1800 且篇首篇末齐全', payloadB.paragraphCount === 1800 && payloadB.bodyHtml.includes('LONG_HEAD_1800_a1') && payloadB.bodyHtml.includes('LONG_TAIL_1800_b2'));
  check('【响应体】H2 不返回原稿/批注字段', !rawB.includes('draftContent') && !rawB.includes('annotations'));
  writeFileSync(join(ARTIFACT_DIR, 'reader-h2-body.html'), payloadB.bodyHtml);
  await pageB.screenshot({ path: join(ARTIFACT_DIR, 'reader-h2-head.png') });

  // 两个审读浏览器的导航历史中都不应出现编辑台
  await sleep(200);
  check('浏览器 A 从未访问 desk.html', !navA.some((u) => u.includes('/desk.html')), navA.slice(0, 6).join(' | '));
  check('浏览器 B 从未访问 desk.html', !navB.some((u) => u.includes('/desk.html')), navB.slice(0, 6).join(' | '));

  // ---- 5. 接班人打开 H1 后，编辑更正第一份并另发同名交班 H3 ----
  await desk.bringToFront();
  await desk.fill('#draft', buildCorrectedShortHtml());
  await sleep(150);
  const shareResp3Promise = desk.waitForResponse(
    (r) => { try { return new URL(r.url()).pathname === '/api/bulletin/handovers' && r.request().method() === 'POST'; } catch { return false; } },
    { timeout: 15000 },
  );
  await desk.click('#share');
  const shareResp3 = await shareResp3Promise;
  const share3 = await shareResp3.json();
  const h3 = share3.handover;
  check('更正后另发的同名交班 H3 创建成功', shareResp3.status() === 201 && h3.title === '北岭步道' && h3.id !== h1.id);
  check('H3 序号为 3', h3.sequence === 3, `sequence=${h3.sequence}`);
  await desk.waitForSelector(`[data-handover-id="${h3.id}"]`, { timeout: 10000 });

  // ---- 6. H1 快照不可变：A 刷新原链接仍是旧版，不含更正内容 ----
  const rereadPromiseA = pageA.waitForResponse((r) => isReadGet(r, h1.id), { timeout: 15000 });
  await pageA.reload({ waitUntil: 'domcontentloaded' });
  await pageA.waitForSelector('#reader-doc:not([hidden])', { timeout: 15000 });
  const rereadA = await (await rereadPromiseA).json();
  check('原链接 H1 刷新后仍是第一次的正文（篇末标记不变）', rereadA.bodyHtml.includes('SHORT_TAIL_5d90') && rereadA.bodyHtml.includes('溪桥段有落叶'));
  check('原链接 H1 不包含更正版内容', !rereadA.bodyHtml.includes('CORRECTED_H1_V2_88e2') && !rereadA.bodyHtml.includes('CORRECTED_TAIL_99f1'));
  check('H1 哈希与首次交付一致', rereadA.bodyHash === payloadA.bodyHash);

  const h3Reader = await api(`/api/bulletin/read/${h3.id}`);
  check('H3 接口交付的是更正版正文', h3Reader.json.bodyHtml.includes('CORRECTED_H1_V2_88e2') && h3Reader.json.bodyHtml.includes('CORRECTED_TAIL_99f1'));
  check('H3 与 H1 正文哈希不同', h3Reader.json.bodyHash !== payloadA.bodyHash);

  // ---- 7. A 从原链接提交已读回执 ----
  const receiptPostPromise = pageA.waitForResponse((r) => isReceiptPost(r, h1.id), { timeout: 15000 });
  await pageA.click('#mark-read');
  const receiptResp = await receiptPostPromise;
  const receiptJson = await receiptResp.json();
  check('已读回执提交返回 201', receiptResp.status() === 201 && receiptJson.created === true, `HTTP ${receiptResp.status()}`);
  const receiptA = receiptJson.receipt;
  check('回执关联 H1 且绑定实读正文哈希', receiptA.handoverId === h1.id && receiptA.bodyHash === payloadA.bodyHash,
    `receipt=${receiptA.id} hash=${receiptA.bodyHash.slice(0, 12)}`);
  await pageA.waitForFunction((rid) => document.querySelector('#read-receipt-id')?.textContent.includes(rid), receiptA.id, { timeout: 5000 });
  const readStatusClass = await pageA.getAttribute('#read-status', 'class');
  const readStatusText = await pageA.textContent('#read-status-text');
  check('阅览页显示回执编号与已读状态', readStatusClass.includes('done') && readStatusText.includes('提交已读'), `${readStatusClass} | ${readStatusText}`);
  await pageA.screenshot({ path: join(ARTIFACT_DIR, 'reader-h1-read.png') });

  // 同一读者重复提交幂等（直接走 API，避免点击已禁用按钮的等待）——不新增回执
  const idem = await api(`/api/bulletin/read/${h1.id}/receipts`, {
    method: 'POST',
    body: JSON.stringify({ readerId: readerIdA }),
  });
  check('同一读者重复提交幂等返回同一回执', idem.json?.created === false && idem.json?.receipt?.id === receiptA.id, `created=${idem.json?.created}`);
  await sleep(300);

  // ---- 8. 编辑台：状态独立，H1 已读、H2/H3 未读 ----
  await desk.click('#refresh-list');
  await desk.waitForFunction(
    ({ h1, rid }) => !!document.querySelector(`[data-handover-id="${h1}"] [data-receipt-id="${rid}"]`),
    { h1: h1.id, rid: receiptA.id },
    { timeout: 10000 },
  );
  const h1CardRead = await desk.locator(`[data-handover-id="${h1.id}"] .badge.read`).count();
  const h2CardUnread = await desk.locator(`[data-handover-id="${h2.id}"] .badge.unread`).count();
  const h3CardUnread = await desk.locator(`[data-handover-id="${h3.id}"] .badge.unread`).count();
  check('编辑台 H1 卡片显示已读与本次回执', h1CardRead === 1);
  check('编辑台 H2 卡片仍为未读', h2CardUnread === 1);
  check('编辑台 H3（同名新稿）卡片仍为未读', h3CardUnread === 1);
  await desk.screenshot({ path: join(ARTIFACT_DIR, 'desk-list.png'), fullPage: true });

  const listFinal = await api('/api/bulletin/desk/handovers');
  const byId = Object.fromEntries(listFinal.json.handovers.map((h) => [h.id, h]));
  check('【API】H1 已读且回执就是 rA', byId[h1.id].read === true && byId[h1.id].latestReceipt?.id === receiptA.id);
  check('【API】H2 未读（回执不串稿）', byId[h2.id].read === false && byId[h2.id].receiptCount === 0);
  check('【API】H3 未读（同名其他交班不随之已读）', byId[h3.id].read === false && byId[h3.id].receiptCount === 0);
  check('【API】H1 只有一条回执（重复提交幂等）', byId[h1.id].receiptCount === 1, `count=${byId[h1.id].receiptCount}`);

  // ---- 9. 编辑台凭回执查询关联的实读正文 ----
  await desk.fill('#receipt-id', receiptA.id);
  await desk.click('#receipt-query-form button[type="submit"]');
  await desk.waitForSelector('#receipt-result [data-receipt-body] p', { timeout: 10000 });
  const receiptResultText = await desk.locator('#receipt-result').textContent();
  const receiptBodyParas = await desk.locator('#receipt-result [data-receipt-body] p').count();
  check('回执查询面板展示回执编号', receiptResultText.includes(receiptA.id));
  check('回执查询面板关联到 H1 与同名标题北岭步道', receiptResultText.includes(h1.id) && receiptResultText.includes('北岭步道'));
  check('回执查回的实读正文是 H1 旧版篇首/篇末', receiptResultText.includes('SHORT_HEAD_7a21') && receiptResultText.includes('SHORT_TAIL_5d90'));
  check('回执查回的正文不含更正版内容', !receiptResultText.includes('CORRECTED_H1_V2_88e2'));
  check('回执查回的正文不含 aside 私有句', !receiptResultText.includes('只供编辑查看'));
  check('回执查回正文渲染 4 段', receiptBodyParas === 4, `paras=${receiptBodyParas}`);
  check('回执查询面板展示实读哈希与 H1 一致', receiptResultText.includes(payloadA.bodyHash));
  await desk.screenshot({ path: join(ARTIFACT_DIR, 'desk-receipt-lookup.png'), fullPage: true });

  const receiptLookup = await api(`/api/bulletin/desk/receipts/${receiptA.id}`);
  check('【API】回执查询 200', receiptLookup.status === 200);
  check('【API】回执关联正文与 H1 首次交付逐字节一致', receiptLookup.json.handover.bodyHtml === payloadA.bodyHtml);
  check('【API】回执正文哈希=回执绑定哈希', receiptLookup.json.handover.bodyHash === receiptA.bodyHash && receiptLookup.json.receipt.bodyHash === receiptA.bodyHash);
  check('【API】回执正文不同于更正稿 H3', receiptLookup.json.handover.bodyHtml !== h3Reader.json.bodyHtml);

  // ---- 10. 编辑台侧仍保留原稿与批注（分离的另一面） ----
  const deskH1 = await api(`/api/bulletin/desk/handovers/${h1.id}`);
  check('编辑台接口保留含 aside 的原稿', deskH1.json.handover.draftContent.includes('只供编辑查看'));
  check('编辑台接口保留结构化批注', (deskH1.json.handover.annotations || []).some((a) => a.text.includes('SECRET_NOTE_4c77')));

  // ---- 11. B 的独立已读状态不受 A 提交影响 ----
  const bStatusApi = await api(`/api/bulletin/read/${h2.id}?readerId=${encodeURIComponent(readerIdB)}`);
  check('B 读者视角 H2 仍无已读回执', bStatusApi.json.myReceipt === null);
  await pageB.reload({ waitUntil: 'domcontentloaded' });
  await pageB.waitForSelector('#reader-doc:not([hidden])', { timeout: 15000 });
  check('B 刷新阅览页仍显示尚未提交已读', (await pageB.textContent('#read-status-text')).includes('尚未提交'));

  // ---- 12. 短链 /read/<id> 可用 ----
  const shortLink = await api(`/read/${h2.id}`);
  check('短链 /read/<id> 返回阅览页 HTML', shortLink.status === 200 && shortLink.text.includes('reader.js'), `HTTP ${shortLink.status}`);

  report.final = {
    h1: { id: h1.id, url: h1Url, bodyHash: payloadA.bodyHash, receiptId: receiptA.id },
    h2: { id: h2.id, url: h2Url, bodyHash: payloadB.bodyHash },
    h3: { id: h3.id, url: `${BASE}${share3.url}`, bodyHash: h3Reader.json.bodyHash },
    readerIdA, readerIdB,
  };
} catch (err) {
  check('脚本未捕获异常', false, err.stack || String(err));
  try {
    await deskPage?.screenshot({ path: join(ARTIFACT_DIR, 'error-desk.png'), fullPage: true });
  } catch { /* ignore */ }
} finally {
  check('三个浏览器页面均无未捕获 JS 异常', pageErrors.length === 0, pageErrors.join(' || '));
  report.pageErrors = pageErrors;
  writeFileSync(join(ARTIFACT_DIR, 'verify-report.json'), JSON.stringify(report, null, 2));
  await editorBrowser?.close().catch(() => {});
  await browserA?.close().catch(() => {});
  await browserB?.close().catch(() => {});
  const failed = results.filter((r) => !r.ok);
  console.log(`\n==== 验收结果：${results.length - failed.length}/${results.length} 通过 ====`);
  if (failed.length) {
    console.log('失败项：');
    for (const f of failed) console.log(`  - ${f.name}: ${f.detail}`);
    process.exit(1);
  }
}
