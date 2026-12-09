/**
 * 现场简报交班 —— 独立运行的零依赖 Node 服务（可选启动方式）。
 *
 * 标准开发路径仍是 `cd frontend && npm run dev`（Vite 插件内置同一套 API）。
 * 本文件用于不依赖 Vite 的部署 / 验收：直接托管 frontend/ 下的静态页面，
 * 并挂载 bulletin-core 的 /api/bulletin/* 接口，数据落在 backend/runtime/。
 *
 * 启动：node backend/server.mjs   （默认 http://127.0.0.1:5173）
 * 环境变量：PORT、HOST、BULLETIN_DATA_FILE
 *
 * 注意：frontend 下的 Vue 工作台源码（src/）需要 Vite 编译；本服务只保证
 * desk.html / reader.html / bulletin.js / desk.js / reader.js / bulletin.css
 * 这些交班页面可直接运行。
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBulletinApi } from '../frontend/server/bulletin-core.ts';

const BACKEND_DIR = dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = resolve(BACKEND_DIR, '..', 'frontend');
const DATA_FILE = process.env.BULLETIN_DATA_FILE || join(BACKEND_DIR, 'runtime', 'bulletin-store.json');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 5173);

mkdirSync(dirname(DATA_FILE), { recursive: true });

const api = createBulletinApi({ dataFile: DATA_FILE });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/') rel = '/index.html';

  // 短链 /read/<id> -> reader.html
  const short = /^\/(?:read|r)\/([A-Za-z0-9_]+)$/.exec(rel);
  if (short) rel = `/reader.html?h=${short[1]}`;

  // 去掉查询串（上面的短链已把参数拼进 rel，但静态文件路径不含 ?）
  const queryIndex = rel.indexOf('?');
  if (queryIndex !== -1) rel = rel.slice(0, queryIndex);

  const filePath = normalize(join(FRONTEND_DIR, rel));
  if (!filePath.startsWith(FRONTEND_DIR + '/') && filePath !== FRONTEND_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    // 交班页面不存在时给出明确 404，而不是回退到 Vue 入口（未经编译）。
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }

  const type = MIME[extname(filePath).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
  createReadStream(filePath).pipe(res);
}

const server = createServer((req, res) => {
  const pathname = new URL(req.url ?? '/', `http://${req.headers.host || 'localhost'}`).pathname;
  if (pathname === '/api/bulletin' || pathname.startsWith('/api/bulletin/')) {
    void api.handle(req, res);
    return;
  }
  try {
    serveStatic(req, res, pathname);
  } catch (err) {
    console.error('[static]', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal error');
    }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[bulletin] standalone server on http://${HOST}:${PORT}/desk.html`);
  console.log(`[bulletin] data file: ${DATA_FILE}`);
});
