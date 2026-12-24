import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { CANVAS_ICON_IDS } from './src/canvas-engine/icons/canvasIconIds.js'

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  // Source maps for readable error stacks in PostHog. desktop-mac uploads them, then
  // scripts/upload-sourcemaps.mjs deletes them and their sourceMappingURL lines before packing.
  build: {
    sourcemap: process.env.A6_SOURCEMAPS === '1',
  },
  server: {
    host: '127.0.0.1',
    port: 7340,
    strictPort: true,
    watch: {
      ignored: ['**/test-results/**', '**/playwright-report/**', '**/*.sqlite*'],
    },
  },
  optimizeDeps: {
    entries: ['index.html'],
    exclude: [
      ...CANVAS_ICON_IDS.map((id) => `lucide-react/dist/esm/icons/${id}.mjs`),
      'lucide-react/dist/esm/icons/house.mjs',
    ],
  },
})
