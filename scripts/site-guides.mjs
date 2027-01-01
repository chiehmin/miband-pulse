// Generates localized long-tail SEO guide pages under
// _site/{zh-tw,zh-cn,en}/guides/{guide-slug}/index.html
// with reciprocal hreflang, Article + BreadcrumbList JSON-LD,
// localized screenshots, and matching dark/light visual styling.

import { LOCALE_SEO, SITE_BASE_URL, SUPPORTED_SITE_LOCALES } from './site-seo.mjs';

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export const SEO_GUIDES = [
  {
    slug: 'mi-band-whoop-alternative',
    publishedDate: '2026-12-16',
    locales: {
      'zh-TW': {
        title: '小米手環可以當免費版 WHOOP 用嗎？Mi Band 9 / 10 / 11 恢復度、HRV 與運動負荷實測對比',
        description:
          '不想每年花數千元訂閱 WHOOP？用 Xiaomi Smart Band 9 / 10 / 11 搭配免費開源 App「MiBand Pulse」，直接用夜間 HRV、靜息心率、血氧與睡眠算恢復度、身體異常雷達、運動負荷與體能年齡。',
        eyebrow: '實測指南 · WHOOP 免訂閱替代思路',
        h1: '小米手環可以當免費版 WHOOP 用嗎？恢復度、HRV 與運動負荷完整對比',
        lead: '很多人喜歡 WHOOP 與 Bevel 的「每日恢復度、運動負荷、60 天 HRV 基準與生病預警」思路，但對每年高達數千元的訂閱費卻步。其實新款小米手環（Mi Band 9 / 10 / 11）硬體感測器早已能測出夜間 HRV、連續心率、血氧與睡眠分期——缺的只是把這些原始數據轉成可行動建議的軟體。',
        breadcrumbHome: 'MiBand Pulse 首頁',
        breadcrumbGuide: '小米手環 WHOOP 替代指南',
        shotCaption1: 'MiBand Pulse 今日總覽：以 60 天個人基準計算恢復度、運動負荷、睡眠分數與身體異常雷達。',
        shotCaption2: '活動與訓練分頁：每週運動量平衡（ACWR）、平地跑步／快走海拔校正 VO₂ max 與體能年齡。',
        sections: [
          {
            heading: '為什麼原廠小米運動健康不夠用？',
            paragraphs: [
              '小米手環 11、10 Pro、9 等穿戴裝置的續航動輒 14–21 天、售價只要台幣千元左右，還會自動記錄整夜 HRV、靜息心率、每分鐘心率、血氧 SpO₂、睡眠分期與運動明細。但打開官方「小米運動健康（Mi Fitness）」，介面仍以單日步數與睡眠總分為核心，缺少三個運動族群最在意的功能：',
            ],
            bullets: [
              '沒有對照個人 60 天基準線的「今日恢復度（Recovery）」與 7 日 HRV 狀態判斷',
              '沒有把過度疲勞、發炎或感冒前兆提前 1–2 天標出來的「身體異常雷達」',
              '沒有心血管負荷（TRIMP）、每週訓練量平衡（ACWR）與今日建議運動區間',
            ],
          },
          {
            heading: 'WHOOP vs. 小米手環 + MiBand Pulse 客觀對比',
            paragraphs: [
              '下面直接列出兩者在硬體成本、訂閱費、指標透明度與真實限制上的差異，方便你評估哪種組合更適合自己：',
            ],
            table: {
              headers: ['比較項目', 'WHOOP（訂閱制）', '小米手環 9/10/11 + MiBand Pulse'],
              rows: [
                ['硬體與年費', '高單價年費訂閱（約 US$239+/年）', '手環一次買斷 + App 免費開源（$0/年）'],
                ['續航與螢幕', '無螢幕、約 4–14 天續航', 'AMOLED 螢幕＋NFC 門禁／悠遊卡，續航 14–21 天'],
                ['每日恢復度（Recovery）', '專有黑箱演算法', '公開公式：夜間 ln(HRV) 45% + 靜息心率 30% + 睡眠 25%（60 天基準）'],
                ['異常預警（Health Monitor）', '支援五項夜間指標偏離警示', '支援 4 維 MAD 抗干擾雷達（RHR / HRV / 血氧 / 呼吸頻率）+ 跨時區防誤報'],
                ['運動負荷與訓練平衡', 'Strain 0–21 指標', '分性別 Banister TRIMP（0–21）+ EWMA 每週 ACWR 平衡 + 今日建議區間'],
                ['演算法與資料隱私', '閉源、資料存於廠商雲端', '100% 開源可查、手機本機 SQLite 運算、零第三方健康伺服器'],
              ],
            },
          },
          {
            heading: '誠實說明：小米手環有哪些限制？',
            paragraphs: [
              '把小米手環搭配 MiBand Pulse 當作 WHOOP 的輕量免訂閱替代方案非常實用，但我們也必須老實講清楚硬體與生態的邊界：',
            ],
            bullets: [
              'MiBand Pulse 讀取的是小米手環同步到小米雲端的原始分鐘級心率與夜間 HRV，無法憑空突破手環本身的光學感測器上限（手環務必配戴貼合，避免睡覺鬆動）。',
              '並非所有舊款手環都有夜間 HRV（建議 Xiaomi Smart Band 9 / 10 / 11 或支援睡眠 HRV 的小米手錶）。',
              '本工具屬於開源運動健康自我追蹤軟體，並非醫療器材，無法取代專業醫療診斷或醫療級心電圖（ECG）。',
            ],
          },
          {
            heading: '三分鐘快速上手（Android & iOS 免架伺服器）',
            paragraphs: [
              'MiBand Pulse 是獨立運作的手機 App，不需要架 NAS 或伺服器，也不經任何開發者中繼站：',
            ],
            bullets: [
              'Android：推薦前往 Google Play 商店安裝（享自動更新）；無商店裝置也可於官網直接下載正式簽章 APK 手動安裝。',
              'iOS：推薦前往 App Store 直接安裝（享自動更新）；如需手動安裝，也可於官網下載未簽章 IPA 並自行以 Sideloadly 安裝。',
              '打開「設定 → 小米運動健康帳號」登入（支援台灣/新加坡、中國大陸、歐洲、美國等全區），幾秒內拉出今日數據，背景自動補齊 60 天基準線。',
            ],
          },
        ],
        ctaTitle: '先不登入也能直接滑滑看完整介面',
        ctaDesc: '開啟免登入線上 Demo（支援一鍵預覽「異常警示日」與 7/30 天趨勢），或回到首頁下載 Android（Google Play）／ iOS（App Store）版。',
        ctaDemo: '開啟繁中線上 Demo',
        ctaDownload: '前往下載 App',
        relatedLabel: '延伸閱讀：',
        relatedSlug: 'mi-band-hrv-apple-health',
        relatedTitle: 'iPhone 用戶必看：解決小米手環夜間 HRV 無法同步到 Apple Health 的方法',
      },
      'zh-CN': {
        title: '小米手环可以当免费版 WHOOP 用吗？Mi Band 9 / 10 / 11 恢复度、HRV 与运动负载实测对比',
        description:
          '不想每年花一两千元订阅 WHOOP？用 Xiaomi Smart Band 9 / 10 / 11 搭配免费开源 App「MiBand Pulse」，直接用夜间 HRV、静息心率、血氧与睡眠算恢复度、身体异常雷达、运动负载与体能年龄。',
        eyebrow: '实测指南 · WHOOP 免订阅替代思路',
        h1: '小米手环可以当免费版 WHOOP 用吗？恢复度、HRV 与运动负载完整对比',
        lead: '很多人喜欢 WHOOP 和 Bevel 的「每日恢复度、运动负载、60 天 HRV 基线与生病预警」思路，但对每年高昂的订阅费却步。其实新款小米手环（Mi Band 9 / 10 / 11）硬件传感器早已能测出夜间 HRV、连续心率、血氧和睡眠分期——缺的只是把这些原始数据转成可执行建议的软件。',
        breadcrumbHome: 'MiBand Pulse 首页',
        breadcrumbGuide: '小米手环 WHOOP 替代指南',
        shotCaption1: 'MiBand Pulse 今日总览：以 60 天个人基线计算恢复度、运动负荷、睡眠评分与身体异常雷达。',
        shotCaption2: '活动与训练页面：每周运动量平衡（ACWR）、平地跑步／快走海拔校正 VO₂ max 与体能年龄。',
        sections: [
          {
            heading: '为什么官方小米运动健康不够用？',
            paragraphs: [
              '小米手环 11、10 Pro、9 等穿戴设备续航动辄 14–21 天、价格只要两三百元，还会自动记录整夜 HRV、静息心率、每分钟心率、血氧 SpO₂、睡眠分期与运动明细。但打开官方「小米运动健康（Mi Fitness）」，界面仍以单日步数和睡眠总分为主，缺少运动人群最关注的三个功能：',
            ],
            bullets: [
              '没有对照个人 60 天基线的「今日恢复度（Recovery）」与 7 日 HRV 状态判断',
              '没有把过度疲劳、熬夜发炎或感冒前兆提前 1–2 天标出来的「身体异常雷达」',
              '没有心血管负载（TRIMP）、每周训练量平衡（ACWR）与今日建议运动区间',
            ],
          },
          {
            heading: 'WHOOP vs. 小米手环 + MiBand Pulse 客观对比',
            paragraphs: [
              '下面直接列出两者在硬件成本、订阅费、指标透明度与真实限制上的差异，方便你判断哪种组合更适合自己：',
            ],
            table: {
              headers: ['对比项目', 'WHOOP（订阅制）', '小米手环 9/10/11 + MiBand Pulse'],
              rows: [
                ['硬件与年费', '高单价年费订阅（约 US$239+/年）', '手环一次买断 + App 免费开源（$0/年）'],
                ['续航与屏幕', '无屏幕、约 4–14 天续航', 'AMOLED 屏幕＋NFC 门禁/交通卡，续航 14–21 天'],
                ['每日恢复度（Recovery）', '专有黑盒算法', '公开公式：夜间 ln(HRV) 45% + 静息心率 30% + 睡眠 25%（60 天基线）'],
                ['异常预警（Health Monitor）', '支持五项夜间指标偏离警示', '支持 4 维 MAD 抗干扰雷达（RHR / HRV / 血氧 / 呼吸频率）+ 跨时区防误报'],
                ['运动负载与训练平衡', 'Strain 0–21 指标', '分性别 Banister TRIMP（0–21）+ EWMA 每周 ACWR 平衡 + 今日建议区间'],
                ['算法与数据隐私', '闭源、数据存于厂商云端', '100% 开源可查、手机本地 SQLite 计算、零第三方健康服务器'],
              ],
            },
          },
          {
            heading: '诚实说明：小米手环有哪些局限？',
            paragraphs: [
              '把小米手环搭配 MiBand Pulse 当作 WHOOP 的轻量免订阅替代方案很顺手，但硬件和生态的边界也要讲清楚：',
            ],
            bullets: [
              'MiBand Pulse 读取的是小米手环同步到小米云端的分钟级心率与夜间 HRV，无法突破手环本身的光学传感器上限（建议睡觉时佩戴贴合）。',
              '并非所有旧款手环都支持夜间 HRV（推荐小米手环 9 / 10 / 11 或支持睡眠 HRV 的小米手表）。',
              '本工具属于开源运动健康自我追踪软件，并非医疗器械，不能替代专业医疗诊断或医疗级心电图（ECG）。',
            ],
          },
          {
            heading: '三分钟快速上手（Android & iOS 免搭服务器）',
            paragraphs: [
              'MiBand Pulse 是独立运行的手机 App，不需要 NAS 或服务器，也不经过任何开发者中转站：',
            ],
            bullets: [
              'Android：推荐前往 Google Play 商店安装（享自动更新）；无商店设备（如中国大陆设备）也可在官网直接下载正式签名 APK 手动安装。',
              'iOS：推荐前往 App Store 直接安装（享自动更新）；无法使用商店时也可在官网下载未签名 IPA 并自行用 Sideloadly 安装。',
              '打开「设置 → 小米运动健康账号」登录（支持中国大陆、台湾/新加坡、欧洲、美国等全区），几秒拉出今日数据，后台自动补齐 60 天基线。',
            ],
          },
        ],
        ctaTitle: '先不登录也能直接滑滑看完整界面',
        ctaDesc: '打开免登录在线 Demo（支持一键预览「异常警示日」与 7/30 天趋势），或回到首页下载 Android（Google Play）／ iOS（App Store）版。',
        ctaDemo: '打开简中在线 Demo',
        ctaDownload: '前往下载 App',
        relatedLabel: '延伸阅读：',
        relatedSlug: 'mi-band-hrv-apple-health',
        relatedTitle: 'iPhone 用户必看：解决小米手环夜间 HRV 无法同步到 Apple 健康的方法',
      },
      en: {
        title: 'Turn Your Xiaomi Mi Band 9 / 10 / 11 into a Free WHOOP Alternative (Open-Source App)',
        description:
          'Love WHOOP recovery, HRV baselines, Health Monitor alerts, and daily strain — without the $239/year subscription? See how MiBand Pulse unlocks open-source sports science on Xiaomi Smart Band 8, 9, 10 & 11 for Android and iOS.',
        eyebrow: 'Guide · Subscription-Free WHOOP Alternative',
        h1: 'Can a Xiaomi Mi Band Replace WHOOP? Recovery, HRV & Strain Comparison',
        lead: 'Many runners and everyday athletes love WHOOP and Bevel for turning overnight HRV, resting heart rate, and workouts into clear daily Recovery and Strain targets — but hesitate at $239+ per year. Modern Xiaomi Smart Bands (Mi Band 9, 10, and 11) already capture those raw sensors on a 2-week battery; MiBand Pulse adds the missing open-source analytics layer right on your phone.',
        breadcrumbHome: 'MiBand Pulse Home',
        breadcrumbGuide: 'Mi Band WHOOP Alternative Guide',
        shotCaption1: 'MiBand Pulse Today view: 60-day baseline Recovery, Strain, Sleep Score, and Health Monitor Radar.',
        shotCaption2: 'Activity & Training tab: EWMA weekly load balance (ACWR), elevation-filtered VO₂ max, and Fitness Age.',
        sections: [
          {
            heading: 'What is missing in the official Mi Fitness app?',
            paragraphs: [
              'Hardware like Xiaomi Smart Band 11, Band 10 Pro, and Band 9 records continuous 1-minute heart rate, resting HR, overnight HRV, SpO₂, sleep stages, and full workouts for under $50 with 14–21 days of battery life. Yet the default Mi Fitness app focuses on isolated daily totals and leaves three major gaps:',
            ],
            bullets: [
              'No 60-day personal baseline Recovery score or 7-day HRV status band to separate noise from real fatigue',
              'No multi-vital Health Monitor Radar to flag elevated RHR, suppressed HRV, low nocturnal SpO₂, or respiratory rate 1–2 days before illness hits',
              'No Banister TRIMP cardiovascular Strain (0–21), EWMA weekly load balance (ACWR), or dynamic daily strain guidance',
            ],
          },
          {
            heading: 'WHOOP vs. Xiaomi Mi Band + MiBand Pulse',
            paragraphs: [
              'Here is a straightforward, side-by-side look at cost, battery, transparency, and trade-offs:',
            ],
            table: {
              headers: ['Feature', 'WHOOP (Subscription)', 'Xiaomi Mi Band 9/10/11 + MiBand Pulse'],
              rows: [
                ['Cost', 'Recurring subscription (~$239+/year)', 'One-time ~$40–$60 band + $0/year open-source app'],
                ['Display & Battery', 'Screenless strap, ~4–14 days battery', 'AMOLED screen + NFC, 14–21 days battery'],
                ['Daily Recovery', 'Proprietary black-box score', 'Open formula: ln(HRV) 45% + RHR 30% + Sleep 25% vs 60-day baseline'],
                ['Health Monitor Alerts', '5-metric overnight deviation monitor', '4-vital MAD-robust radar (RHR, HRV, nocturnal SpO₂, respiratory rate) + jet-lag protection'],
                ['Strain & Training Load', '0–21 Strain scale', 'Sex-adjusted Banister TRIMP (0–21) + EWMA ACWR weekly balance + daily target zone'],
                ['Algorithms & Privacy', 'Closed-source, vendor cloud', '100% open-source TypeScript, on-device SQLite, zero third-party health relays'],
              ],
            },
          },
          {
            heading: 'Honest limitations to keep in mind',
            paragraphs: [
              'MiBand Pulse closes the software gap, not the laws of physics. Before switching, keep these realistic limits in mind:',
            ],
            bullets: [
              'Accuracy still depends on your band optical sensor and a snug overnight fit — MiBand Pulse reads the official Xiaomi Cloud metrics already uploaded by Mi Fitness.',
              'Overnight HRV requires a Xiaomi Smart Band or Watch model and firmware that records sleep HRV (such as Band 9, 10, or 11).',
              'MiBand Pulse is an open-source wellness and training analytics tool, not a medical device or ECG replacement.',
            ],
          },
          {
            heading: 'Get started in 3 minutes (Android & iOS, zero server)',
            paragraphs: [
              'Everything runs locally on your phone with direct HTTPS to official Xiaomi endpoints — no NAS or cloud server required:',
            ],
            bullets: [
              'Android: Install from Google Play for automatic updates, or download the standalone signed APK directly from the website on devices without Google Play.',
              'iOS: Install from the App Store for automatic updates, or download the unsigned IPA and install it yourself with Sideloadly.',
              'Sign in to your Mi Fitness account inside Settings (supports Global/SG, China, EU, US, RU & IN shards) to sync today in seconds and backfill a 60-day baseline automatically.',
            ],
          },
        ],
        ctaTitle: 'Explore the live dashboard with zero sign-in',
        ctaDesc: 'Try the interactive web demo (including a one-click Health Monitor alert preview) or jump back to download the Android (Google Play) & iOS (App Store) app.',
        ctaDemo: 'Open Live Demo',
        ctaDownload: 'Download the App',
        relatedLabel: 'Related guide:',
        relatedSlug: 'mi-band-hrv-apple-health',
        relatedTitle: 'Why Mi Fitness does not export overnight HRV to Apple Health on iOS — and how to fix it',
      },
    },
  },
  {
    slug: 'mi-band-hrv-apple-health',
    publishedDate: '2026-12-16',
    locales: {
      'zh-TW': {
        title: '小米手環夜間 HRV 無法同步到 Apple Health？iPhone 完整查看 HRV 基準線與恢復度教學',
        description:
          '買了小米手環 10 / 11 配 iPhone，卻發現小米運動健康（Mi Fitness）沒有把夜間 HRV 寫進 Apple Health，導致 Bevel / Athlytic 看不到恢復度？一文看懂原因與免費開源解法。',
        eyebrow: 'iOS 痛點解法 · 小米手環 × HRV',
        h1: '小米手環夜間 HRV 無法同步到 Apple Health？iPhone 查看 60 天 HRV 趨勢的開源解法',
        lead: '許多 iPhone 使用者換戴小米手環 10 / 11 後才發現：手環明明每天晚上都有量測 HRV（心率變異度），在「小米運動健康」裡也看得到數字，但打開 Apple Health 卻一片空白——連帶讓 Bevel、Athlytic、Gentler Streak 等第三方 App 全部算不出恢復度。',
        breadcrumbHome: 'MiBand Pulse 首頁',
        breadcrumbGuide: '小米手環 Apple Health HRV 解法',
        shotCaption1: 'MiBand Pulse 趨勢頁：免經 Apple Health，直接把 7 天與 30 天夜間 HRV、靜息心率、睡眠與負荷整理成多期對照表。',
        shotCaption2: '今日總覽：夜間 HRV 對照個人 60 天基準線，直接換算恢復度與身體異常雷達預警。',
        sections: [
          {
            heading: '為什麼 Apple Health 裡看不到小米手環的 HRV？',
            paragraphs: [
              '這並不是你漏開權限，而是官方「小米運動健康（Mi Fitness）」iOS App 本身的橋接限制：它只會向 Apple Health 寫入基本步數、部分心率與睡眠總長，並不會把完整的夜間 HRV 與呼吸頻率寫入 HealthKit。',
              '因此，任何只從 Apple Health 讀資料的 iOS 恢復度 App（例如 Bevel、Athlytic、Superset），都無法拿到你的小米手環夜間 HRV。',
            ],
          },
          {
            heading: '解法一（最簡單、免架伺服器）：在 iPhone 直接裝 MiBand Pulse App',
            paragraphs: [
              'MiBand Pulse 繞過不完整的 Apple Health 橋接，直接在你的 iPhone 本機連線小米官方雲端，拉取完整的夜間 HRV、靜息心率、睡眠分期、血氧與運動紀錄，並用公開運動科學公式直接在手機算好：',
            ],
            bullets: [
              '60 天個人基準線 ln(HRV) 恢復度與 7 日 HRV 平衡狀態',
              '今日 vs. 7 天 vs. 30 天九項生理指標對照表',
              '身體異常雷達（RHR / HRV / 血氧 / 呼吸頻率四維預警）與心血管負荷',
              '已於 App Store 正式上架，直接下載即可使用並自動更新（亦提供未簽章 IPA 供自行以 Sideloadly 安裝）',
            ],
          },
          {
            heading: '解法二（進階）：搭配 iOS 捷徑將夜間 HRV 寫回 Apple Health',
            paragraphs: [
              '如果你同時有使用其他依賴 Apple Health 的 App，MiBand Pulse 的選配自架版（Docker / Node.js）還提供專屬的 `/api/export/hrv` 端點，可以透過內建的 Apple 捷徑（Shortcuts）每天早上自動把昨晚的小米手環 HRV 數值寫進 Apple Health！',
            ],
          },
          {
            heading: '隱私說明：帳號資料會外洩嗎？',
            paragraphs: [
              'MiBand Pulse 完全免費開源，健康資料零第三方伺服器。小米登入後的 Session 憑證僅加密存於 iOS 僅限本機的 Keychain（排除 iCloud 備份），且網路請求嚴格限定小米官方網域（account.xiaomi.com 與 *.hlth.io.mi.com）。',
            ],
          },
        ],
        ctaTitle: '現在就看看你的小米手環數據能變成什麼樣子',
        ctaDesc: '免登入開啟線上 Demo 體驗 7/30 天 HRV 趨勢對照表，或前往下載頁取得 iOS（App Store）／ Android（Google Play）版。',
        ctaDemo: '開啟繁中線上 Demo',
        ctaDownload: '查看 iOS / Android 下載',
        relatedLabel: '延伸閱讀：',
        relatedSlug: 'mi-band-whoop-alternative',
        relatedTitle: '小米手環可以當免費版 WHOOP 用嗎？恢復度、HRV 與運動負荷實測對比',
      },
      'zh-CN': {
        title: '小米手环夜间 HRV 无法同步到 Apple 健康？iPhone 查看完整 HRV 基线与恢复度教程',
        description:
          '用小米手环 10 / 11 配 iPhone，却发现小米运动健康（Mi Fitness）不会把夜间 HRV 写入 Apple 健康，导致 Bevel / Athlytic 算不出恢复度？一文看懂原因与免费开源解法。',
        eyebrow: 'iOS 痛点解法 · 小米手环 × HRV',
        h1: '小米手环夜间 HRV 无法同步到 Apple 健康？iPhone 查看 60 天 HRV 趋势的开源解法',
        lead: '不少 iPhone 用户换戴小米手环 10 / 11 后才发现：手环明明每天晚上都有测 HRV（心率变异性），在「小米运动健康」里也能看到数字，但打开 Apple 健康却一片空白——连带让 Bevel、Athlytic 等第三方 App 全部算不出恢复度。',
        breadcrumbHome: 'MiBand Pulse 首页',
        breadcrumbGuide: '小米手环 Apple 健康 HRV 解法',
        shotCaption1: 'MiBand Pulse 趋势页：无需经过 Apple 健康，直接把 7 天与 30 天夜间 HRV、静息心率、睡眠与负载整理成多期对照表。',
        shotCaption2: '今日总览：夜间 HRV 对照个人 60 天基线，直接换算恢复度与身体异常雷达预警。',
        sections: [
          {
            heading: '为什么 Apple 健康里看不到小米手环的 HRV？',
            paragraphs: [
              '这并不是权限没开，而是官方「小米运动健康（Mi Fitness）」iOS 版的桥接限制：它只向 Apple 健康同步基础步数、部分心率和睡眠时长，并不会把完整的夜间 HRV 与呼吸频率写入 HealthKit。',
              '因此，任何只从 Apple 健康读数据的 iOS 恢复度 App（如 Bevel、Athlytic），都无法获取你的小米手环夜间 HRV。',
            ],
          },
          {
            heading: '解法一（最简单、免搭服务器）：在 iPhone 直接装 MiBand Pulse App',
            paragraphs: [
              'MiBand Pulse 绕过不完整的 Apple 健康桥接，直接在你的 iPhone 本地连接小米官方云端，拉取完整的夜间 HRV、静息心率、睡眠分期、血氧和运动记录，并用公开运动科学公式在手机本地算好：',
            ],
            bullets: [
              '60 天个人基线 ln(HRV) 恢复度与 7 日 HRV 平衡状态',
              '今日 vs. 7 天 vs. 30 天九项生理指标对照表',
              '身体异常雷达（RHR / HRV / 血氧 / 呼吸频率四维预警）与心血管负载',
              '已在 App Store 正式上架，直接下载即可使用并自动更新（亦提供未签名 IPA 供自行用 Sideloadly 安装）',
            ],
          },
          {
            heading: '解法二（进阶）：用 iOS 快捷指令把夜间 HRV 写回 Apple 健康',
            paragraphs: [
              '如果你同时在用其他依赖 Apple 健康的 App，MiBand Pulse 的可选自建版（Docker / Node.js）还提供了 `/api/export/hrv` 接口，可以配合 iOS 快捷指令每天早上自动把昨晚的小米手环 HRV 写入 Apple 健康。',
            ],
          },
          {
            heading: '隐私说明：账号数据安全吗？',
            paragraphs: [
              'MiBand Pulse 完全免费开源，健康数据零第三方服务器。小米登录后的 Session 凭证仅加密保存在 iOS 仅限本地的 Keychain（排除 iCloud 备份），且网络请求严格限定小米官方域名（account.xiaomi.com 与 *.hlth.io.mi.com）。',
            ],
          },
        ],
        ctaTitle: '现在就看看你的小米手环数据能变成什么样子',
        ctaDesc: '免登录打开在线 Demo 体验 7/30 天 HRV 趋势对照表，或前往下载页获取 iOS（App Store）／ Android（Google Play）版。',
        ctaDemo: '打开简中在线 Demo',
        ctaDownload: '查看 iOS / Android 下载',
        relatedLabel: '延伸阅读：',
        relatedSlug: 'mi-band-whoop-alternative',
        relatedTitle: '小米手环可以当免费版 WHOOP 用吗？恢复度、HRV 与运动负载实测对比',
      },
      en: {
        title: 'Mi Band Overnight HRV Not Syncing to Apple Health? How to Unlock HRV Recovery on iOS',
        description:
          'Official Mi Fitness on iOS does not export overnight HRV to Apple Health, breaking recovery apps like Bevel and Athlytic. See why it happens and how free, open-source MiBand Pulse solves it on iPhone.',
        eyebrow: 'iOS Fix · Xiaomi Mi Band × HRV',
        h1: 'Why Mi Fitness Does Not Sync Overnight HRV to Apple Health — and How to Fix It',
        lead: 'If you wear a Xiaomi Smart Band 9, 10, or 11 with an iPhone, you have probably hit a frustrating wall: your band records overnight HRV and displays it inside Mi Fitness, yet Apple Health shows zero HRV samples — leaving iOS recovery apps like Bevel or Athlytic completely blind.',
        breadcrumbHome: 'MiBand Pulse Home',
        breadcrumbGuide: 'Mi Band HRV & Apple Health Guide',
        shotCaption1: 'MiBand Pulse Trends tab: Today vs. 7-day vs. 30-day comparison for overnight HRV, RHR, Sleep, and Strain.',
        shotCaption2: 'Today overview: 60-day personal HRV baseline turned directly into Recovery and Health Monitor Radar alerts.',
        sections: [
          {
            heading: 'Why Apple Health misses Xiaomi Mi Band overnight HRV',
            paragraphs: [
              'It is not a missing iOS permission toggle. The official Mi Fitness app only writes basic steps, partial heart rate, and sleep duration into Apple HealthKit — it omits overnight HRV and respiratory rate.',
              'Because apps such as Bevel, Athlytic, and Gentler Streak rely exclusively on Apple HealthKit as their data source, they cannot compute an HRV baseline from a Xiaomi Mi Band.',
            ],
          },
          {
            heading: 'Fix #1 (Simplest, zero server): Install MiBand Pulse directly on your iPhone',
            paragraphs: [
              'MiBand Pulse bypasses the incomplete HealthKit bridge by syncing directly from official Xiaomi Cloud endpoints right on your iPhone, then computing full sports-science readiness locally:',
            ],
            bullets: [
              '60-day personal baseline ln(HRV) Recovery score and 7-day HRV balance status',
              'Today vs. 7-day vs. 30-day comparison across 9 physiological and activity metrics',
              '4-vital Health Monitor Radar (RHR, HRV, nocturnal SpO₂, respiratory rate) and Banister TRIMP Strain',
              'Available directly on the App Store with automatic updates (unsigned IPA is also provided if you prefer installing via Sideloadly)',
            ],
          },
          {
            heading: 'Fix #2 (Power users): Export overnight HRV into Apple Health via iOS Shortcuts',
            paragraphs: [
              'If you still want your Mi Band HRV samples inside Apple Health for other apps, the optional self-hosted mode of MiBand Pulse exposes an authenticated `/api/export/hrv` endpoint so an iOS Shortcut can write each night’s HRV straight into HealthKit automatically.',
            ],
          },
          {
            heading: 'Privacy & credential safety',
            paragraphs: [
              'MiBand Pulse is 100% open source with zero developer health servers. Your Xiaomi session token is stored exclusively in the local-only iOS Keychain (excluded from iCloud backups), and native requests strictly enforce official Xiaomi hosts (account.xiaomi.com and *.hlth.io.mi.com).',
            ],
          },
        ],
        ctaTitle: 'Preview your Mi Band HRV trends with zero login',
        ctaDesc: 'Open the live interactive demo to inspect the 7/30-day HRV comparison table, or head to the download section for iOS (App Store) & Android (Google Play).',
        ctaDemo: 'Open Live Demo',
        ctaDownload: 'Download iOS / Android',
        relatedLabel: 'Related guide:',
        relatedSlug: 'mi-band-whoop-alternative',
        relatedTitle: 'Can a Xiaomi Mi Band Replace WHOOP? Recovery, HRV & Strain Comparison',
      },
    },
  },
];

function buildGuideHreflang(guideSlug) {
  const urlFor = (slug) => `${SITE_BASE_URL}/${slug}/guides/${guideSlug}/`;
  return [
    `    <link rel="alternate" hreflang="zh-Hant" href="${urlFor('zh-tw')}" />`,
    `    <link rel="alternate" hreflang="zh-TW" href="${urlFor('zh-tw')}" />`,
    `    <link rel="alternate" hreflang="zh-Hans" href="${urlFor('zh-cn')}" />`,
    `    <link rel="alternate" hreflang="zh-CN" href="${urlFor('zh-cn')}" />`,
    `    <link rel="alternate" hreflang="en" href="${urlFor('en')}" />`,
    `    <link rel="alternate" hreflang="x-default" href="${urlFor('en')}" />`,
  ].join('\n');
}

function buildGuideJsonLd({ guide, lang, pageUrl, homeUrl }) {
  const meta = LOCALE_SEO[lang];
  const copy = guide.locales[lang];
  const graph = [
    {
      '@type': 'Article',
      headline: copy.title,
      description: copy.description,
      inLanguage: meta.htmlLang,
      mainEntityOfPage: pageUrl,
      datePublished: guide.publishedDate,
      dateModified: guide.publishedDate,
      image: `${SITE_BASE_URL}/og-image.png`,
      author: {
        '@type': 'Person',
        name: 'Chieh-Min Wang',
        url: 'https://cmwang.dev',
      },
      publisher: {
        '@type': 'Person',
        name: 'Chieh-Min Wang',
        url: 'https://cmwang.dev',
      },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: copy.breadcrumbHome, item: homeUrl },
        { '@type': 'ListItem', position: 2, name: copy.breadcrumbGuide, item: pageUrl },
      ],
    },
  ];
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(
    /<\/script/gi,
    '<\\/script',
  );
  return `    <script type="application/ld+json">${json}</script>`;
}

function renderSection(section) {
  const parts = [`<h2>${escapeHtml(section.heading)}</h2>`];
  for (const p of section.paragraphs ?? []) {
    parts.push(`<p>${escapeHtml(p)}</p>`);
  }
  if (section.bullets?.length) {
    parts.push(
      `<ul>${section.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`,
    );
  }
  if (section.table) {
    const thead = `<thead><tr>${section.table.headers
      .map((h) => `<th>${escapeHtml(h)}</th>`)
      .join('')}</tr></thead>`;
    const tbody = `<tbody>${section.table.rows
      .map(
        (row) =>
          `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join('')}</tr>`,
      )
      .join('')}</tbody>`;
    parts.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
  }
  return `<section class="article-sec">\n${parts.join('\n')}\n</section>`;
}

export function renderGuideHtml({ guide, lang }) {
  const meta = LOCALE_SEO[lang];
  const copy = guide.locales[lang];
  const pageUrl = `${SITE_BASE_URL}/${meta.slug}/guides/${guide.slug}/`;
  const homeUrl = `${SITE_BASE_URL}/${meta.slug}/`;
  const isHrvGuide = guide.slug === 'mi-band-hrv-apple-health';
  const shot1 = isHrvGuide ? 'trends' : 'today';
  const shot2 = isHrvGuide ? 'today' : 'activity';

  const langLinks = SUPPORTED_SITE_LOCALES.map((code) => {
    const lm = LOCALE_SEO[code];
    const label = code === 'zh-TW' ? '繁體中文' : code === 'zh-CN' ? '简体中文' : 'English';
    const active = code === lang ? ' class="active" aria-current="page"' : '';
    return `<a href="../../../${lm.slug}/guides/${guide.slug}/" hreflang="${lm.htmlLang}"${active}>${label}</a>`;
  }).join('');

  return `<!doctype html>
<html lang="${meta.htmlLang}" data-lang="${lang}">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>${escapeHtml(copy.title)}</title>
    <meta name="description" content="${escapeHtml(copy.description)}" />
    <meta property="og:type" content="article" />
    <meta property="og:title" content="${escapeHtml(copy.title)}" />
    <meta property="og:description" content="${escapeHtml(copy.description)}" />
    <meta property="og:image" content="${SITE_BASE_URL}/og-image.png" />
    <meta property="og:url" content="${pageUrl}" />
    <meta property="og:locale" content="${meta.ogLocale}" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${escapeHtml(copy.title)}" />
    <meta name="twitter:description" content="${escapeHtml(copy.description)}" />
    <meta name="twitter:image" content="${SITE_BASE_URL}/og-image.png" />
    <link rel="canonical" href="${pageUrl}" />
${buildGuideHreflang(guide.slug)}
${buildGuideJsonLd({ guide, lang, pageUrl, homeUrl })}
    <link rel="icon" href="../../../icon.svg" type="image/svg+xml" />
    <link rel="apple-touch-icon" href="../../../apple-touch-icon.png" />
    <meta name="theme-color" content="#09090b" />
    <script
      defer
      src="https://cloud.umami.is/script.js"
      data-website-id="ce747077-7657-4d7a-bb01-34db0f8cce28"
    ></script>
    <style>
      :root {
        color-scheme: dark;
        --bg: #09090b;
        --card: rgba(24, 24, 27, 0.78);
        --border: rgba(255, 255, 255, 0.09);
        --text: #fafafa;
        --muted: #a1a1aa;
        --emerald: #34d399;
      }
      * { box-sizing: border-box; }
      body {
        margin: 0;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "PingFang SC", "Noto Sans TC", "Noto Sans SC", sans-serif;
        background: var(--bg);
        color: var(--text);
        line-height: 1.75;
        -webkit-font-smoothing: antialiased;
      }
      a { color: var(--emerald); text-decoration: none; }
      a:hover { text-decoration: underline; }
      .wrap { max-width: 820px; margin: 0 auto; padding: 0 20px; }
      nav {
        position: sticky; top: 0; z-index: 20;
        backdrop-filter: blur(14px);
        background: color-mix(in srgb, var(--bg) 82%, transparent);
        border-bottom: 1px solid var(--border);
      }
      nav .wrap {
        display: flex; align-items: center; justify-content: space-between;
        gap: 14px; min-height: 58px; flex-wrap: wrap;
      }
      .brand {
        display: inline-flex; align-items: center; gap: 9px;
        font-weight: 700; color: var(--text); font-size: 15px;
      }
      .brand img { width: 24px; height: 24px; }
      .lang-nav { display: inline-flex; gap: 10px; font-size: 13px; }
      .lang-nav a { color: var(--muted); padding: 4px 8px; border-radius: 8px; }
      .lang-nav a.active { color: var(--text); background: var(--card); border: 1px solid var(--border); }
      main { padding: 36px 0 64px; }
      .crumbs { font-size: 13px; color: var(--muted); margin-bottom: 16px; }
      .eyebrow {
        display: inline-block; font-size: 12.5px; font-weight: 600;
        color: var(--emerald); letter-spacing: 0.04em; margin-bottom: 10px;
      }
      h1 { font-size: clamp(26px, 4.4vw, 38px); line-height: 1.25; margin: 0 0 18px; letter-spacing: -0.02em; }
      .lead { font-size: 16.5px; color: var(--muted); margin: 0 0 32px; }
      .shots {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 18px; margin: 28px 0 36px;
      }
      @media (max-width: 640px) { .shots { grid-template-columns: 1fr; } }
      figure {
        margin: 0; background: var(--card); border: 1px solid var(--border);
        border-radius: 18px; padding: 14px; text-align: center;
      }
      figure img {
        max-width: 260px; width: 100%; height: auto; border-radius: 14px;
        border: 1px solid var(--border);
      }
      figcaption { margin-top: 10px; font-size: 13px; color: var(--muted); line-height: 1.5; }
      .article-sec { margin: 34px 0; }
      .article-sec h2 { font-size: 21px; line-height: 1.35; margin: 0 0 12px; }
      .article-sec p { margin: 0 0 12px; color: var(--muted); font-size: 15.5px; }
      .article-sec ul { margin: 8px 0 16px; padding-left: 20px; color: var(--muted); font-size: 15px; }
      .article-sec li { margin-bottom: 8px; }
      .table-wrap { overflow-x: auto; margin: 16px 0; border-radius: 14px; border: 1px solid var(--border); }
      table { width: 100%; border-collapse: collapse; background: var(--card); font-size: 14px; }
      th, td { padding: 12px 14px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: top; }
      th { color: var(--text); font-weight: 600; background: rgba(52, 211, 153, 0.08); }
      td { color: var(--muted); }
      tr:last-child td { border-bottom: none; }
      .cta-box {
        margin-top: 42px; padding: 28px 24px; border-radius: 20px;
        background: var(--card); border: 1px solid var(--border); text-align: center;
      }
      .cta-box h2 { margin: 0 0 8px; font-size: 21px; }
      .cta-box p { margin: 0 auto 20px; max-width: 560px; color: var(--muted); font-size: 14.5px; }
      .btn-row { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; }
      .btn {
        display: inline-flex; align-items: center; justify-content: center;
        padding: 11px 20px; border-radius: 12px; font-weight: 600; font-size: 14.5px;
      }
      .btn-primary { background: #10b981; color: #052e16; }
      .btn-primary:hover { text-decoration: none; filter: brightness(1.06); }
      .btn-ghost { background: transparent; color: var(--text); border: 1px solid var(--border); }
      .btn-ghost:hover { text-decoration: none; border-color: var(--emerald); }
      .related {
        margin-top: 28px; padding: 16px 18px; border-radius: 14px;
        border: 1px solid var(--border); background: var(--card); font-size: 14.5px;
      }
      footer {
        border-top: 1px solid var(--border); padding: 24px 0;
        color: var(--muted); font-size: 13px; text-align: center;
      }
    </style>
  </head>
  <body>
    <nav>
      <div class="wrap">
        <a class="brand" href="../../../${meta.slug}/"><img src="../../../icon.svg" alt="MiBand Pulse" />MiBand Pulse</a>
        <div class="lang-nav" aria-label="Language">${langLinks}</div>
      </div>
    </nav>
    <main>
      <article class="wrap">
        <div class="crumbs">
          <a href="../../../${meta.slug}/">${escapeHtml(copy.breadcrumbHome)}</a> / ${escapeHtml(copy.breadcrumbGuide)}
        </div>
        <span class="eyebrow">${escapeHtml(copy.eyebrow)}</span>
        <h1>${escapeHtml(copy.h1)}</h1>
        <p class="lead">${escapeHtml(copy.lead)}</p>

        <div class="shots">
          <figure>
            <picture>
              <source type="image/webp" srcset="../../../screenshots/${lang}/${shot1}.webp" />
              <img src="../../../screenshots/${shot1}.png" alt="${escapeHtml(copy.shotCaption1)}" width="828" height="1720" loading="eager" />
            </picture>
            <figcaption>${escapeHtml(copy.shotCaption1)}</figcaption>
          </figure>
          <figure>
            <picture>
              <source type="image/webp" srcset="../../../screenshots/${lang}/${shot2}.webp" />
              <img src="../../../screenshots/${shot2}.png" alt="${escapeHtml(copy.shotCaption2)}" width="828" height="1720" loading="lazy" />
            </picture>
            <figcaption>${escapeHtml(copy.shotCaption2)}</figcaption>
          </figure>
        </div>

        ${copy.sections.map(renderSection).join('\n\n        ')}

        <div class="cta-box">
          <h2>${escapeHtml(copy.ctaTitle)}</h2>
          <p>${escapeHtml(copy.ctaDesc)}</p>
          <div class="btn-row">
            <a class="btn btn-primary" href="../../../${meta.slug}/#start">${escapeHtml(copy.ctaDownload)}</a>
            <a class="btn btn-ghost" href="../../../demo/?lang=${encodeURIComponent(lang)}">${escapeHtml(copy.ctaDemo)}</a>
          </div>
        </div>

        <div class="related">
          <strong>${escapeHtml(copy.relatedLabel)}</strong>
          <a href="../../../${meta.slug}/guides/${copy.relatedSlug}/">${escapeHtml(copy.relatedTitle)}</a>
        </div>
      </article>
    </main>
    <footer>
      <div class="wrap">
        © 2026–<span id="copyright-end">${Math.max(2027, new Date().getUTCFullYear())}</span> <a href="https://cmwang.dev">cmwang.dev</a> · <a href="../../../${meta.slug}/">MiBand Pulse</a> · <a href="https://github.com/chiehmin/miband-pulse">GitHub</a>
      </div>
    </footer>
    <script>var e=document.getElementById('copyright-end');if(e)e.textContent=String(Math.max(2027,new Date().getFullYear()));</script>
  </body>
</html>
`;
}

export function getGuideSitemapUrls() {
  const entries = [];
  for (const guide of SEO_GUIDES) {
    const alternates = [
      `    <xhtml:link rel="alternate" hreflang="zh-Hant" href="${SITE_BASE_URL}/zh-tw/guides/${guide.slug}/" />`,
      `    <xhtml:link rel="alternate" hreflang="zh-TW" href="${SITE_BASE_URL}/zh-tw/guides/${guide.slug}/" />`,
      `    <xhtml:link rel="alternate" hreflang="zh-Hans" href="${SITE_BASE_URL}/zh-cn/guides/${guide.slug}/" />`,
      `    <xhtml:link rel="alternate" hreflang="zh-CN" href="${SITE_BASE_URL}/zh-cn/guides/${guide.slug}/" />`,
      `    <xhtml:link rel="alternate" hreflang="en" href="${SITE_BASE_URL}/en/guides/${guide.slug}/" />`,
      `    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE_BASE_URL}/en/guides/${guide.slug}/" />`,
    ].join('\n');

    for (const lang of SUPPORTED_SITE_LOCALES) {
      const slug = LOCALE_SEO[lang].slug;
      entries.push({
        loc: `${SITE_BASE_URL}/${slug}/guides/${guide.slug}/`,
        priority: '0.8',
        alternates,
      });
    }
  }
  return entries;
}
