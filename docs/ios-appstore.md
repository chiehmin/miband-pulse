# MiBand Pulse iOS App Store 上架與送審實戰手冊

本文件記錄 MiBand Pulse（`dev.cmwang.mibandpulse`，首版為 **iPhone Only**，App Store ID `6853649802`，已上架：[https://apps.apple.com/app/id6853649802](https://apps.apple.com/app/id6853649802)）提交至 Apple App Store 所需的開發者設定、Nightly TestFlight 自動上傳、問卷對照表、商店文案與審核員備忘錄。

---

## 1. 專案內已備妥的合規前置作業

- **iPhone Only 目標**：`packages/mobile/ios/App/App.xcodeproj/project.pbxproj` 設為 `TARGETED_DEVICE_FAMILY = 1`。
- **App Store 建置通道**：`npm run build:mobile:appstore` 帶入 `VITE_DISTRIBUTION_CHANNEL=appstore`，於編譯期移除所有 GitHub Releases 更新檢查與 PayPal 贊助連結／卡片，僅保留設定頁目前版本號顯示。
- **自願性消耗型內購（僅限 App Store／TestFlight 版本，Guideline 3.1.1）**：透過原生 `MiBillingPlugin`（StoreKit 2，無須 `.entitlements`）支援 4 個一次性消耗型咖啡贊助項目（純屬自願、不解鎖任何功能，故無須「恢復購買」按鈕；UI 永遠顯示 StoreKit 回傳的在地化 `displayPrice`，不寫死價格；無任何外部付款連結）：
  - `dev.cmwang.mibandpulse.tip.espresso`（Americano / 一杯美式，USD `$2.99`，Apple ID `6854960440`）
  - `dev.cmwang.mibandpulse.tip.latte`（Latte / 一杯拿鐵，USD `$4.99`，Apple ID `6854960756`）
  - `dev.cmwang.mibandpulse.tip.double`（Pour-Over / 一杯手沖，USD `$9.99`，Apple ID `6854961187`）
  - `dev.cmwang.mibandpulse.tip.beans`（Single Origin / 一杯單品，USD `$19.99`，Apple ID `6854960968`）
- **Privacy Manifest**：`packages/mobile/ios/App/App/PrivacyInfo.xcprivacy` 已註冊於 Xcode target Resources，宣告 `NSPrivacyTracking = false`、`UserDefaults`（`CA92.1`）、`FileTimestamp`（`C617.1`）與 `SystemBootTime`（`35F9.1`，供 `AiHttpPlugin` 單調計時）必要原因 API，以及非關聯身分之產品互動、診斷、隨機 Device ID 與選用約略定位。
- **Info.plist**：`ITSAppUsesNonExemptEncryption = false`、`NSLocationWhenInUseUsageDescription`、`NSCameraUsageDescription`、`NSPhotoLibraryUsageDescription`、`NSPhotoLibraryAddUsageDescription`、`NSLocalNetworkUsageDescription`（選用區域網路 HTTPS AI 端點）、`CFBundleLocalizations = ["zh-Hant", "zh-Hans", "en"]`。
- **對外合規網頁**：`https://cmwang.dev/miband-pulse/{privacy,terms,support}.html`（並於 App 設定頁直接提供連結與非醫療免責聲明）。
- **App Store 原生評分引導（僅限 App Store 版本，無 Review Gating）**：透過原生 `MiReviewPlugin`（iOS 16+ `AppStore.requestReview(in:)`、iOS 15 降級 `SKStoreReviewController`，無須 `.entitlements`）在已連線且無錯誤／無健康警訊／非低恢復日／非跨時區旅行的穩定使用場景（首次記錄 ≥ 5 天且活躍 ≥ 3 個不同日期，90 天冷卻、每版最多 1 次；排除「試用範例資料」預覽與 Nightly）直接呼叫官方評分窗；設定頁另常駐中立的「前往 App Store 評分」直連按鈕（`?action=write-review`），點擊後即停止後續自動彈窗。
- **範例預覽模式**：未登入時可點選首頁「試用範例資料」體驗完整 60 天示範數據（零網路請求、零統計）。
- **選用 BYOK AI 助手合規（Guidelines 3.1.1 / 5.1.1(i) / 5.1.2(i)）**：預設完全關閉且隱藏，示範／範例預覽模式完全停用。`IS_STORE_BUILD` 編譯期會移除所有外部 AI 供應商 API 金鑰註冊／計費連結。使用者須針對確切端點網域勾選明確同意方可啟用；API 金鑰存於 iOS Keychain 並嚴格綁定來源（Origin）；`AiHttpPlugin` 僅允許 HTTPS、禁止重導向與 Cookie 並阻擋私有 IP（除非使用者明確勾選允許區域網路 HTTPS）；每則 AI 回覆皆附「回報」連結與常駐非醫療免責聲明。

---

## 2. 建置與上傳至 TestFlight / App Store Connect

- **GitHub Secrets**：`APPLE_TEAM_ID`、`ASC_API_KEY_ID`、`ASC_ISSUER_ID`、`ASC_API_KEY_BASE64`。
- **Nightly 自動上傳 TestFlight**：`.github/workflows/testflight-nightly.yml` 會在 `mobile.yml` 於 `main` `push` 成功後自動觸發（需 Variable `AUTO_TESTFLIGHT_NIGHTLY = true`），透過 `scripts/resolve-nightly-version.mjs` 與 Android Nightly 共用 `package.json` 的下一個 patch 版號（如 `0.2.8` → `0.2.9`，可由 `nightlyVersion` 覆寫）打包上傳至 TestFlight，並由開啟「Enable automatic distribution」的內部測試群組自動分發。
- **手動正式送審 IPA**：在 GitHub Actions 執行 **Mobile App (Android APK & iOS Build)**，勾選 `appstore_release = true`（與 `appstore_upload = true`）。

---

## 3. App Privacy & Export Compliance 對照

- **Privacy Policy URL**：`https://cmwang.dev/miband-pulse/privacy.html`
- **Data Collection**：Yes（全部 Linked to User = No、Used for Tracking = No）
  - **Usage Data → Product Interaction**（Analytics）
  - **Diagnostics → Other Diagnostic Data**（App Functionality, Analytics）
  - **Identifiers → Device ID**（Analytics — 隨機安裝 UUID）
  - **Location → Coarse Location**（App Functionality — 選用戶外跑步天氣補償，0.1° 城市網格）
- **Export Compliance**：`ITSAppUsesNonExemptEncryption = false`（僅使用標準 HTTPS/TLS）。
- **Category**：Health & Fitness；**Age Rating**：9+（因包含健康／生活方式建議 `Health or Wellness Topics = Yes`，`Medical or Treatment Information = None`）；**Regulated Medical Devices**：No；**Availability**：174 個國家／地區（排除中國大陸）。
- **App Store 截圖**：`1206×2622`（iPhone 6.1"/6.3" Dynamic Island medium display，2026 App Store Connect 必填尺寸）與 `1320×2868`（iPhone 6.9" 選填）。

---

## 4. App Review Notes（審核員備忘錄範本）

```text
Thank you for reviewing MiBand Pulse!

1. About the App:
MiBand Pulse is a free, ad-free, open-source third-party wellness and fitness companion app for Xiaomi Smart Band wearables synced via Mi Fitness. It operates zero developer relay servers—it connects directly to official Xiaomi HTTPS endpoints, stores credentials encrypted in iOS Keychain (device-only, excluded from iCloud), and keeps all health data strictly on-device in SQLite by default.

2. Wellness / Non-Medical Disclaimer:
MiBand Pulse is strictly for general wellness, fitness, and informational tracking (not a medical device). It does not diagnose, treat, cure, or prevent any disease, and includes clear non-medical disclaimers in Settings, Health Monitor, Terms of Use, and the App Store listing.

3. Reviewing Without a Xiaomi Account / OTP (Guidelines 2.1 & 5.1.1(ii)):
Because connecting a Xiaomi Mi Fitness account directly from a new device frequently triggers Xiaomi's SMS/email OTP or captcha verification (and requires a paired Xiaomi Smart Band with synced data), we provide a built-in "Try Sample Data" button right on the Today screen when no account is connected. Tap "Try Sample Data" to immediately explore a complete 60-day sample dataset across Today, Trends, Activity, and Settings with zero network requests. Tap "Exit Preview" at the top anytime to return to the real local account screen.

4. Account Creation & Privacy:
MiBand Pulse does not create its own user accounts and offers no third-party social login. Users can clear all local data or disconnect their Xiaomi account anytime in Settings. Optional anonymous, cookieless analytics (Umami) can be toggled off in Settings -> Anonymous Analytics. Location permission is strictly optional (only requested if the user enables Outdoor Running Heat & Humidity Adjustment) and rounded to 0.1° (~11 km) before querying Open-Meteo.

5. Optional In-App Purchases (Guideline 3.1.1):
Settings -> Support MiBand Pulse -> Buy Me a Coffee offers 4 voluntary, one-time consumable coffee tip items processed solely via StoreKit 2 (dev.cmwang.mibandpulse.tip.espresso, .latte, .double, .beans). This card is accessible in Settings both with and without a connected Xiaomi account (including while viewing Sample Data). Tips unlock no features or content, so no "Restore Purchases" button is shown. No external payment or donation links exist in the app.

6. Optional BYOK AI Assistant (Guidelines 3.1.1, 5.1.1(i), 5.1.2(i)):
Settings -> AI Assistant (Optional) is collapsed and completely off by default (and disabled in Sample Data preview). Users who want optional wellness Q&A or meal photo estimation may supply their own API key and endpoint URL (e.g., Gemini, OpenAI, Anthropic, or a custom compatible HTTPS endpoint). No external sign-up or API-key purchasing links are included in the App Store build. Before sending any data, the user must explicitly check an affirmative consent box naming the exact destination host. Only summarized, PII-free wellness metrics (and an EXIF-stripped meal photo strictly when tapping "AI estimate") are sent directly from the device to the user's chosen HTTPS endpoint; every reply includes a Report button and a persistent non-medical wellness disclaimer.
```
