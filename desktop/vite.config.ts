import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Electron loads this from file://, so: relative base, one classic (non-module)
// script, no code splitting. scripts/postbuild.mjs adds the shared avatar files.
export default defineConfig({
  base: './',
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'helix-classic-script',
      enforce: 'post',
      transformIndexHtml(html) {
        return html.replace(/<script type="module" crossorigin/g, '<script defer').replace(/ crossorigin/g, '')
      },
    },
  ],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    sourcemap: false,
    target: 'chrome120',
    rollupOptions: {
      output: {
        format: 'iife',
        entryFileNames: 'assets/desktop.js',
        assetFileNames: 'assets/[name][extname]',
      },
    },
  },
})
