// Assembles the GitHub Pages site:
//   _site/                      ← landing page (site/) + shared icons + README screenshots
//   _site/altstore-source.json  ← live SideStore / AltStore source feed from GitHub Releases
//   _site/demo/                 ← demo build of the real PWA (packages/web/dist, VITE_DEMO_MODE=true)
// Run `npm run build:pages` (builds the demo first) and preview with `npx serve _site`.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateAltStoreSourceFile } from './generate-altstore-source.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '_site');
const demoDist = join(root, 'packages/web/dist');

if (!existsSync(join(demoDist, 'index.html'))) {
  console.error('Demo build not found — run `npm run build:demo -w @miband-pulse/web` first.');
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

cpSync(join(root, 'site'), out, { recursive: true });
for (const f of ['icon.svg', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png']) {
  cpSync(join(root, 'packages/web/public', f), join(out, f));
}
cpSync(join(root, 'docs/screenshots'), join(out, 'screenshots'), { recursive: true });
cpSync(demoDist, join(out, 'demo'), { recursive: true });

await generateAltStoreSourceFile(join(out, 'altstore-source.json'));

// Unknown paths: send /demo/* deep links to the demo, everything else to the landing page.
writeFileSync(
  join(out, '404.html'),
  `<!doctype html><meta charset="utf-8"><title>MiBand Pulse</title><script>
var p = location.pathname;
var i = p.indexOf('/demo/');
location.replace(i >= 0 ? p.slice(0, i + 6) : '/miband-pulse/');
</script>`,
);
writeFileSync(join(out, '.nojekyll'), '');

console.log('Pages site assembled in _site/');
