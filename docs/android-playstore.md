# MiBand Pulse Google Play Store 上架與審核實戰手冊

本文件彙整 MiBand Pulse（`dev.cmwang.mibandpulse`）在 Google Play Console 送審所需的簽章 AAB 建置、Nightly Internal Testing 自動上傳、商店素材、中英文文案、資料安全表單（Data Safety）與健康應用程式聲明（Health Apps Declaration）。

---

## 1. 專案內已備妥的合規項目與素材

- **Play Store 簽章 AAB（自動關閉檢查更新與外部贊助，保留目前版本號顯示）**：
  - `.github/workflows/mobile.yml` 在每次推送 `main`（偵測到 `ANDROID_KEYSTORE_*` Secrets 時）、每次 `v*` Release Tag 以及手動 `workflow_dispatch`（`playstore_release=true`）時，都會以 `npm run build:mobile:playstore`（`VITE_DISTRIBUTION_CHANNEL=playstore`）建置並簽署產出 `miband-pulse-<version>-playstore.aab`，並驗證產物不含 `paypal.com`、`api.github.com` 或 GitHub Releases 網址。
  - **Nightly 自動推送至 Google Play Internal testing**：`.github/workflows/playstore-nightly.yml` 會在 `mobile.yml` 於 `main` 分支 `push` 成功後自動下載 `miband-pulse-android-aab`，並透過 `scripts/upload-play-internal.mjs` 上傳至 `internal` 測試軌道（不碰 Production）。Nightly 基礎版號透過 `scripts/resolve-nightly-version.mjs` 與 iOS TestFlight 對齊（預設為 `package.json` 的下一個 patch 版號，例如 `0.2.8` → `0.2.9-nightly+<run>`，可由 `nightlyVersion` 覆寫）。需設定 Secret `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` 與 Variable `AUTO_PLAYSTORE_NIGHTLY = true`。
- **最小權限與安全強化**：
  - `AndroidManifest.xml` 僅宣告 `INTERNET`、`ACCESS_NETWORK_STATE` 與選用之 `ACCESS_COARSE_LOCATION`（僅在手動開啟戶外跑步溫濕度補償時請求，四捨五入至 0.1°），並設定 `android:allowBackup="false"` 與 `android:usesCleartextTraffic="false"`。
  - 小米帳密與 Token 以 `AndroidKeyStore` AES-256-GCM 加密存於本機；健康數據僅存於本機 SQLite。
  - 首頁未登入時提供「試用範例資料」模式（本機記憶體合成數據，不觸碰 SQLite／Keychain／統計），方便新使用者與審核員立即體驗。
- **商店視覺素材**（可透過 `npm run playstore:assets` 重新產生）：
  - `docs/screenshots/playstore/app-icon-512.png`（`512×512` 滿版無透明角 PNG）
  - `docs/screenshots/playstore/feature-graphic-1024x500.png`（`1024×500` 繁體中文）
  - `docs/screenshots/playstore/feature-graphic-en-1024x500.png`（`1024×500` English）
  - `docs/screenshots/playstore/phone/` 與 `phone-en/`（`1242×2208`，9:16 比例，符合 Play 精選推薦最低 1080 px 規格）
  - `docs/screenshots/playstore/tablet/`（`1920×1200`）
- **自願性消耗型內購（僅限 Play Store 版本）**：透過原生 `MiBillingPlugin` / `MiBillingManager`（`com.android.billingclient:billing:9.2.1`，自動合併 `com.android.vending.BILLING` 權限；採延遲初始化，側載 APK 絕不觸碰 Play Services）支援 4 個一次性消耗型咖啡贊助項目（純屬自願、不解鎖額外功能，UI 永遠顯示 Play Billing 回傳的在地化 `displayPrice`）：
  - `dev.cmwang.mibandpulse.tip.espresso`（Americano / 一杯美式）
  - `dev.cmwang.mibandpulse.tip.latte`（Latte / 一杯拿鐵）
  - `dev.cmwang.mibandpulse.tip.double`（Pour-Over / 一杯手沖）
  - `dev.cmwang.mibandpulse.tip.beans`（Single Origin / 一杯單品）
- **Google Play 原生評分引導（僅限 Play Store 版本，無新增權限）**：透過原生 `MiReviewPlugin`（`com.google.android.play:review:2.0.2`，採延遲初始化，側載 APK 絕不觸碰 Play Services，且不合併任何新權限）在穩定、無錯誤／無健康警訊／非低恢復日／非跨時區旅行的使用場景（首次記錄 ≥ 5 天且活躍 ≥ 3 個不同日期，90 天冷卻、每版最多 1 次；排除「試用範例資料」預覽與 Nightly）直接呼叫官方 In-App Review 流程（無 Review Gating）；設定頁另常駐中立的「前往 Google Play 評分」直連按鈕，點擊後即停止後續自動彈窗。
- **選用 BYOK AI 助手合規（AI-Generated Content / Payments 政策）**：預設完全關閉且隱藏（示範／範例預覽模式亦停用）。`VITE_DISTRIBUTION_CHANNEL=playstore` 編譯期會移除所有外部 AI 供應商 API 金鑰購買／控制台連結；API 金鑰透過 `AndroidKeyStore` 加密並嚴格綁定來源（Origin）；`AiHttpPlugin` 強制 HTTPS、禁止重導向與 Cookie、阻擋私有 IP（除非明確勾選區域網路 HTTPS）且限 2 MiB；須勾選針對確切端點網域的明確同意方可啟用；每則 AI 回覆皆附「回報」連結（`support.html`）與常駐非醫療免責聲明。
- **官方合規網址**：
  - 隱私權政策：`https://cmwang.dev/miband-pulse/privacy.html`
  - 使用條款：`https://cmwang.dev/miband-pulse/terms.html`
  - 技術支援：`https://cmwang.dev/miband-pulse/support.html`

---

## 2. Main Store Listing（商店資訊文案）

- **預設語言**：`en-US`（另有手動維護之 `zh-TW` 與 `zh-CN`；`zh-HK` 會自動繼承 `zh-TW` 文案與截圖）。
- **簡短說明規範**：避免出現 `Free`／`免費`／`免费` 等價格或促銷字眼（Google Play 會在審核提示「可能因此無法獲得推廣」）。
- **分類與探索標籤（Store settings，上限 5 個）**：`Health & Fitness` → `Activity tracker`、`Health & fitness`、`Running`、`Sleep`、`Workout`。

### 繁體中文（台灣 `zh-TW`，香港 `zh-HK` 自動繼承）

- **應用程式名稱（30 字內）**：`MiBand Pulse - 小米手環 HRV 分析`（26/30）
- **簡短說明（80 字內）**：
  `小米手環 8/9/10/11 與小米運動健康第三方分析：恢復度、夜間 HRV、睡眠、血氧與運動負荷。`（50/80）
- **完整說明**：
  ```text
  MiBand Pulse 是一款專為「小米手環（Xiaomi Smart Band / Mi Band）」與官方「小米運動健康（Mi Fitness）」穿戴裝置打造的獨立第三方開源健康數據分析工具。它直接運用你手環原本就已記錄的心率、夜間心率變異度（HRV）、睡眠分期、血氧（SpO₂）與運動紀錄，進一步計算每日恢復度、身體異常雷達與訓練負荷——開源、無廣告、免訂閱。

  官方網站與功能介紹：https://cmwang.dev/miband-pulse/zh-tw/
  免登入線上試玩 Demo：https://cmwang.dev/miband-pulse/demo/?lang=zh-TW

  （本軟體為非官方獨立第三方應用程式，與小米公司無任何隸屬、合作或背書關係。）

  【支援的穿戴裝置】
  • 支援小米手環 11 / 11 NFC、10 / 10 Pro、9 / 9 Pro、8（Xiaomi Smart Band 系列）。
  • 亦支援多數搭配官方「小米運動健康（Mi Fitness）」同步的 Redmi Watch（紅米手錶）與 Xiaomi Watch（小米手錶），涵蓋台灣／新加坡、中國大陸、歐洲、美國、俄羅斯與印度等全部官方雲端區域。
  • 說明：夜間 HRV 恢復度需搭配支援睡眠 HRV 量測的機型與韌體；僅使用舊版 App 同步且未接入 Mi Fitness 的裝置不支援。

  【三步驟快速上手】
  1. 照常配戴小米手環，並透過官方「小米運動健康（Mi Fitness）」同步資料。
  2. 開啟 MiBand Pulse 並登入你的帳號（首次開啟也可直接點選「試用範例資料」，免登入即可瀏覽完整介面與 60 天示範圖表）。
  3. 幾秒內即可查看今日指標，系統會在背景自動補齊近 60 天個人基準線。

  【核心功能】
  • 每日恢復度與 7 日 HRV 狀態：結合夜間 ln(HRV)、靜息心率（RHR）、睡眠表現與低血氧調整，對照你的 60 天個人基準線，並提供 7 日 HRV 平衡狀態判斷。
  • 身體異常雷達（Health Monitor）：持續比對 4 項夜間指標（靜息心率、夜間 HRV、睡眠血氧中位數、呼吸頻率）與 60 天抗干擾個人基準，依偏離程度分級提醒，並於警示日自動下修今日建議負荷。
  • 心血管負荷與心率區間：以 TRIMP 模型計算每日運動負荷（0–100% / 0–21）、Zone 1–5 心率區間、離腕保護與每小時步數疊加曲線。
  • 睡眠分析、深度指標與午睡：完整呈現入睡／起床時間、深睡、淺睡、REM、清醒、入睡耗時、夜醒次數、作息規律性、呼吸頻率與日間小睡紀錄。
  • 自律神經壓力監測與 HRV 關聯：以非運動地板心率模型估算全天壓力（自動過濾走路與運動後恢復期，亦可於設定頁切換原廠原生壓力），並對照壓力與隔夜 HRV 變化。
  • 今日 vs. 7 天 vs. 30 天多期對比：一次並列 9 項恢復與活動指標的長期基準差異，快速掌握身體趨勢。
  • 訓練負荷（ACWR）、最大攝氧量（VO₂ max）與體能年齡：追蹤 7/28 天負荷平衡、每週有氧目標、可篩選的運動紀錄、平地跑步／快走推估 VO₂ max 與體能年齡，並支援選用戶外跑步溫濕度補償。
  • 跨時區旅行保護：自動偵測跨時區飛行，在時差適應期保護恢復度與預警基準。
  • 飲食拍照記錄（選用）：支援離線拍攝／選取餐點照片與歷史回顧，端上自動移除 EXIF／GPS，僅私密保存於本機。
  • 自備 AI 助手（Bring Your Own AI，選用、預設關閉）：未啟用前完全隱藏；可於設定頁填入自己的 API 金鑰（支援 Gemini、Claude、OpenAI、DeepSeek、OpenRouter、Moonshot 等相容 HTTPS 端點），依據去識別化健康摘要提問、即時調整思考程度，或使用支援視覺的模型為餐點照片估算熱量（僅供一般健康參考，非醫療建議）。
  • 本機隱私優先、零中繼伺服器：直接以 HTTPS 連線官方端點，登入憑證透過 AndroidKeyStore AES-256-GCM 加密保存於本機（停用雲端備份），所有健康數據僅存於手機本機 SQLite 資料庫；匿名統計可隨時於設定頁關閉。

  【支援與隱私】
  • 技術支援與常見問題：https://cmwang.dev/miband-pulse/support.html
  • 隱私權政策：https://cmwang.dev/miband-pulse/privacy.html

  【免責聲明】
  MiBand Pulse 僅供日常健康與健身趨勢參考，並非醫療器材，不得用於診斷、治療、緩解或預防任何疾病。本專案為獨立第三方開源應用程式，與小米公司無關；文中提及之品牌與商標均屬其各自權利人所有。
  ```

### 简体中文（`zh-CN`）

- **应用名称（30 字内）**：`MiBand Pulse - 小米手环 HRV 分析`（26/30）
- **简短说明（80 字内）**：
  `小米手环 8/9/10/11 与小米运动健康第三方分析：恢复度、夜间 HRV、睡眠、血氧与运动负荷。`（50/80）
- **完整说明**：
  ```text
  MiBand Pulse 是一款专为「小米手环（Xiaomi Smart Band / Mi Band）」与官方「小米运动健康（Mi Fitness）」穿戴设备打造的独立第三方开源健康数据分析工具。它直接读取你手环原本已记录的心率、夜间心率变异性（HRV）、睡眠分期、血氧（SpO₂）与运动记录，进一步计算每日恢复度、身体异常雷达与训练负荷——开源、无广告、免订阅。

  官方网站与功能介绍：https://cmwang.dev/miband-pulse/zh-cn/
  免登录在线体验 Demo：https://cmwang.dev/miband-pulse/demo/?lang=zh-CN

  （本软件为非官方独立第三方应用，与小米公司无任何隶属、合作或背书关系。）

  【支持的穿戴设备】
  • 支持小米手环 11 / 11 NFC、10 / 10 Pro、9 / 9 Pro、8（Xiaomi Smart Band 系列）。
  • 同样支持多数通过官方「小米运动健康（Mi Fitness）」同步的 Redmi Watch（红米手表）与 Xiaomi Watch（小米手表），覆盖中国大陆、新加坡／台湾、欧洲、美国、俄罗斯与印度等全部官方云端区域。
  • 说明：夜间 HRV 恢复度需搭配支持睡眠 HRV 监测的机型与固件；仅使用旧版 App 同步且未接入小米运动健康的设备暂不支持。

  【三步快速上手】
  1. 照常佩戴小米手环，并通过官方「小米运动健康（Mi Fitness）」同步数据。
  2. 打开 MiBand Pulse 并登录你的账号（首次打开也可直接点击「试用示例数据」，免登录即可浏览完整界面与 60 天示范图表）。
  3. 几秒内即可查看今日指标，系统会在后台自动补齐近 60 天个人基线。

  【核心功能】
  • 每日恢复度与 7 日 HRV 状态：结合夜间 ln(HRV)、静息心率（RHR）、睡眠表现与低血氧调整，对照你的 60 天个人基线，并提供 7 日 HRV 平衡状态判断。
  • 身体异常雷达（Health Monitor）：持续比对 4 项夜间指标（静息心率、夜间 HRV、睡眠血氧中位数、呼吸频率）与 60 天抗干扰个人基线，按偏离程度分级提醒，并在警示日自动下调今日建议负荷。
  • 心血管负荷与心率区间：以 TRIMP 模型计算每日运动负荷（0–100% / 0–21）、Zone 1–5 心率区间、离腕保护与每小时步数叠加曲线。
  • 睡眠分析、深度指标与午睡：完整呈现入睡／起床时间、深睡、浅睡、REM、清醒、入睡耗时、夜醒次数、作息规律性、呼吸频率与日间小睡记录。
  • 自主神经压力监测与 HRV 关联：以非运动地板心率模型估算全天压力（自动过滤步行与运动后恢复期，也可在设置页切换原厂原生压力），并对照压力与隔夜 HRV 变化。
  • 今日 vs. 7 天 vs. 30 天多期对比：一次并列 9 项恢复与活动指标的长期基线差异，快速掌握身体趋势。
  • 训练负荷（ACWR）、最大摄氧量（VO₂ max）与体能年龄：追踪 7/28 天负荷平衡、每周有氧目标、可筛选的运动记录、平地跑步／健走推估 VO₂ max 与体能年龄，并支持可选户外跑步温湿度补偿。
  • 跨时区旅行保护：自动检测跨时区飞行，在倒时差适应期保护恢复度与预警基线。
  • 饮食拍照记录（可选）：支持离线拍摄／选取餐食照片与历史回顾，端侧自动移除 EXIF／GPS，仅私密保存在本地。
  • 自带 AI 助手（Bring Your Own AI，可选、默认关闭）：未启用前完全隐藏；可在设置页填入自己的 API 密钥（支持 Gemini、Claude、OpenAI、DeepSeek、OpenRouter、Moonshot 等兼容 HTTPS 端点），依据去标识化健康摘要提问、实时调节思考程度，或使用支持视觉的模型为餐食照片估算热量（仅供一般健康参考，非医疗建议）。
  • 本地隐私优先、零中继服务器：直接以 HTTPS 连接官方端点，登录凭证通过 AndroidKeyStore AES-256-GCM 加密保存在本地（禁用云备份），所有健康数据仅存于手机本地 SQLite 数据库；匿名统计可随时在设置页关闭。

  【支持与隐私】
  • 技术支持与常见问题：https://cmwang.dev/miband-pulse/support.html
  • 隐私政策：https://cmwang.dev/miband-pulse/privacy.html

  【免责声明】
  MiBand Pulse 仅供日常健康与健身趋势参考，并非医疗器械，不得用于诊断、治疗、缓解或预防任何疾病。本项目为独立第三方开源应用，与小米公司无关；文中提及的品牌与商标均归其各自权利人所有。
  ```

### English (`en-US`, Default)

- **App name（30 chars max）**：`MiBand Pulse for Xiaomi Band`（28/30）
- **Short description（80 chars max）**：
  `Third-party Mi Band & Xiaomi Smart Band app: HRV recovery, sleep & strain.`（74/80）
- **Full description**：
  ```text
  MiBand Pulse is an independent, open-source third-party companion app for Xiaomi Smart Band (Mi Band) and Mi Fitness wearables. It turns your band's heart rate, overnight HRV, sleep stages, SpO₂, and workouts into clear daily readiness, recovery, and training-load analytics — with no ads or subscription.

  Website: https://cmwang.dev/miband-pulse/en/
  Live demo (no login): https://cmwang.dev/miband-pulse/demo/?lang=en

  (Unofficial third-party app. Not affiliated with, endorsed by, or sponsored by Xiaomi Inc.)

  Compatible Wearables
  • Xiaomi Smart Band 11 / 11 NFC, 10 / 10 Pro, 9 / 9 Pro, and 8 (Mi Band 8–11).
  • Most Redmi Watch and Xiaomi Watch models synced via Mi Fitness across all regions (Global/SG, CN, EU, US, RU, IN).
  • Note: Overnight HRV insights require a model and firmware that record sleep HRV. Legacy non-Mi Fitness devices are not supported.

  How It Works
  1. Wear your Mi Band and keep syncing with the official Mi Fitness app.
  2. Sign in with your Mi Fitness account (or tap "Try Sample Data" to explore 60-day offline charts with no login).
  3. View today's metrics in seconds while a 60-day baseline backfills in the background.

  Key Features
  • Daily Recovery & HRV Status: Blends overnight ln(HRV), resting HR (RHR), sleep score, and low-SpO₂ penalties against your 60-day baseline, plus a 7-day HRV band.
  • Health Monitor (Anomaly Radar): Tracks RHR, overnight HRV, median SpO₂, and respiratory rate vs. a robust 60-day baseline, escalating Normal / Watch / Alert and adjusting daily target strain.
  • Cardiovascular Strain & HR Zones: Daily strain (0–100% / 0–21) with 5 HR zones, off-wrist protection, and hourly steps overlay.
  • Sleep Depth & Naps: Bedtime/wake times, deep/light/REM/awake stages, latency, awakenings, regularity, breathing rate, and daytime naps.
  • Daytime Stress & HRV Link: Non-exercise floor-HR stress with step and post-workout filtering (switchable to native stress) plus stress vs. next-day HRV correlation.
  • 7D / 30D Baseline Compare: Side-by-side comparison table across 9 recovery and activity metrics.
  • Training Load, VO₂ max & Fitness Age: 7/28-day ACWR balance, weekly cardio goals, filterable workouts, flat run/walk VO₂ max, Fitness Age, and optional outdoor running heat/humidity adjustment.
  • Travel & Timezone Guard: Detects cross-timezone trips and suppresses marginal jet-lag noise.
  • Meal Photo Logging (Optional): Log and browse meal photos offline with automatic EXIF/GPS stripping, stored privately on your device.
  • Bring Your Own AI (Optional, Off by Default): Hidden until enabled in Settings. Connect your own API key (Gemini, Claude, OpenAI, DeepSeek, OpenRouter, Moonshot, or compatible HTTPS endpoint) directly to chat over de-identified summaries, adjust Thinking level, or estimate meal calories with a vision-capable model (general wellness reflection only, not medical advice).
  • Privacy-First & On-Device: Direct HTTPS to official endpoints with zero developer health servers. Credentials are encrypted in AndroidKeyStore (cloud backup disabled) and history stays in local SQLite. Optional cookieless analytics can be turned off anytime.

  Support & Privacy
  • Support: https://cmwang.dev/miband-pulse/support.html
  • Privacy Policy: https://cmwang.dev/miband-pulse/privacy.html

  Disclaimer
  MiBand Pulse is strictly a general wellness and fitness analytics tool, not a medical device. It is not intended to diagnose, treat, cure, or prevent any disease. MiBand Pulse is an independent third-party open-source project and is not affiliated with Xiaomi Inc. All product names and trademarks belong to their respective owners.
  ```

---

## 3. App Content & Data Safety 對照

- **Privacy Policy**：`https://cmwang.dev/miband-pulse/privacy.html`
- **Ads**：No
- **App access**：All or some functionality is restricted → 說明同步需使用本人小米 Mi Fitness 帳號（新裝置可能觸發小米 OTP／驗證碼），審核員可直接點擊首頁 **「Try Sample Data / 試用範例資料」** 立即完整體驗所有頁面與圖表。
- **Health apps**：Activity & fitness、Sleep management、Stress management / relaxation（非醫療器材、非臨床診斷）。
- **Content rating (IARC)**：Reference, News, or Educational / Utility / Health & Fitness（無 UGC、無廣告）→ 全年齡（Everyone / 3+）。
- **Target audience**：18 and over（避免觸發兒童政策審查）。
- **Data Safety**：
  - Collected = Yes, Encrypted in transit = Yes, Shared = No
  - Account creation：My app does not allow users to create an account
  - **Location → Approximate location**：Collected = Yes, Optional = Yes, Purpose = App functionality（選用天氣補償，0.1° 網格送至 Open-Meteo）
  - **App activity → App interactions**：Collected = Yes, Optional = Yes, Purpose = Analytics（Umami，設定可關閉）
  - **App info and performance → Diagnostics**：Collected = Yes, Optional = Yes, Purpose = Analytics, App functionality
  - **Device or other IDs**：Collected = Yes, Optional = Yes, Purpose = Analytics（本機隨機安裝 UUID）
- **AI-Generated Content & 正式版提醒**：推送含 BYOK AI 之穩定版前，請在 Play Console 確認 Data Safety（說明僅於使用者主動啟用並同意時，將彙整後的健康摘要／餐點照片直連送往使用者自選 AI 端點，開發者不收集亦不經手）與 Content rating (IARC) 問卷（具 AI 生成內容且每則回覆提供回報入口）。
