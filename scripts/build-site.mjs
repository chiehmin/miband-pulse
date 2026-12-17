// Assembles the GitHub Pages site:
//   _site/                      ← landing page (site/) + shared icons + README screenshots
//   _site/altstore-source.json  ← live AltStore source feed from GitHub Releases
//   _site/demo/                 ← stable demo build of the real PWA (packages/web/dist)
//   _site/demo/nightly/         ← nightly demo build from main (packages/web/dist-nightly)
// Run `npm run build:pages` (builds both demos first) and preview with `npx serve _site`.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateAltStoreSourceFile } from './generate-altstore-source.mjs';
import { getGuideSitemapUrls, renderGuideHtml, SEO_GUIDES } from './site-guides.mjs';
import {
  buildRobotsTxt,
  buildSitemapXml,
  LOCALE_SEO,
  renderLocaleSeoHtml,
  renderRootSeoHtml,
  SUPPORTED_SITE_LOCALES,
} from './site-seo.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '_site');
const demoDist = join(root, 'packages/web/dist');
const nightlyDemoDist = join(root, 'packages/web/dist-nightly');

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
mkdirSync(join(out, 'screenshots'), { recursive: true });
for (const shot of ['desktop-today.png', 'today.png', 'trends.png', 'activity.png', 'settings.png']) {
  cpSync(join(root, 'docs/screenshots', shot), join(out, 'screenshots', shot));
}
cpSync(demoDist, join(out, 'demo'), { recursive: true });
const demoIndexPath = join(out, 'demo/index.html');
const demoHtml = readFileSync(demoIndexPath, 'utf8');
if (!demoHtml.includes('rel="canonical"')) {
  writeFileSync(
    demoIndexPath,
    demoHtml.replace(
      '</head>',
      '    <link rel="canonical" href="https://cmwang.dev/miband-pulse/demo/" />\n  </head>',
    ),
  );
}
if (existsSync(join(nightlyDemoDist, 'index.html'))) {
  cpSync(nightlyDemoDist, join(out, 'demo/nightly'), { recursive: true });
  const nightlyIndexPath = join(out, 'demo/nightly/index.html');
  const nightlyHtml = readFileSync(nightlyIndexPath, 'utf8');
  if (!nightlyHtml.includes('name="robots"')) {
    writeFileSync(
      nightlyIndexPath,
      nightlyHtml.replace('</head>', '    <meta name="robots" content="noindex, follow" />\n  </head>'),
    );
  }
}

const { latestRelease } = await generateAltStoreSourceFile(join(out, 'altstore-source.json'), {
  latestReleaseOutputPath: join(out, 'latest-release.json'),
  nightlyOutputPath: join(out, 'altstore-nightly-source.json'),
});

// Bake latest direct APK / IPA download URLs & version into the built landing page HTML
// so visitors get zero-latency direct downloads even if GitHub's client API is rate-limited.
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const fallbackVersion = String(rootPkg.version || '0.0.0').replace(/^v/i, '');
const resolvedVersion = latestRelease.version || fallbackVersion;
const apkVersion = latestRelease.apkVersion || resolvedVersion;
const ipaVersion = latestRelease.ipaVersion || resolvedVersion;
// Fall back to the GitHub Releases page instead of fabricating a potentially 404 direct asset URL
// if the latest release hasn't attached an APK or IPA yet.
const apkUrl = latestRelease.apkUrl || latestRelease.releaseUrl;
const ipaUrl = latestRelease.ipaUrl || latestRelease.releaseUrl;

const builtIndexPath = join(out, 'index.html');
let indexHtml = readFileSync(builtIndexPath, 'utf8');
indexHtml = indexHtml
  .replaceAll('__LATEST_APK_URL__', apkUrl)
  .replaceAll('__LATEST_IPA_URL__', ipaUrl)
  .replaceAll('__LATEST_APK_VERSION__', `v${apkVersion}`)
  .replaceAll('__LATEST_IPA_VERSION__', `v${ipaVersion}`);

// Write SEO-enhanced root landing page + pure single-language static pages (/zh-tw/, /zh-cn/, /en/)
writeFileSync(builtIndexPath, renderRootSeoHtml(indexHtml, { version: resolvedVersion }), 'utf8');
for (const lang of SUPPORTED_SITE_LOCALES) {
  const slug = LOCALE_SEO[lang].slug;
  const dir = join(out, slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'index.html'),
    renderLocaleSeoHtml(indexHtml, { lang, version: resolvedVersion }),
    'utf8',
  );

  for (const guide of SEO_GUIDES) {
    const guideDir = join(dir, 'guides', guide.slug);
    mkdirSync(guideDir, { recursive: true });
    writeFileSync(join(guideDir, 'index.html'), renderGuideHtml({ guide, lang }), 'utf8');
  }
}

writeFileSync(
  join(out, 'sitemap.xml'),
  buildSitemapXml({ extraUrls: getGuideSitemapUrls() }),
  'utf8',
);
writeFileSync(join(out, 'robots.txt'), buildRobotsTxt(), 'utf8');

// Unknown paths: send /demo/nightly/* to the nightly demo, /demo/* to the stable demo,
// and everything else to the landing page.
writeFileSync(
  join(out, '404.html'),
  `<!doctype html><meta charset="utf-8"><title>MiBand Pulse</title><script>
var p = location.pathname;
var n = p.indexOf('/demo/nightly/');
if (n >= 0) {
  location.replace(p.slice(0, n + 14));
} else {
  var i = p.indexOf('/demo/');
  location.replace(i >= 0 ? p.slice(0, i + 6) : '/miband-pulse/');
}
</script>`,
);
writeFileSync(join(out, '.nojekyll'), '');

console.log('Pages site assembled in _site/ (including /zh-tw/, /zh-cn/, /en/, sitemap.xml, robots.txt)');
