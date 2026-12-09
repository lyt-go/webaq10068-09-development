# 脚本拦截看板

登记跨域脚本拦截规则，核对启用前后的请求过滤及安全风险处置。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（脚本拦截看板，唯一主运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   ├── desk.html / desk.js   现场简报编辑台（交班分享、批注、回执查询）
│   ├── reader.html / reader.js  接班人简报阅览页（交付正文 + 已读回执）
│   ├── bulletin.js / bulletin.css  简报白名单渲染与共用样式
│   ├── server/bulletin-core.ts   交班服务端核心：HTML 清洗、快照、回执、HTTP 路由
│   ├── server/bulletin-plugin.ts Vite 插件：把 /api/bulletin 挂进 dev / preview
│   └── vite.config.ts        dev server 配置（open: false；含交班 API 插件）
├── backend/
│   └── server.mjs            可选零依赖独立服务（静态页 + 同一套交班 API，数据在 runtime/）
├── scripts/
│   ├── verify-bulletin.mjs   交班端到端验收（Playwright，81 项断言）
│   ├── VERIFICATION.md       验收记录与复现方式
│   └── artifacts/            响应原文、截图、verify-report.json
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 现场简报交班（编辑台 → 接班人阅览页）

`desk.html` 是现场简报编辑台：编辑标题与 HTML 正文、维护仅编辑台可见的批注，
核对后点“核对并生成交班链接”，服务端会把**当时那一版**正文清洗固化为不可变交班快照，
并给出接班人阅览链接 `/reader.html?h=<交班id>`（短链 `/read/<id>` 同样可用）。

- **编辑台**：`http://127.0.0.1:5173/desk.html`（首页导航“编辑现场简报”）。
  草稿仍保存在本浏览器 `localStorage`（跨标签页通过 `storage` 事件同步）；
  交班记录、快照与回执由服务端保管，列表每 5 秒自动刷新。
- **阅览页**：`/reader.html?h=<id>`，供从未打开过编辑台的接班人在独立浏览器中打开；
  页内可“提交已读”，回执按交班记录独立保存，读者标识按浏览器配置隔离。
- **回执查正文**：编辑台“按回执查询实读正文”输入回执编号（或点卡片里的回执按钮），
  即可查回该回执绑定的、接班人当时实际读到的那一版交付正文（含哈希与段落数）。
  更正原稿后另发的同名交班是**新记录、新快照**，原链接与原回执不受影响，
  其他同名交班不会被连带标记已读。

### 交付安全：服务端清洗，而不是页面隐藏

编辑稿允许的排版只有 `P / EM / STRONG / BR`（与 `frontend/bulletin.js` 白名单一致）。
分享时服务端 `frontend/server/bulletin-core.ts` 的 `sanitizeBulletinHtml` 会：

- 把 `<aside>…</aside>` 以及 `script/style/iframe` 等元素**连同整棵子树删除**；
- 删除 class/id 命中 `annotation(s)`、`editor-only`、`editor-note`、`comment(s)`、
  `批注`、`只供编辑` 等的批注块，以及全部 HTML 注释；
- 剥离所有标签属性，只重建白名单标签，其余未知标签解包保留正文。

因此 `<aside>只供编辑查看</aside>` 这类内容**不会出现在阅览接口的响应 JSON 中**
（不是靠 CSS/前端隐藏）；阅览接口 `/api/bulletin/read/:id` 的投影只含
`title/bodyHtml/bodyHash/paragraphCount/...`，绝不返回 `draftContent` 与 `annotations`。
编辑台接口 `/api/bulletin/desk/handovers/:id` 才保留原稿与批注。浏览器端
`bulletin.js` 的审读渲染器还有第二道白名单 + 编辑私有块剔除防线。

### 接口（同源 `/api/bulletin`）

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/bulletin/handovers` | 编辑台分享：`{title, content, annotations[], parentId?}` → 201 交班摘要与 `url` |
| `GET /api/bulletin/read/:id?readerId=` | 审读侧实际交付资料（服务端清洗后的投影，含 `myReceipt`） |
| `POST /api/bulletin/read/:id/receipts` | 接班人提交已读：`{readerId?}` → 回执（同读者幂等） |
| `GET /api/bulletin/desk/handovers` | 编辑台交班列表与各自回执/已读状态（摘要） |
| `GET /api/bulletin/desk/handovers/:id` | 编辑台单次完整记录（含原稿与批注） |
| `GET /api/bulletin/desk/receipts/:receiptId` | 凭回执查关联的实读正文快照 |
| `POST /api/bulletin/desk/reset` | 清空全部交班记录（重新验收用） |

API 由 `frontend/server/bulletin-plugin.ts` 以 Vite 插件形式挂到 `npm run dev` 与
`npm run preview`，所以标准启动方式即自带后端；数据默认持久化在
`frontend/.runtime/bulletin-store.json`（可用环境变量 `BULLETIN_DATA_FILE` 覆盖）。
另有零依赖独立服务 `node backend/server.mjs`（托管 `frontend/` 静态页 + 同一套 API，
数据默认 `backend/runtime/bulletin-store.json`，可用 `PORT/HOST/BULLETIN_DATA_FILE` 调整），
`make backend` 即可启动。

### 验收

完整场景（短简报含 aside/批注、1800 段长简报、两个全新浏览器、原始响应核查、
更正后同名重发、回执联动与独立性）由 Playwright 脚本自动执行，最近一次 81/81 通过：

```bash
cd frontend && npm run dev          # 终端 1：启动 5173
PLAYWRIGHT_BROWSERS_PATH=/opt/s11-playwright-browsers \
  node /workspace/scripts/verify-bulletin.mjs   # 终端 2：验收
```

详见 [`scripts/VERIFICATION.md`](scripts/VERIFICATION.md) 与
[`scripts/artifacts/`](scripts/artifacts/)（响应原文、截图、报告 JSON）。

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 拦截规则 | `filtr` | 拦截规则 | 规则名称、匹配模式、生效范围 |
| 跨域白名单 | `domain` | 跨域白名单 | 域名、通配范围、协议限制 |
| 脚本标签 | `script` | 脚本标签 | 标签来源、脚本摘要、哈希校验 |
| CSP策略 | `csp` | CSP策略 | 策略名称、允许来源、报告端点 |
| 违规事件 | `violation` | 违规事件 | 受侵资源、违规类型、发生时刻 |
| 注入检测 | `inject` | 注入检测 | 检测规则、目标元素、检测时刻 |
| 沙箱隔离 | `sandbox` | 沙箱隔离 | 隔离标识、宿主页面、隔离等级 |
| 内嵌框架 | `iframe` | 内嵌框架 | 框架来源、权限声明、嵌套深度 |
| Cookie策略 | `cookie` | Cookie策略 | 站点范围、跨站行为、安全标记 |
| 重定向链 | `redirect` | 重定向链 | 起始URL、跳转次数、最终目标 |
| 表单提交 | `form` | 表单提交 | 表单编号、提交目标、字段加密 |
| 存储审计 | `storage` | 存储审计 | 存储类型、键名列表、数据体积 |
| Worker审查 | `worker` | Worker审查 | Worker脚本、消息端口、终止条件 |
| eval追踪 | `eval` | eval追踪 | 调用来源、参数预览、异常处理 |
| 导航策略 | `nav` | 导航策略 | 目标URL、打开方式、来源验证 |
| 协议检查 | `protoc` | 协议检查 | 请求URL、协议版本、证书链 |
| 资源哈希 | `hash` | 资源哈希 | 资源路径、算法名称、哈希数值 |
| 污点汇集 | `sink` | 污点汇集 | 汇点路径、来源分支、流经标记 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `script-guard-desk:entries` 这一项，或调用 `resetModule(模块)`。
