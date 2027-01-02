// Build-time SEO generator for MiBand Pulse GitHub Pages site.
// Produces single-language static landing pages (/zh-tw/, /zh-cn/, /en/),
// reciprocal hreflang tags, SoftwareApplication + FAQPage JSON-LD,
// sitemap.xml, and robots.txt from the single-source site/index.html.

export const SITE_BASE_URL = 'https://cmwang.dev/miband-pulse';

export const LOCALE_SEO = {
  'zh-TW': {
    slug: 'zh-tw',
    htmlLang: 'zh-Hant',
    ogLocale: 'zh_TW',
    title: 'MiBand Pulse — 小米手環免費開源 App：WHOOP 風格恢復度、HRV、異常雷達與負荷',
    description:
      '免費開源的小米手環（Mi Band 9 / 10 / 11）進階健康分析手機 App（Android / iOS）。免訂閱體驗 WHOOP 風格恢復度、60 天 HRV 基準線、身體異常雷達、運動負荷、睡眠深度、體能年齡，以及選用自備金鑰（Bring Your Own AI）健康助手與飲食拍照記錄。',
    ogTitle: 'MiBand Pulse — 小米手環免費開源 App：WHOOP 風格恢復度、HRV 與運動負荷',
    ogDescription:
      '把小米手環（Mi Band 8 / 9 / 10 / 11）升級成免訂閱的 WHOOP 風格健康分析看板：夜間 HRV 恢復度、身體異常雷達、運動負荷、睡眠深度、VO₂ max 與選用自備 AI 健康助手。',
  },
  'zh-CN': {
    slug: 'zh-cn',
    htmlLang: 'zh-Hans',
    ogLocale: 'zh_CN',
    title: 'MiBand Pulse — 小米手环免费开源 App：WHOOP 风格恢复度、HRV、异常雷达与运动负载',
    description:
      '免费开源的小米手环（Mi Band 9 / 10 / 11）进阶健康分析手机 App（Android / iOS）。免订阅体验 WHOOP 风格恢复度、60 天 HRV 基线、身体异常雷达、运动负载、睡眠深度、体能年龄，以及可选自带密钥（Bring Your Own AI）健康助手与饮食拍照记录。',
    ogTitle: 'MiBand Pulse — 小米手环免费开源 App：WHOOP 风格恢复度、HRV 与运动负载',
    ogDescription:
      '把小米手环（Mi Band 8 / 9 / 10 / 11）升级成免订阅的 WHOOP 风格健康分析看板：夜间 HRV 恢复度、身体异常雷达、运动负载、睡眠深度、VO₂ max 与可选自带 AI 健康助手。',
  },
  en: {
    slug: 'en',
    htmlLang: 'en',
    ogLocale: 'en_US',
    title: 'MiBand Pulse — Free Open-Source WHOOP-Style Recovery, HRV & Strain App for Xiaomi Mi Band',
    description:
      'Turn your Xiaomi Smart Band (Mi Band 8 / 9 / 10 / 11) into a free, open-source WHOOP-style recovery, HRV, anomaly radar, strain, sleep depth & VO₂ max app on Android & iOS — plus optional Bring-Your-Own-AI insights and meal photo logging, with zero subscriptions.',
    ogTitle: 'MiBand Pulse — Free Open-Source WHOOP-Style Recovery, HRV & Strain App for Mi Band',
    ogDescription:
      'Free, open-source Android & iOS app for Xiaomi Smart Band Recovery, 60-day HRV baseline, Health Monitor Radar, TRIMP Strain, VO₂ max & optional Bring-Your-Own-AI assistant — zero subscriptions.',
  },
};

export const SUPPORTED_SITE_LOCALES = Object.keys(LOCALE_SEO);

function escapeHtmlAttr(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function escapeHtmlText(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function decodeHtmlEntities(text) {
  return String(text)
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&nbsp;', ' ');
}

function stripTagsToPlainText(html) {
  return decodeHtmlEntities(String(html).replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Strips elements inside <body> whose `lang` attribute belongs to another locale
 * (i.e. in SUPPORTED_SITE_LOCALES and !== keepLang), accurately handling nested
 * tags of the same name while preserving <script> and <style> blocks verbatim.
 */
export function stripOtherLangElements(html, keepLang) {
  const bodyMatch = /<body\b[^>]*>/i.exec(html);
  const bodyCloseIdx = html.lastIndexOf('</body>');
  if (!bodyMatch || bodyCloseIdx < 0) return html;

  const bodyStart = bodyMatch.index + bodyMatch[0].length;
  const prefix = html.slice(0, bodyStart);
  const body = html.slice(bodyStart, bodyCloseIdx);
  const suffix = html.slice(bodyCloseIdx);

  const otherLangs = new Set(SUPPORTED_SITE_LOCALES.filter((l) => l !== keepLang));
  const out = [];
  let i = 0;

  while (i < body.length) {
    const lt = body.indexOf('<', i);
    if (lt < 0) {
      out.push(body.slice(i));
      break;
    }
    if (lt > i) {
      out.push(body.slice(i, lt));
      i = lt;
    }

    // HTML comments
    if (body.startsWith('<!--', i)) {
      const end = body.indexOf('-->', i + 4);
      const next = end < 0 ? body.length : end + 3;
      out.push(body.slice(i, next));
      i = next;
      continue;
    }

    // Preserve <script> and <style> blocks verbatim
    const rawBlock = /^<(script|style)\b/i.exec(body.slice(i, i + 16));
    if (rawBlock) {
      const closeRe = new RegExp(`</${rawBlock[1]}\\s*>`, 'i');
      const m = closeRe.exec(body.slice(i));
      const next = m ? i + m.index + m[0].length : body.length;
      out.push(body.slice(i, next));
      i = next;
      continue;
    }

    const gt = body.indexOf('>', i + 1);
    if (gt < 0) {
      out.push(body.slice(i));
      break;
    }

    const tag = body.slice(i, gt + 1);
    const openMatch = /^<([a-zA-Z][a-zA-Z0-9-]*)\b([\s\S]*?)(\/?)>$/.exec(tag);
    if (openMatch && openMatch[3] !== '/') {
      const tagName = openMatch[1].toLowerCase();
      const attrs = openMatch[2];
      const langAttr = /\blang=["']([^"']+)["']/i.exec(attrs);
      if (langAttr && otherLangs.has(langAttr[1])) {
        // Walk forward until matching closing tag for this tagName
        let depth = 1;
        let scan = gt + 1;
        const tokenRe = new RegExp(`<(/?)(${tagName})(?:\\s[^>]*?)?(/?)>`, 'gi');
        tokenRe.lastIndex = scan;
        while (depth > 0) {
          const m = tokenRe.exec(body);
          if (!m) {
            scan = body.length;
            break;
          }
          if (m[1] === '/') {
            depth -= 1;
          } else if (m[3] !== '/') {
            depth += 1;
          }
          scan = m.index + m[0].length;
        }
        i = scan;
        continue;
      }
    }

    out.push(tag);
    i = gt + 1;
  }

  return prefix + out.join('') + suffix;
}

/**
 * Extracts visible FAQ Q&A pairs from `<details class="faq-item">` in single-locale HTML
 * so FAQPage JSON-LD always stays in 100% sync with visible on-page copy.
 */
export function extractFaqItems(singleLocaleHtml) {
  const items = [];
  const re =
    /<details\b[^>]*class="[^"]*\bfaq-item\b[^"]*"[^>]*>[\s\S]*?<summary[^>]*>([\s\S]*?)<\/summary>[\s\S]*?<p[^>]*>([\s\S]*?)<\/p>[\s\S]*?<\/details>/gi;
  let match;
  while ((match = re.exec(singleLocaleHtml)) !== null) {
    const question = stripTagsToPlainText(match[1]);
    const answer = stripTagsToPlainText(match[2]);
    if (question && answer) {
      items.push({ question, answer });
    }
  }
  return items;
}

export function buildHreflangTags() {
  return [
    `    <link rel="alternate" hreflang="zh-Hant" href="${SITE_BASE_URL}/zh-tw/" />`,
    `    <link rel="alternate" hreflang="zh-TW" href="${SITE_BASE_URL}/zh-tw/" />`,
    `    <link rel="alternate" hreflang="zh-Hans" href="${SITE_BASE_URL}/zh-cn/" />`,
    `    <link rel="alternate" hreflang="zh-CN" href="${SITE_BASE_URL}/zh-cn/" />`,
    `    <link rel="alternate" hreflang="en" href="${SITE_BASE_URL}/en/" />`,
    `    <link rel="alternate" hreflang="x-default" href="${SITE_BASE_URL}/" />`,
  ].join('\n');
}

export function buildJsonLdScript({ lang, version, pageUrl, faqItems }) {
  const meta = LOCALE_SEO[lang] ?? LOCALE_SEO.en;
  const graph = [
    {
      '@type': 'SoftwareApplication',
      name: 'MiBand Pulse',
      applicationCategory: 'HealthApplication',
      operatingSystem: 'Android, iOS',
      softwareVersion: String(version || '0.0.0').replace(/^v/i, ''),
      isAccessibleForFree: true,
      offers: {
        '@type': 'Offer',
        price: '0',
        priceCurrency: 'USD',
      },
      inLanguage: meta.htmlLang,
      url: pageUrl,
      downloadUrl: [
        'https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse',
        'https://apps.apple.com/app/id6853649802',
      ],
      installUrl: `${pageUrl}#start`,
      screenshot: `${SITE_BASE_URL}/og-image.png`,
      license: 'https://github.com/chiehmin/miband-pulse/blob/main/LICENSE',
      description: meta.description,
      author: {
        '@type': 'Person',
        name: 'Chieh-Min Wang',
        url: 'https://cmwang.dev',
      },
    },
  ];

  if (Array.isArray(faqItems) && faqItems.length > 0) {
    graph.push({
      '@type': 'FAQPage',
      inLanguage: meta.htmlLang,
      mainEntity: faqItems.map((item) => ({
        '@type': 'Question',
        name: item.question,
        acceptedAnswer: {
          '@type': 'Answer',
          text: item.answer,
        },
      })),
    });
  }

  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(
    /<\/script/gi,
    '<\\/script',
  );
  return `    <script type="application/ld+json">${json}</script>`;
}

/**
 * Enhances the root `/miband-pulse/` landing page HTML with hreflang links
 * and structured data while preserving full client-side 3-language switching.
 */
export function renderRootSeoHtml(html, { version }) {
  const faqItems = extractFaqItems(stripOtherLangElements(html, 'zh-TW'));
  return html
    .replace('    <!-- __SEO_HREFLANG__ -->', buildHreflangTags())
    .replace(
      '    <!-- __SEO_JSONLD__ -->',
      buildJsonLdScript({
        lang: 'zh-TW',
        version,
        pageUrl: `${SITE_BASE_URL}/`,
        faqItems,
      }),
    );
}

/**
 * Renders a pure single-language static HTML page for `/zh-tw/`, `/zh-cn/`, or `/en/`
 * with localized metadata, canonical URL, hreflang tags, JSON-LD, stripped other-locale
 * DOM nodes, and relative asset paths adjusted for one directory level deeper.
 */
export function renderLocaleSeoHtml(html, { lang, version }) {
  const meta = LOCALE_SEO[lang];
  if (!meta) {
    throw new Error(`Unsupported locale: ${lang}`);
  }
  const pageUrl = `${SITE_BASE_URL}/${meta.slug}/`;

  let out = html
    .replace(
      /<html\b[^>]*>/i,
      `<html lang="${meta.htmlLang}" data-lang="${lang}" data-fixed-lang="${lang}" data-asset-base="..">`,
    )
    .replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlText(meta.title)}</title>`)
    .replace(
      /<meta\s+name="description"[\s\S]*?\/>/i,
      `<meta name="description" content="${escapeHtmlAttr(meta.description)}" />`,
    )
    .replace(
      /<meta\s+property="og:title"[\s\S]*?\/>/i,
      `<meta property="og:title" content="${escapeHtmlAttr(meta.ogTitle)}" />`,
    )
    .replace(
      /<meta\s+property="og:description"[\s\S]*?\/>/i,
      `<meta property="og:description" content="${escapeHtmlAttr(meta.ogDescription)}" />`,
    )
    .replace(
      /<meta\s+property="og:url"[\s\S]*?\/>/i,
      `<meta property="og:url" content="${pageUrl}" />`,
    )
    .replace(
      /<meta\s+property="og:locale"[\s\S]*?\/>/i,
      `<meta property="og:locale" content="${meta.ogLocale}" />`,
    )
    .replace(
      /<meta\s+name="twitter:title"[\s\S]*?\/>/i,
      `<meta name="twitter:title" content="${escapeHtmlAttr(meta.ogTitle)}" />`,
    )
    .replace(
      /<meta\s+name="twitter:description"[\s\S]*?\/>/i,
      `<meta name="twitter:description" content="${escapeHtmlAttr(meta.ogDescription)}" />`,
    )
    .replace(
      /<link\s+rel="canonical"[\s\S]*?\/>/i,
      `<link rel="canonical" href="${pageUrl}" />`,
    );

  // Strip other locales from <body> so crawlers see pure single-language text
  out = stripOtherLangElements(out, lang);

  // Adjust relative `./` asset and sibling links for the one-level-deeper locale directory
  out = out.replace(/(\b(?:href|src|data-demo-base)=")\.\//g, '$1../');

  const faqItems = extractFaqItems(out);
  out = out
    .replace('    <!-- __SEO_HREFLANG__ -->', buildHreflangTags())
    .replace(
      '    <!-- __SEO_JSONLD__ -->',
      buildJsonLdScript({ lang, version, pageUrl, faqItems }),
    );

  return out;
}

export function buildSitemapXml({ lastmod, extraUrls = [] }) {
  const dateStr = lastmod || new Date().toISOString().slice(0, 10);
  const alternates = [
    `    <xhtml:link rel="alternate" hreflang="zh-Hant" href="${SITE_BASE_URL}/zh-tw/" />`,
    `    <xhtml:link rel="alternate" hreflang="zh-TW" href="${SITE_BASE_URL}/zh-tw/" />`,
    `    <xhtml:link rel="alternate" hreflang="zh-Hans" href="${SITE_BASE_URL}/zh-cn/" />`,
    `    <xhtml:link rel="alternate" hreflang="zh-CN" href="${SITE_BASE_URL}/zh-cn/" />`,
    `    <xhtml:link rel="alternate" hreflang="en" href="${SITE_BASE_URL}/en/" />`,
    `    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE_BASE_URL}/" />`,
  ].join('\n');

  const urls = [
    { loc: `${SITE_BASE_URL}/`, priority: '1.0', alternates },
    { loc: `${SITE_BASE_URL}/zh-tw/`, priority: '1.0', alternates },
    { loc: `${SITE_BASE_URL}/zh-cn/`, priority: '1.0', alternates },
    { loc: `${SITE_BASE_URL}/en/`, priority: '1.0', alternates },
    ...extraUrls,
    { loc: `${SITE_BASE_URL}/demo/`, priority: '0.6' },
  ];

  const entries = urls
    .map((u) =>
      [
        '  <url>',
        `    <loc>${u.loc}</loc>`,
        `    <lastmod>${dateStr}</lastmod>`,
        `    <priority>${u.priority}</priority>`,
        u.alternates || null,
        '  </url>',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
    entries,
    '</urlset>',
    '',
  ].join('\n');
}

export function buildRobotsTxt() {
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /miband-pulse/demo/nightly/',
    `Sitemap: ${SITE_BASE_URL}/sitemap.xml`,
    '',
  ].join('\n');
}
