import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [vue(), tailwindcss()],
  server: {
    proxy: {
      // 开发环境经 Vite 服务端转发 Free Dictionary API：
      // 规避浏览器直连时的 CORS / 本机代理问题，生产构建仍直连官方 API
      '/dict-api': {
        target: 'https://api.dictionaryapi.dev',
        changeOrigin: true,
        rewrite: (p) => p.replace(/^\/dict-api/, '/api/v2/entries/en'),
      },
    },
  },
})
