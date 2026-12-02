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
        // PLACEHOLDER icons (scripts/make-placeholder-icons.mjs) until real branding exists.
        // Full-bleed with the mark inside the safe zone, so the same files serve as maskable.
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: { navigateFallback: '/index.html' },
    }),
  ],
  server: { port: 5174 },
})
