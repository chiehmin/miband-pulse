import { execFileSync, execSync } from 'node:child_process';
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

function resolveNightlyBase(fallbackBase: string): string {
  const resolverPath = path.resolve(__dirname, '../../scripts/resolve-nightly-version.mjs');
  if (fs.existsSync(resolverPath)) {
    return execFileSync(process.execPath, [resolverPath], { encoding: 'utf8' }).trim();
  }
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(fallbackBase.trim());
  return match ? `${match[1]}.${match[2]}.${Number(match[3]) + 1}` : fallbackBase;
}

function resolveAppVersion(): string {
  if (process.env.VITE_APP_VERSION) {
    return process.env.VITE_APP_VERSION.replace(/^v/i, '');
  }
  const base = (rootPkg.version || '0.2.1').replace(/^v/i, '');
  if (process.env.VITE_NIGHTLY_BUILD === 'true') {
    const nightlyBase = resolveNightlyBase(base);
    let sha = 'local';
    try {
      sha = execSync('git rev-parse --short=7 HEAD', {
        cwd: path.resolve(__dirname, '../..'),
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .toString()
        .trim();
    } catch {
      // fallback to local
    }
    return `${nightlyBase}-nightly+${sha || 'local'}`;
  }
  return base;
}

const appVersion = resolveAppVersion();
const distributionChannel = (process.env.VITE_DISTRIBUTION_CHANNEL || '').trim().toLowerCase();

export default defineConfig({
  base: process.env.VITE_BASE_PATH || '/',
  plugins: [react(), tailwindcss()],
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
    'import.meta.env.VITE_DISTRIBUTION_CHANNEL': JSON.stringify(distributionChannel),
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: process.env.VITE_OUT_DIR || 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react-dom') || id.includes('node_modules/react/')) {
            return 'vendor-react';
          }
          if (id.includes('node_modules/lucide-react')) {
            return 'vendor-icons';
          }
          return undefined;
        },
      },
    },
  },
});
