import { defineConfig } from 'vite'

// The desktop companion's humanoid view, built on its own into public/humanoid.js.
//
// public/pet.html is a plain page with no module loader (Electron loads it from
// file://), so the body renderer has to arrive as one classic script. It is bundled
// separately from the desktop window so the companion does not pay for React, and it
// is written straight into public/ because that is where pet.html loads its scripts
// from. Nothing else in public/ is touched: pet.html decides when to add the tag, so
// a companion showing the pet face never downloads this file.
export default defineConfig({
  build: {
    outDir: '../public',
    emptyOutDir: false,
    target: 'chrome120',
    minify: true,
    sourcemap: false,
    lib: {
      entry: 'src/pet-form.ts',
      formats: ['iife'],
      name: 'HelixFormBundle',
      fileName: () => 'humanoid.js'
    }
  }
})
