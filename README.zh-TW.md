<div align="center">

<img src="packages/web/public/icon.svg" alt="MiBand Pulse Logo" width="88" height="88" />

# MiBand Pulse

**補足小米手環原廠 App 的進階分析缺口——免費開源的 Android / iOS 手機 App，以公開透明的運動科學公式計算恢復度、異常雷達、全天壓力、運動負荷、睡眠深度與體能年齡，並支援選用自備 AI（Bring Your Own AI）分析與飲食拍照記錄，免訂閱、資料完全自主。**

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md)

**[專案官網](https://cmwang.dev/miband-pulse/)** · **[線上試玩 Demo](https://cmwang.dev/miband-pulse/demo/)** · **[Google Play 下載](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)** · **[App Store 下載](https://apps.apple.com/app/id6853649802)** · **[指標演算法 Wiki](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-TW)**

[![Latest Release](https://img.shields.io/github/v/release/chiehmin/miband-pulse?style=flat&label=Release&color=10b981)](https://github.com/chiehmin/miband-pulse/releases/latest)
[![CI & Docker](https://img.shields.io/github/actions/workflow/status/chiehmin/miband-pulse/ci.yml?style=flat&label=CI%20%26%20Docker)](https://github.com/chiehmin/miband-pulse/actions)
[![Google Play](https://img.shields.io/badge/Google%20Play-Download-10b981?style=flat&logo=googleplay&logoColor=white)](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)
[![App Store](https://img.shields.io/badge/App%20Store-Download-10b981?style=flat&logo=apple&logoColor=white)](https://apps.apple.com/app/id6853649802)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-6b7280?style=flat)](LICENSE)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-PayPal-f59e0b?style=flat&logo=paypal&logoColor=white)](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)

</div>

---

## 畫面預覽

<p align="center">
  <img src="docs/screenshots/zh-TW/readme-hero.png" alt="MiBand Pulse 桌面與手機今日總覽（深色主題）" width="100%" />
  <br />
  <sub><b>今日總覽（深色主題）</b> · 恢復度／負荷／睡眠圓環、夜間 HRV、靜息心率、血氧 SpO₂、身體異常雷達、睡眠深度與心率＋步數曲線</sub>
</p>

<p align="center">
  <img src="docs/screenshots/zh-TW/readme-mobile.png" alt="MiBand Pulse 手機 App 四大分頁畫面預覽（今日、趨勢、活動、設定）" width="100%" />
  <br />
  <sub><b>獨立手機 App（4 大分頁 · Android / iOS）</b> · 今日總覽（深色）、趨勢與 7/30 天對比（淺色）、活動與體能年齡（深色）、小米雲端與設定（深色）</sub>
</p>

<p align="center">
  <img src="docs/screenshots/zh-TW/readme-ai.png" alt="MiBand Pulse 選用自備 AI 助手（Bring Your Own AI）對話與模型設定畫面（深色主題）" width="100%" />
  <br />
  <sub><b>自備 AI 助手（Bring Your Own AI · 預設關閉）</b> · 可下拉收合的底部 AI 對話視窗、即時調整思考程度、近 30 天摘要解讀、可搜尋模型清單與多供應商設定</sub>
</p>

<p align="center">
  <img src="docs/screenshots/zh-TW/readme-trends.png" alt="MiBand Pulse 桌面版 30 天個人基準線趨勢與多期對比（淺色主題）" width="100%" />
  <br />
  <sub><b>長期個人基準線趨勢（淺色主題）</b> · 今日 vs. 7 天 vs. 30 天多期對照表、30 天恢復度／負荷、夜間 HRV、靜息心率與壓力×HRV 關聯</sub>
</p>

---

## 為什麼要做 MiBand Pulse？

新款小米穿戴裝置（例如 **小米手環 11**、**小米手環 10 Pro** 與小米手錶）硬體本身已經能完整量測連續心率、靜息心率、日間壓力、睡眠分期、血氧 SpO₂、運動軌跡與夜間 **HRV**，但原廠軟體生態仍有兩大缺口：

1. **原廠 App 缺少長週期生理趨勢與訓練負荷評估**：官方 Mi Fitness 偏重單日步數與睡眠摘要，缺少個人 30–60 天基準線 HRV 恢復度、身體異常雷達、壓力×隔夜 HRV 關聯、Banister TRIMP 負荷、今日 vs. 7/30 天多期對照、ACWR 訓練平衡與海拔校正 VO₂ max／體能年齡。
2. **無法完整接入 iOS Apple Health**：官方 Mi Fitness 並未將夜間 HRV 與完整恢復指標同步至 Apple Health，導致 iPhone 使用者難以直接把這些手環數據交給第三方健康分析 App 使用。

### 支援的核心健康指標

所有演算法皆在 [`packages/core/src/analytics/`](packages/core/src/analytics) 以無黑箱純函式實作，清楚整理於 **4 大分頁**（`今日`、`趨勢`、`活動`、`設定`）：

| 指標 | 計算內容說明 |
|---|---|
| **Recovery 恢復度與 7 日 HRV 狀態** | 夜間 `ln(HRV)`（45%）、靜息心率（30%）、睡眠表現（25%）與低血氧懲罰對照個人 60 天基準線，並以 7 日 HRV 平衡狀態區分短期波動與真實趨勢 |
| **身體異常雷達（Health Monitor）** | 持續監測 4 項夜間指標（靜息心率、`ln(HRV)`、夜間血氧中位數與呼吸頻率）對照 MAD 抗干擾 60 天基準；分級預警（`留意變化` / `建議減量休息`）、警示日自動將建議負荷鎖定在 `0–25%`，並內建跨時區防誤報 |
| **Strain 心血管負荷與心率步數** | 分性別 Banister 指數 TRIMP、輕量活動二次漸進曲線、15 分鐘離腕保護、Zone 1–5 心率區間與每小時步數疊加曲線 |
| **睡眠分數、深度指標與跨時區保護** | 顯示當地入睡／起床時間與日間午睡（35% 睡眠債折抵）、Borbély Process S 動態需求、入睡耗時、夜醒次數、作息規律（週末時差）、呼吸速率品質與跨時區防呆保護 |
| **自研全天壓力與 HRV 關聯分析** | 預設採用 Whoop 原理的非運動 15 分鐘 `p25` 地板心率模型（對照 60 天 RHR／HRR、扣除走路步數抬升，並排除睡眠、跨午夜 45 分鐘運動 EPOC 與未記錄有氧；設定頁可切換小米原生壓力），並自動對照高壓日與隔夜 HRV 變化 |
| **今日 vs. 7 天 vs. 30 天多期對比** | 排除當日（無自我稀釋）的 `[D-7..D-1]` 與 `[D-30..D-1]` 9 項生理／活動指標分組對照表 |
| **海拔校正 VO₂ max 與體能年齡** | 嚴格依近 60 天平地戶外跑（ACSM）或快走（Rockport）推估，自動排除起伏地形與忘記停錶，並對照 FRIEND 同齡分級常模 |
| **訓練負荷（ACWR）、運動紀錄與熱量** | 7/28 天負荷平衡與每週 Z2+ 有氧目標、可依運動類型篩選並展開心率區間／配速／海拔／血氧的運動清單，以及全天 Flex-HR 熱量估算 |
| **飲食拍照記錄（選用）** | 支援離線拍攝／選取餐點照片、歷史回顧與儲存空間管理，端上自動壓縮並移除 EXIF／GPS，僅私密保存於本機或自架伺服器 |

### 亮點功能：自備 AI 助手（Bring Your Own AI，選用）

想直接用自然語言詢問近期的恢復度、睡眠與訓練趨勢，或拍張餐點照快速估算熱量，又不想被綁定高價 AI 月費訂閱？隨時到 **「設定 → AI 助手（選用）」** 填入你自己的 API 金鑰即可啟用：

- **預設關閉、畫面零干擾**：未啟用前不會顯示任何 AI 按鈕、橫幅或飲食估算提示，維持清爽的 4 大分頁版面。
- **8 種供應商預設 × 單一模型設定**：內建 **Google Gemini、Anthropic Claude、OpenAI、DeepSeek、OpenRouter、Moonshot、Ollama** *（免 API 金鑰；行動版需經 HTTPS 反向代理，自架伺服器需設 `ALLOW_AI_LOCAL_NETWORK=true` 且僅本機 loopback 允許 `http://`）* 與自訂端點（支援 `openai-chat`、`anthropic`、`gemini` 三種協定）。每組設定檔只需選擇**一個模型**即可同時處理健康對話與飲食照片估算 *（照片估算需使用支援視覺的模型）*，並內建可搜尋模型清單（OpenRouter 支援依每週熱門度排序）。
- **可調思考程度（Thinking Level）**：可直接在可下拉收合的底部 AI 對話視窗或設定頁即時切換 `自動 / 關閉 / 低 / 中 / 高`，依需求平衡推理深度、回覆速度與 Token 用量。
- **直連供應商、隱私優先**：API 金鑰以 Android Keystore／iOS Keychain（自架版 AES-256-GCM）加密保存並嚴格綁定端點來源（絕不存於 `localStorage`），啟用前須針對確切網域勾選同意。對話僅傳送去識別化健康摘要（含近 30 天數據與預先彙整統計）；餐點照片僅在你主動點擊 **「AI 估算」** 時送出。
- 📖 **[完整 AI 架構、安全與傳送資料說明](docs/ai-health-analysis.md)**

### 亮點功能：身體異常雷達（Health Monitor）

過度疲勞、熬夜發炎或感冒初期的自律神經偏移，往往比自覺不適早 **1–2 天**出現。[`calculateHealthMonitor`](packages/core/src/analytics/healthMonitor.ts) 每天自動以近 60 天 **MAD 抗離群值個人基準**（需滿 `≥ 7` 天才啟用 Z-score，避免首週誤報）掃描四項夜間生理指標：

- **四維夜間監測**：靜息心率（`z ≥ +1.5 / +2.0` 且 `+3 / +4 bpm`）、夜間 `ln(HRV)`（`z ≤ -1.0 / -1.5`）、夜間主睡眠血氧中位數（`< 95% / < 94%` 或較個人基準掉 `≥ 2.5%`）與夜間呼吸頻率（`≥ 20 / ≥ 21 次/分` 或顯著升高）。
- **分級預警 × 自動調降負荷**：依偏離程度分為 `正常` → `留意身體變化（Watch）` → `建議減量休息（Alert）`；一旦進入 `Alert`，系統會自動將當日 **建議負荷目標鎖定在 `0–25%`（`0.0–5.3`）**，提醒優先休息補水。
- **跨時區飛行保護**：偵測到跨越 `≥ 3 小時` 時區飛行後的生理適應期間，會自動過濾單純 RHR/HRV 的邊界 `Watch` 雜訊，同時完整保留所有 `Alert` 與低血氧／呼吸異常預警。
- 👉 **[一鍵試看線上 Demo 異常警示日](https://cmwang.dev/miband-pulse/demo/nightly/?lang=zh-TW&preview=alert)** · 📖 **[完整雷達判定公式與門檻（Wiki）](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-TW#8-%E8%BA%AB%E9%AB%94%E7%95%B0%E5%B8%B8%E9%9B%B7%E9%81%94health-monitor)**

> 📖 **完整數學公式與門檻參數**：請見 **[GitHub Wiki — 健康指標與演算法詳解](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-TW)**。

> **免責聲明：** MiBand Pulse 為開源運動健康與自我追蹤工具，**並非醫療器材**。

---

## 快速開始（Android / iOS 手機 App）

直接在手機安裝即可使用。近 155 天高頻心率／血氧／壓力與一年份睡眠／運動紀錄皆保存在手機本機 SQLite，小米登入憑證加密存放於 **Android Keystore（AES-256-GCM）／ iOS 僅限本機 Keychain**。

| 平台 | 商店狀態 | 取得方式 |
| :--- | :--- | :--- |
| **Web 線上試玩** | 免安裝立即可用 | [正式版 Demo](https://cmwang.dev/miband-pulse/demo/) · [Nightly Demo](https://cmwang.dev/miband-pulse/demo/nightly/) |
| **Android** | 🟢 **Google Play 已上架** | [Google Play 下載](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse) · [獨立 APK 下載](#android) |
| **iOS** | 🟢 **App Store 已上架** | [App Store 下載](https://apps.apple.com/app/id6853649802) · [獨立 IPA 下載](#ios) |
| **桌面端 / NAS** | 選配自架 Web App | [自架部署指南 (Wiki)](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-TW) |

<a id="android"></a>

### Android
- 👉 **[前往 Google Play 下載](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)** *（推薦 — 支援自動更新）*
- 📦 **手動安裝（無 Google Play 裝置）：** [前往 GitHub Releases 下載最新正式簽章 APK](https://github.com/chiehmin/miband-pulse/releases/latest) *（新版會於 App 內提醒，可直接覆蓋舊版 APK 升級）*
- 支援 Android 7.0+，所有歷史紀錄皆保存在手機本機。
- *提醒：Google Play 版與 GitHub APK 版簽章金鑰不同，互相切換前請先移除舊版再安裝（重新登入小米帳號即可自動同步回補資料）。*

<a id="ios"></a>

### iOS
- 👉 **[前往 App Store 下載](https://apps.apple.com/app/id6853649802)** *（推薦 — 支援自動更新）*
- 📦 **手動安裝（IPA）：** [前往 GitHub Releases 下載最新未簽章 iOS IPA](https://github.com/chiehmin/miband-pulse/releases/latest) *（可自行下載後使用 [Sideloadly](https://sideloadly.io/) 安裝）*
- 支援 iOS 15.0+（iPhone），所有歷史紀錄皆保存在手機本機。

### 初次連結小米帳號
1. 開啟底部 **「設定 → 小米運動健康帳號」**，輸入你的小米帳號（Email／手機／ID）與密碼並登入。
2. 若小米觸發 **二階段驗證（Email／簡訊 OTP）** 或 **圖形驗證碼**，直接在表單內輸入即可完成。
3. 系統會優先快速探測所屬小米區域節點（如台灣落在 `sg`），幾秒內拉出「今日」數據後，於背景自動補齊 **60 天歷史基準線**。

<details>
<summary><b>🧪 Nightly 測試版（搶先體驗／發版前實測）</b> — Android APK、iOS IPA &amp; 網頁 Nightly Demo</summary>

Nightly 預覽版在通過 CI 與 Android 模擬器開機測試後自動發佈，設定頁會標示 `vX.Y.Z-nightly+<sha>`，完全不影響正式版更新：
- **網頁版 Nightly Demo** *（即時預覽 `main` 最新介面）*：https://cmwang.dev/miband-pulse/demo/nightly/
- **Nightly Pre-release 頁面：** https://github.com/chiehmin/miband-pulse/releases/tag/nightly
- **Android Nightly（APK）：** [`miband-pulse-nightly-android.apk`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-android.apk)
- **iOS Nightly（IPA）：** [`miband-pulse-nightly-ios-unsigned.ipa`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa) *（可自行下載後使用 Sideloadly 安裝）*
- **Docker Nightly 映像** *（支援 `linux/amd64` &amp; `linux/arm64`，同時保留 `:main` 別名）*：`ghcr.io/chiehmin/miband-pulse:nightly`

</details>

### 選配：自架 Web App（Docker / Node.js）

如果需要 24 小時背景同步、多人共用、瀏覽器 Web App（用 Chrome / Safari 加入主畫面），或透過 iOS 捷徑將夜間 HRV 寫入 Apple Health，也提供 Docker / Node.js 自架選項（支援 `linux/amd64` & `linux/arm64`），完整步驟請見 **[自架部署指南（Wiki）](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-TW)**，或展開下方快速設定：

<details>
<summary><b>快速 Docker Compose 範例</b></summary>

```yaml
services:
  miband-pulse:
    image: ghcr.io/chiehmin/miband-pulse:latest
    pull_policy: always
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"
    environment:
      - TZ=Asia/Taipei
      - API_AUTH_PASSWORD=
    volumes:
      - ./data:/app/data
```

執行 `docker compose up -d` 後瀏覽 `http://localhost:3000`。

</details>

---

## 隱私與安全設計

- **健康資料零中繼伺服器：** 你的小米憑證與所有健康／運動數據預設僅直接連線至小米官方伺服器（`account.xiaomi.com`、`sts-hlth.io.mi.com`、`hlth.io.mi.com`、`*.hlth.io.mi.com`）。手機版 `MiHttpPlugin` 亦強制 HTTPS 與小米域名白名單，跨主機重新導向會自動剝離認證標頭。
- **靜態加密儲存：** 小米登入後的 Session 憑證在手機端存於 **Android Keystore（AES-256-GCM）／ iOS 僅限本機 Keychain**（排除雲端備份），自架版則以 **AES-256-GCM** 加密存入 SQLite；小米登入密碼絕不寫入硬碟。
- **私密飲食照片（選用）：** 僅在你主動拍攝或選取餐點照片時才會使用相機／相簿（Android 採用系統相機與 Photo Picker，不要求完整相簿權限）。照片會在端上壓縮並移除 EXIF 中繼資料（含 GPS 位置），僅儲存在你的手機私有目錄或自架伺服器，絕不上傳至小米或分析服務，且不會隨清除健康快取或切換小米帳號而被刪除。
- **選用 BYOK AI 助手與飲食照片估算（預設關閉）：** 未啟用前畫面零存在感（維持原有 4 個分頁），僅於 **設定 → AI 助手（選用）** 展開設定後啟用。支援 `openai-chat`、`anthropic`、`gemini` 三種協定與多組設定檔（Gemini、DeepSeek、Claude、OpenAI、OpenRouter、Moonshot、Ollama、自訂端點）、單一模型可搜尋清單（OpenRouter 支援熱門度排序）、可調 **思考程度**（`auto`/`none`/`low`/`medium`/`high`）、嚴格綁定來源（Origin）的 API 金鑰儲存（Server 採 AES-256-GCM、手機採 Keychain／Keystore，絕不存於 `localStorage`）、每端點明確同意、SSRF 防護直連，以及選用的飲食照片熱量／營養素估算（直接使用目前啟用的模型）。對話採可下拉收合視窗，僅傳送去識別化摘要（含近 30 天與預先彙整統計）。示範／範例預覽模式完全停用。詳見 [docs/ai-health-analysis.md](docs/ai-health-analysis.md)。
- **可關閉的匿名使用統計：** 為了統計實際活躍的安裝與升級數，App 會向 [Umami](https://umami.is/) 傳送匿名心跳：首次安裝送一次 `install`、跨版本升級時送一次 `app_updated`（含 `from_version` → `version`），待小米帳號設定與同步完成後，每天最多一次 `daily_active`、每月最多一次 `monthly_active`，並附上**在本機隨機產生的安裝 ID**（自架伺服器則由所有瀏覽器共用同一組隨機 instance ID）。`daily_active` 內容包含平台、正規化版號（如 `0.2.3` 或 `0.2.3-nightly`）、介面語系／主題、螢幕解析度、小米區域、經白名單解析的手環市售型號名稱（如 `Xiaomi Smart Band 11 NFC`，未收錄時退回公開型號代碼 `miwear.watch.*`，絕不含序號／MAC／自訂名稱）、近 7 天運動次數、是否有夜間 HRV，以及安裝天數區間；單次事件包含小米登入步驟結果（成功／驗證／錯誤分類）、去重後的同步錯誤分類與手動切換區域。請求預設直連 Umami Cloud，僅在網路受阻時自動改經作者維護的 Cloudflare Workers 中繼（`mp-edge.chiehmin18.workers.dev`）轉發完全相同的匿名內容。不使用 Cookie，絕不含任何小米帳號、Email、裝置序號或個人健康數值；App 也會自動檢查 GitHub Releases 新版。你可隨時於 **「設定」** 中一鍵關閉匿名統計。

---

## 支持專案、致謝與授權

- ☕ **[透過 PayPal 請我喝杯咖啡](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)** *（選配贊助 — MiBand Pulse 完全免費開源、無廣告）*
- **致謝：** 小米 Passport 加密協議（`SkippedRC4`、`MiCloudSigner`、STS `clientSign` 與欄位規格）參考自開源專案 [better-mi-fitness-sync](https://github.com/ilyasaftr/better-mi-fitness-sync)；選用自備 AI（BYOK）助手功能受社群提案 [#63](https://github.com/chiehmin/miband-pulse/pull/63)（[@1TRhez](https://github.com/1TRhez)）啟發，並於 [#66](https://github.com/chiehmin/miband-pulse/issues/66) 追蹤實作。
- **開發與本機編譯：** 可執行 `npm test`、`npm run typecheck`、`npm run build`、`npm run build:mobile` — 完整本機與行動端編譯步驟請見 [Wiki](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-TW#本機開發與行動端編譯指令)。
- **授權條款：** Copyright © 2026–2027 **Chieh-Min Wang (chiehmin)** — 採用 **[CC BY-NC-SA 4.0](LICENSE)**（姓名標示－非商業性－相同方式分享 4.0 國際）授權。
