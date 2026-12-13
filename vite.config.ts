import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { claudeLocal } from './server/claudePlugin'

export default defineConfig({
  // Prepared up front: it is first needed inside the rebuild worker, and finding it
  // there mid-session would make the dev server reload the page and lose the open image.
  optimizeDeps: { include: ['@anthropic-ai/sdk'] },
  plugins: [react(), tailwindcss(), claudeLocal()],
})
