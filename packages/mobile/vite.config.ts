import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootPkg = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'),
) as { version?: string };
const appVersion = (process.env.VITE_APP_VERSION || rootPkg.version || '0.1.9').replace(/^v/i, '');

export default defineConfig({
  base: './',
  publicDir: path.resolve(__dirname, '../web/public'),
  plugins: [react(), tailwindcss()],
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
  },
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
