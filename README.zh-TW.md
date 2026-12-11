<div align="center">

<img src="packages/web/public/icon.svg" alt="MiBand Pulse Logo" width="88" height="88" />

# MiBand Pulse

**補足小米手環原廠 App 的進階分析缺口——支援「獨立手機 App（Android APK / iOS IPA，零伺服器免自架）」與「自架伺服器（Docker / Node.js + PWA）」雙模式，公開透明計算恢復度、運動負荷、睡眠與體能年齡，免訂閱、資料完全自主。**

[English](README.md) · [繁體中文](README.zh-TW.md)

**[專案官網](https://cmwang.dev/miband-pulse/)** · **[線上試玩 Demo](https://cmwang.dev/miband-pulse/demo/)** · **[下載 APK / IPA](https://github.com/chiehmin/miband-pulse/releases/latest)** · **[iOS 側載指南](docs/ios-sideload.md#繁體中文指南)**

[![Latest Release](https://img.shields.io/github/v/release/chiehmin/miband-pulse?style=flat&label=Release&color=10b981)](https://github.com/chiehmin/miband-pulse/releases/latest)
[![CI & Docker](https://img.shields.io/github/actions/workflow/status/chiehmin/miband-pulse/ci.yml?style=flat&label=CI%20%26%20Docker)](https://github.com/chiehmin/miband-pulse/actions)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-6b7280?style=flat)](LICENSE)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-PayPal-f59e0b?style=flat&logo=paypal&logoColor=white)](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)

</div>

---

## 畫面預覽

<p align="center">
  <img src="docs/screenshots/readme-hero.png" alt="MiBand Pulse 桌面與手機今日總覽（深色主題）" width="100%" />
  <br />
  <sub><b>今日總覽（深色主題）</b> · Recovery／Strain／Sleep 圓環、夜間 HRV、靜息心率、血氧 SpO₂、每日活動目標與睡眠分期（桌面與手機同步呈現）</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-mobile.png" alt="MiBand Pulse 手機 App 畫面預覽（今日、趨勢、設定）" width="100%" />
  <br />
  <sub><b>獨立手機 App &amp; PWA（Android / iOS）</b> · 今日總覽（深色）、30 天趨勢與體能年齡（淺色）、小米雲端同步與設定（深色）</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-trends.png" alt="MiBand Pulse 桌面版 30 天個人基準線趨勢（淺色主題）" width="100%" />
  <br />
  <sub><b>長期個人基準線趨勢（淺色主題）</b> · 每週負荷平衡（ACWR）、最大攝氧量與體能年齡，以及 30 天恢復度／負荷對照</sub>
</p>

---

## 為什麼要做 MiBand Pulse？

新款小米穿戴裝置（例如 **小米手環 11**、**小米手環 10 Pro** 與小米手錶）硬體本身已經具備非常完整的生理量測能力，包含連續心率、靜息心率、睡眠分期、血氧 SpO₂、運動軌跡與夜間 **HRV**，但原廠軟體生態仍有兩大缺口：

1. **原廠 App 缺少長週期生理趨勢與訓練負荷評估**：官方 Mi Fitness 偏重單日步數與簡單睡眠摘要，缺少以個人 30–60 天基準線計算的 HRV 恢復度、Banister TRIMP 心血管負荷、ACWR 每週負荷平衡，以及 VO₂ max／體能年齡推估。
2. **無法完整接入 iOS Apple Health**：官方 Mi Fitness 並未將夜間 HRV 與完整恢復指標同步至 Apple Health，導致 iPhone 使用者難以直接搭配第三方健康分析 App 使用這些手環數據。

**MiBand Pulse** 採用共用開源生理核心（`@miband-pulse/core`），提供 **「獨立手機 App」與「自架伺服器」雙模式**，依你的使用習慣自由選擇：

| 模式 | 最適合對象 | 資料存放位置 | 特色亮點 |
|---|---|---|---|
| 📱 **[獨立手機 App（零伺服器）](#方式一獨立手機-appandroid--ios--零伺服器免自架)** | 沒有 NAS／主機的 Android 與 iOS 個人使用者 | 手機本機 **SQLite** + **Android Keystore / iOS Keychain** | [簽章 Android APK 與未簽章 iOS IPA](https://github.com/chiehmin/miband-pulse/releases/latest)（[iOS 側載指南](docs/ios-sideload.md#繁體中文指南)）、下拉更新同步、今日頁左右滑切日期、內建自動檢查新版更新 |
| 🐳 **[自架伺服器（Docker / Node.js）](#方式二自架伺服器使用-docker--docker-compose)** | NAS／樹莓派／家用主機、**iPhone PWA** 與 **全家人共用** | 自架主機 **SQLite**（`AES-256-GCM` 憑證加密） | 24 小時背景自動同步、家庭多帳號獨立隔離、選配密碼鎖、iOS 捷徑寫入 Apple Health HRV |

---

## 這些指標是怎麼算出來的？（完整公式透明公開）

所有分析邏輯都在 [`packages/core/src/analytics/`](packages/core/src/analytics) 中以無副作用純函式實作，沒有任何商業黑箱。

### 1. Recovery 恢復度（`0–100%`）

依據運動科學界的 **HRV 導向訓練（HRV-Guided Training）** 研究（*Plews, Laursen, Buchheit 等人*）：比起跟別人的絕對數值比較，**比對夜間 $`\ln(\text{RMSSD})`$ 與靜息心率（RHR）相對於「自己過去 30–60 天基準線」的偏離程度（Z-score）**，更能準確反映自律神經疲勞與恢復狀態。

每天計算時，系統會取目標日前最多 **60 天**的個人歷史（累積滿 7 天後結束校準標示）：

**1. 夜間 HRV（權重 `45%`）** — 依照運動科學慣例先取自然對數 $`\ln(\text{HRV})`$ 消除右偏分佈，再算 Z-score：

```math
z_{\text{HRV}} = \frac{\ln(\text{HRV}_{\text{today}}) - \mu_{\ln(\text{HRV})}}{\max(\sigma_{\ln(\text{HRV})},\ 0.12)}
```

**2. 靜息心率 RHR（權重 `30%`，反向計分）** — 靜息心率越低於個人平常均值，代表心血管恢復越充分：

```math
z_{\text{RHR}} = \frac{\mu_{\text{RHR}} - \text{RHR}_{\text{today}}}{\max(\sigma_{\text{RHR}},\ 2.5)}
```

**3. 睡眠表現（權重 `25%`）** — 直接整合當晚的睡眠分數（見下方計算方式）。

**4. 分數映射與防呆機制**
- 採用非對稱 Z 分數曲線：當數值剛好落在個人基準線（$`z = 0`$）時對應 **`70` 分**；正向偏差以 `+15/σ` 緩和上升（$`z = +1.5 \rightarrow 93`$ 分），負向偏差以 `−26/σ` 加速扣分（$`z = -1.5 \rightarrow 31`$ 分），讓恢復不足時能清楚反映在黃／紅燈。
- 若夜間睡眠期間平均血氧 SpO₂ 低於 `94%`，會依幅度扣減最多 `15` 分作為生理壓力提醒。
- 若某晚沒有獨立 HRV 數值（例如配戴過鬆或不支援的舊款手環），權重會自動按比例重新分配給 RHR 與睡眠，並在介面清楚標示。

| 燈號 | 分數區間 | 訓練與作息建議 |
|---|---|---|
| 🟢 **綠燈** | `67–100%` | **狀態極佳** · 自律神經恢復高於或處於基準線之上，適合安排高強度間歇或突破訓練。 |
| 🟡 **黃燈** | `34–66%` | **狀態平穩** · 身體處於正常維持區間，適合中低強度有氧或既定課表。 |
| 🔴 **紅燈** | `1–33%` | **恢復偏低** · 與個人基準相比明顯受壓（疲勞、睡不好、生病前兆），建議優先休息。 |

---

### 2. Strain 心血管負荷（`0–100%` 與 `0–21` 負荷指數）

採用運動生理學經典的 **Banister 指數訓練衝量（TRIMP）模型**（*Banister, 1991*）——因為血乳酸與心血管系統負荷並非隨心率線性上升，而是**隨心率呈指數暴增**。

**1. 儲備心率百分比（$`\%\text{HRR}`$）** — 最大心率預設採用 **Tanaka 公式**（*Tanaka et al., 2001*）：$`\text{HR}_{\max} = 208 - 0.7 \times \text{age}`$（也可在設定頁手動覆蓋）：

```math
\%\text{HRR} = \text{clamp}\left(\frac{\text{HR} - \text{RHR}}{\text{HR}_{\max} - \text{RHR}},\ 0,\ 1.05\right)
```

**2. 平滑二次遞增門檻指數積分** — 儲備心率達 $`\%\text{HRR} \ge 0.50`$（快走、跑步或正式運動）給予完整指數權重（`1.0×`）；$`0.25 < \%\text{HRR} < 0.50`$ 區間以平滑二次曲線 $`w(\%\text{HRR}) = 0.12 + 0.88 \cdot \left(\frac{\%\text{HRR} - 0.25}{0.25}\right)^2`$ 漸進計入日常活動，避免門檻跳階與靜坐心率灌水，同時套用 Banister 分性別常數（男性 $`a = 0.64, k = 1.92`$、女性 $`a = 0.86, k = 1.67`$、中性 $`a = 0.75, k = 1.80`$）：

```math
\Delta \text{TRIMP} = w(\%\text{HRR}) \cdot \Delta t_{\min} \cdot \%\text{HRR} \cdot a \cdot e^{k \cdot \%\text{HRR}}
```

- **離腕斷層保護：** 相鄰心率樣本間隔超過 `15 分鐘` 時不進行內插（該點僅算 1 分鐘）；`15 分鐘` 內的週期間隔則採中點心率並封頂 `10 分鐘`，避免拿下手環充電時誤灌水負荷。

**3. 對數曲線映射** — 符合實際心血管疲勞累積特性：前期累積較快，越接近極限負荷越難繼續推高：

```math
\text{Strain}_{\%} = \min\left(100,\ \text{round}\left(\frac{\ln(1 + \text{TRIMP}/14)}{\ln(1 + 240/14)} \times 100\right)\right), \qquad \text{Strain}_{21} = \frac{\text{Strain}_{\%}}{100} \times 21
```

| 單日 TRIMP | Strain（`0–100%`） | 負荷指數（`0–21`） | 體感參考 |
|---:|---:|---:|---|
| `5–10` | `10–19%` | `2.1–4.0` | 休息日／辦公室日常 |
| `35` | `~43%` | `~9.0` | 散步快走或輕度 30 分鐘有氧 |
| `60–100` | `58–73%` | `12.2–15.3` | 35–60 分鐘跑步或重訓課表 |
| `160+` | `~87%+` | `~18.3+` | 長距離耐力運動或高強度比賽 |

系統同時會把當日心率拆成 **Zone 1–5 訓練區間分鐘數**（分別對應最大心率的 `50–60%`、`60–70%`、`70–80%`、`80–90%`、`90%+`）。

---

### 3. Sleep 睡眠分數與動態睡眠需求

參考睡眠醫學 **Borbély 兩過程模型（Process S 睡眠恆定壓力）**：

**動態睡眠需求（Dynamic Sleep Need）** *（昨日 Strain 超過 `40%` 後會按比例增加最多 45 分鐘修復睡眠時間）*：

```math
\text{Sleep Need} = \text{Base Target} + \min(90\text{m},\ 0.4 \times \text{Prior Sleep Debt}) + \text{Strain Bonus}_{\le 45\text{m}}
```

**睡眠分數（`0–100%`）：**
- `70%` **總睡眠時長達成率** — 採 $`(\text{有效睡眠} / \text{動態需求})^{1.85}`$ 嚴謹曲線（午睡以 `35%` 折抵睡眠債），並對嚴重缺眠設分數上限，避免睡眠結構比例掩蓋時長不足
- `22%` **深睡＋REM 實際修復時長** — 依個人睡眠需求換算深睡（約 `20%`）與 REM（約 `23%`）分鐘數目標
- `8%` **睡眠效率** — 嚴格映射 `85%–100%` 區間並納入夜間清醒中斷懲罰

---

### 4. 心肺適能（推估 VO₂ max 與體能年齡）與運動紀錄

- **運動紀錄整合同步**：直接擷取小米雲端每次運動明細（`/app/v1/data/get_sport_records_by_time`），完整呈現時長、距離、配速／均速、消耗熱量、平均與最高心率、5 大心率區間分佈，以及該時段血氧 SpO₂。
- **每日熱量消耗**：活動消耗以全天心率估算（Flex-HR 法，Spurr 1988；搭配 Keytel 2005 心率熱量公式，依體重、年齡、性別計算），心率高於「靜息心率 + 25% 心率儲備」的清醒時段每一分鐘都會計入（並封頂斷點間隔），沒運動的日子也能反映日常走動；再加上 Mifflin–St Jeor 基礎代謝（身高體重），即為全日估計總消耗。
- **最大攝氧量 $`\text{VO}_2\max`$ 推估**：完全依據近 60 天真實戶外有氧運動推算（不靠靜息心率硬猜）。優先採用合格平地戶外跑步（$\ge 15\text{ 分鐘}$、$\ge 1.5\text{ km}$、時速 `5.4–21 km/h`、心率儲備 `55–98%`、有步頻時 $\ge 115\text{ spm}$），以最近最多 5 趟 **ACSM 跑步公式**（$`3.5 + (0.2 \times v_{\text{m/min}}) / \%\text{HRR}`$）中位數推算；無跑步紀錄時改採平地戶外快走（$\ge 15\text{ 分鐘}$、$\ge 1.6\text{ km}$、時速 `5.0–7.5 km/h`、心率儲備 `30–85%`）的 **Kline (1987) Rockport 一英里快走公式**。兩者皆具備五區心率覆蓋率防呆（有心率區間時須 $\ge 65\%$）以排除忘記停錶紀錄，達標運動會在「運動紀錄明細」直接顯示單次 $`\text{VO}_2\max`$，若無合格運動則提示前往戶外跑步或快走。
- **體能年齡（Fitness Age）**：將推估得到的 $`\text{VO}_2\max`$ 對照 **FRIEND Registry** 分性別與年齡常模，估算目前心肺機能對應的生理年齡。
- **完整指標演算法文件**：所有健康指標的詳細公式、權重、基準視窗與防呆規則請見 [GitHub Wiki — 健康指標與演算法詳解](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-TW)。

> **免責聲明：** MiBand Pulse 為運動健康與自我追蹤工具，**並非醫療器材**。手腕光學感測器（PPG）在夜間睡眠與穩定有氧時準確度佳，但劇烈晃動或睡眠分期判斷仍具穿戴裝置固有誤差，請搭配自身體感參考。

---

## 系統架構

```mermaid
flowchart LR
    Band["小米手環\n(如小米手環 11)"] -->|藍牙| MiApp["官方 Mi Fitness App"]
    MiApp -->|上傳| MiCloud["小米健康雲端\n(*.hlth.io.mi.com)"]

    subgraph Mobile["模式一：獨立手機 App（零伺服器）"]
        CapApp["Android APK / iOS IPA\n@miband-pulse/core + 本機 SQLite\nKeystore / Keychain 憑證加密"]
    end

    subgraph Server["模式二：自架伺服器（Docker / Node.js）"]
        Backend["Hono API + 背景自動排程\n@miband-pulse/core + SQLite (AES-256-GCM)\n內建靜態 PWA (:3000)"]
    end

    CapApp <-->|"原生 HTTPS 直連"| MiCloud
    Backend <-->|"HTTPS"| MiCloud
    PWA["瀏覽器 / iPhone PWA\n+ 家庭多帳號"] <-->|"HTTP / HTTPS"| Backend
    Shortcuts["選配：iOS 捷徑\nApple Health HRV"] -.->|"GET /api/export/hrv"| Backend
```

---

## 快速開始

想在手機上**免主機一裝即用**，選 **方式一：獨立手機 App**；想跑 **24 小時排程、全家多帳號、iPhone PWA 或 Apple Health 捷徑**，選 **方式二／三：自架伺服器**。

### 方式一：獨立手機 App（Android / iOS — 零伺服器免自架）

沒有 NAS、家用主機或 Docker 環境？`packages/mobile` 以 **Capacitor 8** 封裝共用介面與 `@miband-pulse/core` 生理運算核心，直接於手機本機 SQLite 保存近 120 天高頻心率／血氧與一年份睡眠／運動紀錄，並將小米登入憑證加密存放於 **Android Keystore（AES-256-GCM）／ iOS 僅限本機 Keychain（不進雲端備份）**，零後端伺服器即可運作。

- **Android（`.apk`）— 直接下載安裝：**
  - 👉 **[前往 GitHub Releases 下載最新正式簽章 Android APK](https://github.com/chiehmin/miband-pulse/releases/latest)**
  - 採用固定正式簽章金鑰，未來新版可直接覆蓋安裝不掉資料與登入狀態，並內建**自動檢查更新**提示。
  - 或於本機編譯：
    ```bash
    npm install
    npm run build:mobile
    npm run cap:sync:android -w @miband-pulse/mobile
    cd packages/mobile/android && ./gradlew assembleRelease
    ```
- **iOS（`.ipa`）— 預先編譯的未簽章 IPA ＋ AltStore 官方軟體源：**
  - ✨ **[一鍵加入 AltStore 官方軟體源](https://cmwang.dev/miband-pulse/#altstore-source)**（自動接收更新：`https://cmwang.dev/miband-pulse/altstore-source.json`）
  - 👉 **[前往 GitHub Releases 下載最新未簽章 iOS IPA](https://github.com/chiehmin/miband-pulse/releases/latest)**（`miband-pulse-x.y.z-ios-unsigned.ipa`）
  - 📖 **[完整 iOS Sideload 安裝指南（AltStore / Sideloadly / LiveContainer / TrollStore）](docs/ios-sideload.md#繁體中文指南)**
  - 不使用任何付費 Apple Developer 專屬權限，直接以免費 Apple ID 透過 **[AltStore](https://altstore.io/)**（推薦，支援官方軟體源自動更新與同區網 Wi-Fi 自動續簽）或 **Sideloadly** 重新簽章即可安裝；未來新版以同一工具與同一個 Apple ID 覆蓋安裝不會遺失本機資料與登入狀態。
  - 或於 macOS（需安裝 Xcode 與 CocoaPods）從原始碼編譯／上架 TestFlight：
    ```bash
    npm install
    npm run build:mobile
    npm run cap:sync:ios -w @miband-pulse/mobile
    open packages/mobile/ios/App/App.xcworkspace
    ```
  > **iOS 說明：** 免費 Apple ID 側載每 7 天需續簽一次（搭配 AltStore + AltServer 可於同區網 Wi-Fi 自動續簽）；若想在 iPhone 上完全免續簽，「方式二：自架伺服器 + Safari PWA」仍是零維護的最佳選擇。
- **手機操作體驗：** 支援下拉更新同步、今日頁左右滑動切換日期、固定頂部列、前景／背景自動同步，以及自動檢查 GitHub Releases 新版更新（Android 直接下載 APK、iOS 直接下載 IPA）。
- **Nightly 測試版（搶先體驗／發版前實測）：** 想在正式版發佈前測試最新修正？CI 通過 Android 模擬器開機測試後會自動更新固定網址的 Nightly 預覽版（完全不影響一般使用者的正式版更新與正式 AltStore 軟體源，且共用相同套件／Bundle ID，覆蓋安裝可保留本機 SQLite 資料與登入狀態）：
  - 🧪 **[前往 Nightly Pre-release 頁面](https://github.com/chiehmin/miband-pulse/releases/tag/nightly)**
  - 🤖 **[直接下載 Nightly Android APK](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-android.apk)** *（使用正式 release keystore 簽章，可直接覆蓋現有版本）*
  - 🍎 **[直接下載 Nightly iOS IPA](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa)** · **iOS Nightly AltStore 軟體源網址** *（於 AltStore → 軟體源 → `+` 貼上即可下拉一鍵更新 Nightly）*：
    ```text
    https://github.com/chiehmin/miband-pulse/releases/download/nightly/altstore-nightly-source.json
    ```

---

### 方式二：自架伺服器（使用 Docker / Docker Compose）

適合需要 **24 小時定時同步**、**全家人多帳號**、**iPhone Safari PWA** 或 **iOS 捷徑寫入 Apple Health** 的使用者。直接使用多架構映像（支援 `linux/amd64` 與 `linux/arm64`，適用 Linux、Mac、Synology NAS、QNAP、Raspberry Pi）：

```yaml
services:
  miband-pulse:
    image: ghcr.io/chiehmin/miband-pulse:latest
    pull_policy: always
    container_name: miband-pulse
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      - TZ=Asia/Taipei
      - PORT=3000
      - DATA_DIR=/app/data
      # 若有對外網開放連線，建議設定強密碼
      - API_AUTH_PASSWORD=
      - SYNC_INTERVAL_MINUTES=60
    volumes:
      - ./data:/app/data
```

一鍵啟動：

```bash
docker compose up -d
```

打開瀏覽器前往 **`http://localhost:3000`**（或 `http://<你的主機IP>:3000`），接著看下方 [初次連結小米帳號](#初次連結小米帳號)。

> **Synology NAS（Container Manager）使用者：** 在 `docker/` 下建立 `miband-pulse/data` 資料夾，用上方內容新增「專案」啟動後，可直接走 **Tailscale** 連線，或到 **控制台 → 登入入口網站 → 進階 → 反向代理伺服器** 設定 HTTPS 從外網連回。

---

### 方式三：自架伺服器（本機直接以 Node.js 執行，免 Docker）

需要 **Node.js `22.13+` 或 `24 LTS`**（macOS / Linux / Windows 皆可）：

```bash
git clone https://github.com/chiehmin/miband-pulse.git
cd miband-pulse
cp .env.example .env
npm install
npm run build
npm start
```

打開瀏覽器前往 **`http://localhost:3000`**。

---

### 在 iPhone 將自架版安裝為 PWA App

1. 若要在外面也能連回家，建議把 port `3000` 透過 **HTTPS** 開放（Tailscale Serve、Cloudflare Tunnel、Caddy、Nginx 或 Synology 反向代理），並於 `.env` / Compose 設定 `API_AUTH_PASSWORD`。
2. 用 **iPhone Safari** 打開你自己的伺服器網址。
3. 點底部 **分享按鈕 → 加入主畫面**（`MiBand Pulse`）。
4. 若有設定密碼，打開圖示後輸入密碼解鎖即可；內網 / Tailscale 未設密碼時會直接進入儀表板。

---

## 初次連結小米帳號

1. 切換到底部 **「設定」** 分頁。
2. 在 **小米運動健康（Mi Fitness）帳號** 區塊輸入你的 **小米帳號（Email / 手機 / ID）** 與 **密碼**，點擊 **「登入小米帳號」**。
   - 若觸發**二階段驗證**，系統會自動觸發寄出 **6 位數 Email 驗證碼**，直接填進黃色輸入框按 **「驗證並完成登入」** 即可。
   - 若出現**圖形驗證碼**，依圖片輸入即可繼續。
3. 系統會**優先快速探測登入對應的小米區域節點**（如台灣帳號落在 `sg.hlth.io.mi.com`），無資料時才併行探測其餘節點（`cn` / `us` / `de` / `ru` / `i2`），登入後也能隨時手動切換區域。
4. 登入成功後會先快速同步近期資料讓 **「今日」** 總覽幾秒內立刻呈現，隨後於背景自動補齊 **60 天歷史基準線**；之後依設定的自動同步間隔維持更新並自動續期 `passToken`。

### 選配：用 iOS 內建「捷徑」將 HRV 寫入 Apple Health

如果你使用自架伺服器模式，想同時把小米手環夜間測量到的 HRV 寫進 iPhone 的 Apple Health：
1. 到 **「設定 → iOS Shortcuts → Apple Health」** 複製你的 **個人 Shortcuts Bearer Token**（或於 `.env` 設定預設管理員用的 `API_ACCESS_TOKEN`）。
2. 在 iPhone 內建「**捷徑**」建立自動化：每天早上呼叫 `GET https://你的伺服器/api/export/hrv?days=3`（Header 帶 `Authorization: Bearer <你的 TOKEN>`）。
3. 用迴圈把回傳的 `hrvMs`（單位 `ms`）與 `isoTime` 接進蘋果原生的「**記錄健康樣本 → 心率變異性**」即可。

---

## 多使用者／家庭成員支援

只需要跑一台伺服器或一個 Docker 容器，全家人都能在同一個網址使用，每個人的小米帳號、生理基準線、運動紀錄、同步排程與捷徑匯出 Token 都完全獨立隔離：

1. 用管理員帳號進入 **「設定 → 家庭成員與多帳號」**，點擊 **「新增成員」** 填入顯示名稱、登入帳號（英文/數字）、密碼與角色。
2. 家人只需在手機瀏覽器打開同一個網址、輸入各自的帳號與密碼登入（帳號欄留白預設登入 `admin`），即可連結自己的小米運動健康帳號與手環。
3. 若伺服器未啟用密碼鎖，頂部右上角會出現成員切換選單，可直接在介面切換不同家人檢視。
4. 既有的單人版 SQLite 資料庫會在啟動時**自動無痛升級**，所有歷史數據與小米登入憑證完整保留在預設 `admin` 帳號底下。

---

## 環境變數一覽

| 變數名稱 | 預設值 | 說明 |
|---|---|---|
| `PORT` | `3000` | HTTP 服務監聽埠號 |
| `HOST` | `0.0.0.0` | 綁定網路介面 |
| `DATA_DIR` | `./data` | 資料庫（`miband-pulse.db`）與金鑰檔（`.secret`）儲存目錄 |
| `TZ` | `Asia/Taipei` | 統計每日睡眠、靜息心率與步數使用的 IANA 時區 |
| `API_AUTH_PASSWORD` | *（空）* | 設定後即啟用密碼鎖，前端解鎖會換發 30 天 HMAC Bearer Token |
| `API_ACCESS_TOKEN` | *（空）* | 選配的固定長效 Bearer Token（適合給 iOS 捷徑或直接貼入解鎖） |
| `APP_SECRET` | *（自動產生）* | 32-byte 加密與簽章金鑰（留空時自動產生並寫入 `${DATA_DIR}/.secret`） |
| `SYNC_INTERVAL_MINUTES` | `60` | 背景自動同步間隔分鐘數（設 `0` 關閉） |
| `CORS_ORIGIN` | *（空）* | 跨來源允許清單（預設留空僅允許同源；有跨站 API 需求時再填入逗號分隔來源） |
| `TRUST_PROXY` | `0` | 僅在可信反向代理後方設為 `1`，讓登入限流正確採用 `X-Forwarded-For` |

---

## 隱私與安全設計

- **健康資料零中繼伺服器：** 你的小米憑證與所有健康／運動數據僅直接連線至小米官方伺服器（`account.xiaomi.com`、`sts-hlth.io.mi.com`、`*.hlth.io.mi.com`），絕不經由任何開發者後端。手機版 `MiHttpPlugin` 亦強制 HTTPS 與小米域名白名單，跨主機重新導向會自動剝離 `Cookie` 與 `Authorization`。
- **靜態加密儲存：** 小米登入後的 `serviceToken`、`ssecurity`、`passToken` 以 **AES-256-GCM** 加密存入 SQLite（獨立手機 App 採用硬體支援的 **Android Keystore AES-256-GCM / iOS 僅限本機 Keychain**，並排除於雲端與換機備份之外）；你的小米登入密碼不會寫入硬碟。個人捷徑 Token（`mpk_*`）嚴格限縮為唯讀 `GET /api/export/*`。
- **可關閉的匿名使用統計：** 為了統計實際活躍的安裝數，App 會向 [Umami](https://umami.is/) 傳送匿名心跳：首次安裝送一次 `install`，待小米帳號設定與同步完成後，每天最多一次 `daily_active`、每月最多一次 `monthly_active`，並附上**在本機隨機產生的安裝 ID**（自架伺服器則由所有瀏覽器共用同一組隨機 instance ID）。`daily_active` 內容包含平台、版本、介面語系／主題、小米區域、經白名單解析的手環市售型號名稱（如 `Xiaomi Smart Band 11 NFC`，未收錄時退回公開型號代碼 `miwear.watch.*`，絕不含序號／MAC／自訂名稱）、近 7 天運動次數、是否有夜間 HRV，以及安裝天數區間；單次事件包含小米登入步驟結果（成功／驗證／錯誤分類）、去重後的同步錯誤分類與手動切換區域。不使用 Cookie，絕不含任何小米帳號、Email、裝置序號或個人健康數值；App 也會自動檢查 GitHub Releases 新版。你可隨時於 **「設定」** 中一鍵關閉匿名統計。
- **防暴力破解：** `/api/auth/login` 採用常數時間比對（`crypto.timingSafeEqual`）與單一 IP 速率限制（每 15 分鐘最多嘗試 10 次）。

---

## 開發指令

```bash
npm run dev          # 同時啟動後端 API (:3000) 與 Vite 前端 (:5173) 熱重載
npm run dev:mobile   # 於瀏覽器預覽獨立手機版介面 (:5174)
npm test             # 執行 Vitest 單元與整合測試（core / server / web / mobile / scripts）
npm run typecheck    # 全工作區 TypeScript 型別檢查（core / server / web / mobile）
npm run build        # 編譯正式版 core、PWA 靜態檔與後端程式
npm run build:mobile # 編譯 core 與 Capacitor 手機版前端資源
npm run cap:sync     # 編譯手機版並同步至 Android / iOS 原生專案
```

## 支持專案

MiBand Pulse 完全免費開源、無廣告。如果你喜歡這個專案，歡迎請作者喝杯咖啡支持持續開發與維護：

- ☕ **[透過 PayPal 請我喝杯咖啡](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)** *（建議金額：S \$3 · M \$5 · L \$10 · XL \$20 USD，可自由輸入）*

## 致謝

小米 Passport 加密協議（`SkippedRC4`、`MiCloudSigner`、STS `clientSign` 與 Mi Fitness 欄位解析規格）參考了開源專案 [better-mi-fitness-sync](https://github.com/ilyasaftr/better-mi-fitness-sync)。

## 授權條款

Copyright © 2026 **Chieh-Min Wang (chiehmin)**。

本專案採用 **[CC BY-NC-SA 4.0](LICENSE)**（姓名標示－非商業性－相同方式分享 4.0 國際）授權：
- **姓名標示（BY）：** 使用或改作時必須明確標註原作者 Chieh-Min Wang（`chiehmin`）與本專案出處。
- **非商業性（NC）：** 禁止將本專案或其衍生作品用於任何商業用途。
- **相同方式分享（SA）：** 若修改、延伸或基於本專案開發衍生作品，必須同樣以 **CC BY-NC-SA 4.0** 條款開源釋出。
