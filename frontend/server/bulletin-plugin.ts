/**
 * Vite 插件：把现场简报交班 API 挂到 dev / preview 同一个源下。
 * 前端页面（desk.html / reader.html）用相对路径 /api/bulletin/... 访问，
 * 因此 `npm run dev`（README / Makefile / Dockerfile 的标准启动方式）
 * 即自带服务端清洗、快照与回执能力，无需另起后端进程。
 */
import type { Plugin, PreviewServer, ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';
import { createBulletinApi } from './bulletin-core';

const defaultDataFile = fileURLToPath(new URL('../.runtime/bulletin-store.json', import.meta.url));
const dataFile = process.env.BULLETIN_DATA_FILE || defaultDataFile;

const api = createBulletinApi({ dataFile });

function install(server: ViteDevServer | PreviewServer): void {
  server.middlewares.use((req, res, next) => {
    const rawUrl = req.url ?? '/';
    const pathname = rawUrl.split('?')[0] ?? '/';

    if (pathname === '/api/bulletin' || pathname.startsWith('/api/bulletin/')) {
      void api.handle(req, res);
      return;
    }

    // 短链 /read/<id>、/r/<id> 统一交给阅览页（id 通过 h 参数传递）。
    const shortMatch = /^\/(?:read|r)\/([A-Za-z0-9_]+)$/.exec(pathname);
    if (shortMatch) {
      req.url = `/reader.html?h=${shortMatch[1]}`;
    }

    next();
  });
}

export function bulletinPlugin(): Plugin {
  return {
    name: 'field-bulletin-api',
    configureServer(server) {
      install(server);
    },
    configurePreviewServer(server) {
      install(server);
    },
  };
}

export { api as bulletinApi };
