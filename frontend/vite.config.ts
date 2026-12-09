import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { bulletinPlugin } from './server/bulletin-plugin'

// 各页面从本地数据服务读取记录，入口位于 src/api/local-service.ts。
// 现场简报交班（desk.html / reader.html）的服务端 API 由 bulletinPlugin 提供。
export default defineConfig({
  plugins: [vue(), bulletinPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    // 关掉自动打开页面：起服务时只打印地址，不拉起浏览器
    open: false,
    strictPort: false,
  },
  preview: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false,
  },
  build: {
    outDir: 'dist',
    rollupOptions: { input: { app: 'index.html', desk: 'desk.html', reader: 'reader.html' } },
    sourcemap: process.env.INTERNAL_DEBUG === '1' ? 'hidden' : false,
  },
})
