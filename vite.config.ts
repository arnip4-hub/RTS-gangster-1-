import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

// The release version, shown on the menu and in the credits for bug reports.
const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version as string;

export default defineConfig({
  // Where the game is served from: "/" for the desktop app and local runs, the
  // repository's subfolder for GitHub Pages (set by the Pages workflow).
  base: process.env.OG_BASE ?? '/',
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version) },
  server: { port: 5180, strictPort: false },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      output: {
        manualChunks(id) {
          const norm = id.replace(/\\/g, '/');
          if (norm.includes('/node_modules/three') || norm.includes('/node_modules/@wolffo/three-fire')) {
            return 'three-vendor';
          }
          if (
            norm.includes('/node_modules/react') ||
            norm.includes('/node_modules/scheduler') ||
            norm.includes('/node_modules/zustand')
          ) {
            return 'react-vendor';
          }
          if (norm.includes('/src/sim/')) {
            return 'sim-engine';
          }
          if (norm.includes('/public/art/city/sculpt/')) {
            return 'character-motions';
          }
          if (norm.includes('/src/render/')) {
            return 'city-render';
          }
        },
      },
    },
  },
});
