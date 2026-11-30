import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

// The counter app must load with no network: the service worker precaches the app shell.
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt', // never reload mid-sale; the cashier accepts the update between sales
      manifest: {
        name: 'Hola POS',
        short_name: 'Hola POS',
        start_url: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#147b61',
        icons: [],
      },
      workbox: { navigateFallback: '/index.html' },
    }),
  ],
  server: { port: 5174 },
})
