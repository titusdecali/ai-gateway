import { defineConfig } from 'vitest/config'
import vue from '@vitejs/plugin-vue'

// In dev, Vite serves the dashboard and sends API calls to a running gateway.
// The gateway's default port is 8787. GW_DEV_URL points at another one, such as http://localhost:8790.
const gateway = process.env.GW_DEV_URL ?? 'http://localhost:8787'

// The gateway refuses a write whose Origin is not its own, so the proxy sends the gateway's origin.
const toGateway = {
  target: gateway,
  changeOrigin: true,
  configure(proxy: { on(event: 'proxyReq', fn: (req: { setHeader(name: string, value: string): void }) => void): void }) {
    proxy.on('proxyReq', (req) => req.setHeader('origin', new URL(gateway).origin))
  },
}

export default defineConfig({
  // The gateway serves the build under /admin.
  base: '/admin/',
  plugins: [vue()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // No inline scripts or data-URL modules: the gateway's content security policy allows 'self' only.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  server: {
    proxy: { '/admin/api': toGateway, '/v1': toGateway },
  },
  test: {
    environment: 'happy-dom',
    include: ['test/**/*.test.ts'],
  },
})
