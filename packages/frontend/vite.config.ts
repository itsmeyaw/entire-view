import { defineConfig } from 'vite'
import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('.', import.meta.url)),
    },
  },
  server: {
    proxy: {
      // tRPC HTTP endpoint (queries/mutations + the onSnapshot SSE
      // subscription) is served by the Bun server; Vite proxies it in dev.
      '/trpc': {
        target: 'http://127.0.0.1:4517',
        changeOrigin: true,
      },
    },
  },
})
