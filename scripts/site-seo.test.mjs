import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { getGuideSitemapUrls, renderGuideHtml, SEO_GUIDES } from './site-guides.mjs';
import {
  buildRobotsTxt,
  buildSitemapXml,
  extractFaqItems,
  LOCALE_SEO,
  renderLocaleSeoHtml,
  renderRootSeoHtml,
  SITE_BASE_URL,
  stripOtherLangElements,
  SUPPORTED_SITE_LOCALES,
} from './site-seo.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const siteHtml = readFileSync(join(root, 'site/index.html'), 'utf8');

function extractVisibleBody(html) {
  const m = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html);
  if (!m) return '';
  return m[1]
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
}

function parseJsonLd(html) {
  const m = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/i.exec(html);
  expect(m, 'JSON-LD script tag missing').not.toBeNull();
  return JSON.parse(m[1]);
}

describe('Build-time multi-language SEO generation (scripts/site-seo.mjs)', () => {
  it('strips nested tags inside non-active language spans without breaking sibling markup', () => {
    const sample =
      '<body><h2><span lang="zh-TW">準備<wbr /><span style="white-space: nowrap">小米手環</span>嗎？</span>' +
      '<span lang="zh-CN">准备<wbr /><span style="white-space: nowrap">小米手环</span>吗？</span>' +
      '<span lang="en">Ready for <span>Mi Band</span>?</span></h2></body>';

    expect(stripOtherLangElements(sample, 'zh-TW')).toBe(
      '<body><h2><span lang="zh-TW">準備<wbr /><span style="white-space: nowrap">小米手環</span>嗎？</span></h2></body>',
    );
    expect(stripOtherLangElements(sample, 'en')).toBe(
      '<body><h2><span lang="en">Ready for <span>Mi Band</span>?</span></h2></body>',
    );
  });

  it('enhances root landing page with reciprocal hreflang tags and valid JSON-LD', () => {
    const rendered = renderRootSeoHtml(siteHtml, { version: '0.2.7' });
    expect(rendered).not.toContain('__SEO_HREFLANG__');
    expect(rendered).not.toContain('__SEO_JSONLD__');
    expect(rendered).toContain(`hreflang="zh-Hant" href="${SITE_BASE_URL}/zh-tw/"`);
    expect(rendered).toContain(`hreflang="zh-Hans" href="${SITE_BASE_URL}/zh-cn/"`);
    expect(rendered).toContain(`hreflang="en" href="${SITE_BASE_URL}/en/"`);
    expect(rendered).toContain(`hreflang="x-default" href="${SITE_BASE_URL}/"`);

    const ld = parseJsonLd(rendered);
    expect(ld['@context']).toBe('https://schema.org');
    const app = ld['@graph'].find((n) => n['@type'] === 'SoftwareApplication');
    const faq = ld['@graph'].find((n) => n['@type'] === 'FAQPage');
    expect(app.name).toBe('MiBand Pulse');
    expect(app.softwareVersion).toBe('0.2.7');
    expect(app.offers.price).toBe('0');
    expect(faq.mainEntity).toHaveLength(6);
  });

  for (const lang of SUPPORTED_SITE_LOCALES) {
    it(`generates a pure single-language static page for ${lang}`, () => {
      const meta = LOCALE_SEO[lang];
      const rendered = renderLocaleSeoHtml(siteHtml, { lang, version: '0.2.7' });
      const visibleBody = extractVisibleBody(rendered);

      expect(rendered).toContain(
        `<html lang="${meta.htmlLang}" data-lang="${lang}" data-fixed-lang="${lang}" data-asset-base="..">`,
      );
      expect(rendered).toContain(`<link rel="canonical" href="${SITE_BASE_URL}/${meta.slug}/" />`);
      expect(rendered).toContain(`<meta property="og:locale" content="${meta.ogLocale}" />`);
      expect(rendered).toContain(`<title>${meta.title.replaceAll('&', '&amp;')}</title>`);

      // Zero non-target language spans left in visible body
      for (const other of SUPPORTED_SITE_LOCALES.filter((l) => l !== lang)) {
        const leaked = visibleBody.match(new RegExp(`(?<![-\\w])lang="${other}"`, 'g')) ?? [];
        expect(leaked, `leaked lang="${other}" in ${lang} page`).toHaveLength(0);
      }

      // Target language spans remain intact & FAQ extracts 6 clean items
      const kept = visibleBody.match(new RegExp(`(?<![-\\w])lang="${lang}"`, 'g')) ?? [];
      expect(kept.length).toBeGreaterThan(100);
      const faqItems = extractFaqItems(rendered);
      expect(faqItems).toHaveLength(6);

      // Relative links adjusted for subdirectory while non-attribute relative paths stay intact
      expect(rendered).toContain('href="../icon.svg"');
      expect(rendered).toContain('data-demo-base="../demo/"');
      expect(rendered).toContain('src="../screenshots/ai-chat.png"');
      expect(rendered).toContain('src="../screenshots/ai-settings.png"');
      expect(rendered).not.toContain('href="./demo/"');
      expect(rendered).not.toContain('src="./screenshots/');
      expect(
        renderLocaleSeoHtml('<html lang="zh-Hant"><head></head><body><pre>./data:/app/data</pre></body></html>', {
          lang,
          version: '0.2.7',
        }),
      ).toContain('./data:/app/data');

      // Language switcher dropdown options stay intact so users can switch locales
      expect(rendered).toContain('data-lang-option="zh-TW"');
      expect(rendered).toContain('data-lang-option="zh-CN"');
      expect(rendered).toContain('data-lang-option="en"');

      // JSON-LD matches page locale
      const ld = parseJsonLd(rendered);
      const app = ld['@graph'].find((n) => n['@type'] === 'SoftwareApplication');
      const faq = ld['@graph'].find((n) => n['@type'] === 'FAQPage');
      expect(app.url).toBe(`${SITE_BASE_URL}/${meta.slug}/`);
      expect(app.inLanguage).toBe(meta.htmlLang);
      expect(faq.inLanguage).toBe(meta.htmlLang);
      expect(faq.mainEntity).toHaveLength(6);
      for (let i = 0; i < faqItems.length; i += 1) {
        expect(faq.mainEntity[i].name).toBe(faqItems[i].question);
        expect(faq.mainEntity[i].acceptedAnswer.text).toBe(faqItems[i].answer);
        expect(faq.mainEntity[i].acceptedAnswer.text).not.toMatch(/<[a-z]|&(?:amp|lt|gt|quot);/i);
      }
    });
  }

  it('builds a valid multilingual sitemap.xml (including guides) and robots.txt', () => {
    const sitemap = buildSitemapXml({ lastmod: '2026-12-16', extraUrls: getGuideSitemapUrls() });
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/</loc>`);
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/zh-tw/</loc>`);
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/zh-cn/</loc>`);
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/en/</loc>`);
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/zh-tw/guides/mi-band-whoop-alternative/</loc>`);
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/zh-cn/guides/mi-band-whoop-alternative/</loc>`);
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/en/guides/mi-band-whoop-alternative/</loc>`);
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/zh-tw/guides/mi-band-hrv-apple-health/</loc>`);
    expect(sitemap).toContain(`<loc>${SITE_BASE_URL}/demo/</loc>`);
    expect(sitemap).not.toContain('/demo/nightly/');
    expect(sitemap).toContain('xhtml:link rel="alternate" hreflang="zh-Hant"');

    const robots = buildRobotsTxt();
    expect(robots).toContain('Disallow: /miband-pulse/demo/nightly/');
    expect(robots).toContain(`Sitemap: ${SITE_BASE_URL}/sitemap.xml`);
  });

  it('generates localized SEO guide pages with Article + BreadcrumbList JSON-LD and hreflang', () => {
    expect(SEO_GUIDES).toHaveLength(2);
    for (const guide of SEO_GUIDES) {
      for (const lang of SUPPORTED_SITE_LOCALES) {
        const meta = LOCALE_SEO[lang];
        const html = renderGuideHtml({ guide, lang });
        const expectedUrl = `${SITE_BASE_URL}/${meta.slug}/guides/${guide.slug}/`;
        expect(html).toContain(`<link rel="canonical" href="${expectedUrl}" />`);
        expect(html).toContain(`hreflang="zh-Hant" href="${SITE_BASE_URL}/zh-tw/guides/${guide.slug}/"`);
        expect(html).toContain(`hreflang="zh-Hans" href="${SITE_BASE_URL}/zh-cn/guides/${guide.slug}/"`);
        expect(html).toContain(`hreflang="en" href="${SITE_BASE_URL}/en/guides/${guide.slug}/"`);
        expect(html).toContain(`../../../screenshots/${lang}/`);
        const ld = parseJsonLd(html);
        const article = ld['@graph'].find((n) => n['@type'] === 'Article');
        const crumbs = ld['@graph'].find((n) => n['@type'] === 'BreadcrumbList');
        expect(article.mainEntityOfPage).toBe(expectedUrl);
        expect(article.inLanguage).toBe(meta.htmlLang);
        expect(crumbs.itemListElement).toHaveLength(2);
      }
    }
  });
});
