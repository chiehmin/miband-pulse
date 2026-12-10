import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: './',
  publicDir: path.resolve(__dirname, '../web/public'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@miband-pulse/core': path.resolve(__dirname, '../core/src/index.ts'),
      '@miband-pulse/web/styles.css': path.resolve(__dirname, '../web/src/index.css'),
      '@miband-pulse/web': path.resolve(__dirname, '../web/src/index.ts'),
    },
  },
  server: {
    port: 5174,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
