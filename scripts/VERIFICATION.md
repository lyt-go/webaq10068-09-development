# 现场简报交班 —— 端到端验收记录

验收脚本：[`verify-bulletin.mjs`](./verify-bulletin.mjs)（Playwright，两个独立
`chromium.launch()` 实例模拟“从未打开过编辑台的两个浏览器”）。

最近一次运行（对标准启动路径 `cd frontend && npm run dev`，即
`http://127.0.0.1:5173`，默认数据文件 `frontend/.runtime/bulletin-store.json`）：

```text
==== 验收结果：81/81 通过 ====
三个浏览器页面均无未捕获 JS 异常
```

结构化结果见 [`artifacts/verify-report.json`](./artifacts/verify-report.json)，
关键证据：

- `artifacts/reader-h1-response.json`：短简报阅览接口**实际响应体**（已清洗）。
- `artifacts/reader-h2-response.json`：1800 段长简报阅览接口**实际响应体**。
- `artifacts/reader-h2-body.html`：长简报交付正文快照（1800 个 `<p>`）。
- `artifacts/reader-h1.png` / `reader-h1-read.png`：接班人 A 阅览页（未读 / 已读）。
- `artifacts/reader-h2-head.png`：接班人 B 的 1800 段阅览页篇首。
- `artifacts/desk-list.png` / `desk-receipt-lookup.png`：编辑台交班列表与回执查正文。

## 复现方式

```bash
# 1. 启动标准开发服务（Vite + 内置交班 API 插件，监听 127.0.0.1:5173）
cd /workspace/frontend
npm ci        # 若 node_modules 已就绪可跳过
npm run dev

# 2. 另开终端运行验收（脚本开头会调用 /api/bulletin/desk/reset 清空旧记录；
#    脚本默认访问 http://127.0.0.1:5173，并自动回退到 /opt/s11-playwright-browsers）
node /workspace/scripts/verify-bulletin.mjs
# 或：make verify-bulletin
# 也可显式覆盖：BASE_URL=http://127.0.0.1:5173 PLAYWRIGHT_BROWSERS_PATH=/opt/s11-playwright-browsers \
#   node /workspace/scripts/verify-bulletin.mjs
```

也可以用独立服务（零依赖，数据落在 `backend/runtime/`）：

```bash
cd /workspace
node backend/server.mjs          # http://127.0.0.1:5173/desk.html
PLAYWRIGHT_BROWSERS_PATH=/opt/s11-playwright-browsers \
  BASE_URL=http://127.0.0.1:5173 node scripts/verify-bulletin.mjs
```

## 场景与断言对应

| 任务要求 | 脚本中的验证 |
| --- | --- |
| 短简报 + 1800 段长简报，标题均为“北岭步道” | 编辑台 UI 两次“核对并生成交班链接”，断言 H1/H2 标题、段落数 4（含私有块剔除后）/ 1800、不同记录 |
| 打开当次交班链接能读到篇首和篇末 | A/B 页面 DOM 与接口响应均断言 `SHORT_HEAD_7a21/SHORT_TAIL_5d90`、`LONG_HEAD_1800_a1/LONG_TAIL_1800_b2`；B 渲染 `#article p` 数量 = 1800 |
| 两个未打开过编辑台的浏览器分别访问两次交班 | 两次独立 `chromium.launch()` + 独立 context/读者标识；监听全部请求，断言导航历史中无 `/desk.html`；A、B 的 `readerId` 不同 |
| 查阅览页面响应中实际交付的资料 | 用 `page.waitForResponse` 抓取 `/api/bulletin/read/<id>` 原始响应文本落盘并断言：无 `<aside`、无 `只供编辑查看`、无批注文本/注释/结构化批注、无 `draftContent`/`annotations` 字段；标签只剩 `p/em/strong/br` |
| `<aside>只供编辑查看</aside>` 不能发给审读侧，只隐藏页面批注不算交班 | 服务端 `sanitizeBulletinHtml` 整树删除 aside 与批注块后才生成 `bodyHtml`；接口投影不含原稿；同时断言编辑台接口仍保留原稿与批注（分离） |
| 接班人打开第一份后，编辑更正第一份并另发同名交班稿 | A 打开 H1 后，编辑台填入更正版并再次分享得到 H3（序号 3、同名、不同 id/哈希）；A 刷新原链接仍是 H1 旧版（哈希不变、无更正标记） |
| 从原链接提交已读，编辑台凭回执查到关联实读正文 | A 在 H1 页点“提交已读”，POST 返回回执 `r_…` 且绑定 H1 交付哈希；编辑台 H1 卡片变已读并出现该回执；回执查询面板与 `GET /api/bulletin/desk/receipts/<rid>` 返回的 `bodyHtml` 与 H1 首次响应**逐字节一致** |
| 其他交班稿不随之改成已读 | 编辑台卡片与 `/api/bulletin/desk/handovers` 均断言 H2、H3 `read=false`、`receiptCount=0`；B 刷新 H2 仍显示未提交；同一读者重复提交幂等（H1 仅 1 条回执） |
| 编辑稿批注留在编辑台 | 结构化批注经编辑台表单添加，仅出现在编辑台与 desk 接口的 `annotations` 中；阅览接口与阅览页均不可见 |
| 旧标签页停在初始简报的问题 | 交班数据走服务端快照 + 列表 5 秒轮询/聚焦刷新；编辑台草稿另有 `storage` 事件跨标签页同步 |

## 其他已验证路径

- `npm run build`（含 `vue-tsc --noEmit`）通过，产物含 `desk.html`、`reader.html` 及打包后的
  `desk/reader/bulletin` 资源。
- `npm run preview` 下 Vite 插件的 `configurePreviewServer` 同样挂载 `/api/bulletin`，
  已冒烟验证建稿、清洗、阅览接口与哈希资源 200。
- `node backend/server.mjs` 独立静态服务 + API 已冒烟验证（含 `/read/<id>` 短链与回执查询）。
