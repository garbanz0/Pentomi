import tailwindcss from '@tailwindcss/vite'
import { pentomi } from '../../packages/vite-plugin/src/index.ts'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [
    pentomi({ 'src/Player.tsx': ['PlayButton', 'AlbumArt'] }, { demo: process.env.PENTOMI_SONORA_DEMO === '1' }),
    react(),
    tailwindcss(),
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    // The Mac playground can miss the save following an editor's atomic file replacement.
    watch: process.platform === 'darwin' ? { usePolling: true, interval: 200 } : undefined,
  },
})
