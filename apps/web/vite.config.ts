/// <reference types="vitest/config" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { port: 5173, proxy: { '/v1': 'http://localhost:3001', '/health': 'http://localhost:3001' } },
  // Screen tests render the whole app; the first one in a file also loads every screen, which can pass 5 s on a busy machine.
  test: { environment: 'jsdom', css: false, testTimeout: 20_000 },
})
