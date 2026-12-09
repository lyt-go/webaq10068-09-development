.PHONY: install frontend backend build verify-bulletin

install:
	cd frontend && npm ci

frontend:
	cd frontend && npm run dev

# 可选：零依赖独立服务，托管 frontend 交班页面并提供 /api/bulletin
backend:
	node backend/server.mjs

build:
	cd frontend && npm run build

# 交班端到端验收；需先在 5173 启动 frontend（或用 BASE_URL 指定）
# 可用 `make verify-bulletin PW_BROWSERS=/path/to/browsers` 覆盖浏览器目录
PW_BROWSERS ?= /opt/s11-playwright-browsers
verify-bulletin:
	PLAYWRIGHT_BROWSERS_PATH="$(PW_BROWSERS)" \
	BASE_URL="$${BASE_URL:-http://127.0.0.1:5173}" \
	node scripts/verify-bulletin.mjs
