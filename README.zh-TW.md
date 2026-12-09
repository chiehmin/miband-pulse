<div align="center">

<img src="packages/web/public/icon.svg" alt="MiBand Pulse Logo" width="88" height="88" />

# MiBand Pulse

**把你的小米手環變成自架版 Recovery、Strain 與 Sleep 體能教練——靈感來自 Bevel 與 WHOOP，採用公開透明的運動生理公式，免訂閱費、免 \$99 美金蘋果開發者帳號。**

[English](README.md) · [繁體中文](README.zh-TW.md)

[![Live PWA](https://img.shields.io/badge/PWA-開啟網頁版-10b981?style=for-the-badge&logo=pwa&logoColor=white)](https://cmwang.dev/miband-pulse/)
[![GitHub CI & Docker](https://img.shields.io/github/actions/workflow/status/chiehmin/miband-pulse/ci.yml?style=for-the-badge&label=CI%20%26%20Docker)](https://github.com/chiehmin/miband-pulse/actions)
[![Node.js 22.13+](https://img.shields.io/badge/Node.js-22.13%2B%20%2F%2024%20LTS-339933?style=for-the-badge&logo=node.js&logoColor=white)](#方式一本機直接以-nodejs-執行免-docker)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue?style=for-the-badge)](LICENSE)

</div>

---

## 畫面預覽

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/today.png" alt="今日儀表板" width="260" /><br />
      <sub><b>今日總覽</b> · Recovery、Strain、Sleep、HRV 與心率區間</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/trends.png" alt="30 天個人基準線趨勢" width="260" /><br />
      <sub><b>個人基準線趨勢</b> · HRV ±1 SD 基準帶與恢復／負荷對照</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/connect.png" alt="遠端伺服器連線設定" width="260" /><br />
      <sub><b>前後端分離 PWA</b> · 填入自己的伺服器網址即可安全連線</sub>
    </td>
  </tr>
</table>

---

## 為什麼要做 MiBand Pulse？

新款小米穿戴裝置（例如 **小米手環 11**、**小米手環 10 Pro** 與小米手錶）其實已經能紀錄連續心率、靜息心率、睡眠分期、血氧 SpO₂ 與夜間 **HRV**，但在 iPhone 上有兩道高牆：

1. **官方 Mi Fitness 不會把 HRV 寫進 Apple Health**：多數手環使用 RMSSD、Apple Health 只收 SDNN，而且品牌商傾向把恢復度分析鎖在自家 App 內。
2. **在 iPhone 側載自製 HealthKit App 需要每年 \$99 美金的付費 Apple Developer 帳號**：免費 Apple ID 無法簽署 `com.apple.developer.healthkit` 權限，每隔幾天還會掉簽。

**MiBand Pulse** 直接跳過 Apple Health 的簽名限制：
- 輕量後端跑在你自己的電腦、NAS、Raspberry Pi 或 VPS 上，定時向小米雲端（`*.hlth.io.mi.com`）拉取數據。
- 用透明且經過單元測試的運動生理演算法，算出專屬你的 **Recovery（恢復度）**、**Strain（心血管負荷）** 與 **Sleep Need（動態睡眠需求）**。
- 在 iPhone Safari 開啟深色極簡 **PWA**（可直接連自己的後端，或使用公開託管的 [PWA 入口](https://cmwang.dev/miband-pulse/) 連回自家後端）並「加入主畫面」——**完全免費、永遠不會過期、健康資料 100% 留在自己手上**。

---

## 這些指標是怎麼算出來的？（完整公式透明公開）

所有分析邏輯都在 [`packages/server/src/analytics/`](packages/server/src/analytics) 中以無副作用純函式實作，沒有任何商業黑箱。

### 1. Recovery 恢復度（`0–100%`）

依據運動科學界的 **HRV 導向訓練（HRV-Guided Training）**研究（*Plews, Laursen, Buchheit 等人*）：比起跟別人的絕對數值比較，**比對夜間 $\ln(\text{RMSSD})$ 與靜息心率（RHR）相對於「自己過去 30–60 天基準線」的偏離程度（Z-score）**，更能準確反映自律神經疲勞與恢復狀態。

每天計算時，系統會取目標日前最多 **60 天**的個人歷史（累積滿 7 天後結束校準標示）：

1. **夜間 HRV（權重 `45%`）：**
   依照運動科學慣例先取自然對數 $\ln(\text{HRV})$ 消除右偏分佈，再算 Z-score：
   $$z_{\text{HRV}} = \frac{\ln(\text{HRV}_{\text{今日}}) - \mu_{\ln(\text{HRV})}}{\max(\sigma_{\ln(\text{HRV})},\ 0.12)}$$
2. **靜息心率 RHR（權重 `30%`，反向計分）：**
   靜息心率越低於個人平常均值，代表心血管恢復越充分：
   $$z_{\text{RHR}} = \frac{\mu_{\text{RHR}} - \text{RHR}_{\text{今日}}}{\max(\sigma_{\text{RHR}},\ 2.5)}$$
3. **睡眠表現（權重 `25%`）：**
   直接整合當晚的睡眠分數（見下方計算方式）。
4. **分數映射與防呆機制：**
   - 當所有數值剛好落在個人基準線（$z = 0$）時，對應為 **`70` 分**（$z = +1.5 \rightarrow 98$ 分，$z = -1.5 \rightarrow 42$ 分）。
   - 若夜間平均血氧 SpO₂ 低於 `94%`，會依幅度扣減最多 `15` 分作為生理壓力提醒。
   - 若某晚沒有獨立 HRV 數值（例如配戴過鬆或不支援的舊款手環），權重會自動按比例重新分配給 RHR 與睡眠，並在介面清楚標示。

| 燈號 | 分數區間 | 訓練與作息建議 |
|---|---|---|
| 🟢 **綠燈** | `67–100%` | **狀態極佳** · 自律神經恢復高於或處於基準線之上，適合安排高強度間歇或突破訓練。 |
| 🟡 **黃燈** | `34–66%` | **狀態平穩** · 身體處於正常維持區間，適合中低強度有氧或既定課表。 |
| 🔴 **紅燈** | `1–33%` | **恢復偏低** · 與個人基準相比明顯受壓（疲勞、睡不好、生病前兆），建議優先休息。 |

---

### 2. Strain 心血管負荷（`0–100%` 與 WHOOP 等效 `0–21`）

採用運動生理學經典的 **Banister 指數訓練衝量（TRIMP）模型**（*Banister, 1991*）——因為血乳酸與心血管系統負荷並非隨心率線性上升，而是**隨心率呈指數暴增**。

1. **儲備心率百分比（$\%HRR$）：**
   最大心率預設採用 **Tanaka 公式**（*Tanaka et al., 2001*）：$HR_{\max} = 208 - 0.7 \times \text{年齡}$（也可在設定頁手動覆蓋）：
   $$\%HRR = \text{clamp}\left(\frac{HR - RHR}{HR_{\max} - RHR},\ 0,\ 1.05\right)$$
2. **超過日常靜坐門檻的指數積分：**
   僅針對 $\%HRR > 0.25$ 的心率樣本累計每分鐘負荷：
   $$\Delta \text{TRIMP} = \Delta t_{\min} \cdot \%HRR \cdot 0.64 \cdot e^{k \cdot \%HRR}$$
   其中男性 $k = 1.92$、女性 $k = 1.67$、中性預設 $k = 1.80$。
   - **離腕斷層保護：** 相鄰心率樣本間隔超過 `15 分鐘` 時不進行內插（該點僅算 1 分鐘），避免拿下手環充電時誤灌水負荷。
3. **對數曲線映射（與 WHOOP / Bevel 相同特性）：**
   前期累積容易，越接近高負荷越難往上推：
   $$\text{Strain}_{\%} = \min\left(100,\ \text{round}\left(\frac{\ln(1 + \text{TRIMP}/18)}{\ln(1 + 320/18)} \times 100\right)\right), \qquad \text{Strain}_{21} = \frac{\text{Strain}_{\%}}{100} \times 21$$

| 單日 TRIMP | Strain（`0–100%`） | WHOOP 等效（`0–21`） | 體感參考 |
|---:|---:|---:|---|
| `10` | `~15%` | `~3.2` | 休息日／辦公室日常 |
| `40` | `~40%` | `~8.4` | 散步、伸展或輕度活動 |
| `100` | `~63%` | `~13.2` | 45–60 分鐘節奏跑或重訓 |
| `200+` | `~84%+` | `~17.6+` | 長距離耐力運動或高強度比賽 |

系統同時會把當日心率拆成 **Zone 1–5 訓練區間分鐘數**（分別對應最大心率的 `50–60%`、`60–70%`、`70–80%`、`80–90%`、`90%+`）。

---

### 3. Sleep 睡眠分數與動態睡眠需求

參考睡眠醫學 **Borbély 兩過程模型（Process S 睡眠恆定壓力）**：

- **動態睡眠需求（Dynamic Sleep Need）：**
  $$\text{睡眠需求} = \text{基礎目標} + \min(90\text{分},\ 0.4 \times \text{前日睡眠債}) + \text{昨日高負荷修復加成}_{\le 45\text{分}}$$
  *（昨日 Strain 超過 `40%` 後會按比例增加最多 45 分鐘修復睡眠時間。）*
- **睡眠分數（`0–100%`）：**
  - `60%` **總睡眠時長達成率**（實際睡眠 / 動態睡眠需求）
  - `20%` **睡眠效率**（讀取手環 `sleep_efficiency`，`60%–90%+` 線性給分）
  - `20%` **修復期比例**（深睡 Deep + REM 佔總睡眠比例，達 `40%` 以上滿分）

> **免責聲明：** MiBand Pulse 為運動健康與自我追蹤工具，**並非醫療器材**。手腕光學感測器（PPG）在夜間睡眠與穩定有氧時準確度佳，但劇烈晃動或睡眠分期判斷仍具穿戴裝置固有誤差，請搭配自身體感參考。

---

## 系統架構

```mermaid
flowchart LR
    Band["小米手環\n(如小米手環 11)"] -->|藍牙| MiApp["官方 Mi Fitness App"]
    MiApp -->|上傳| MiCloud["小米健康雲端\n(*.hlth.io.mi.com)"]

    subgraph Backend["你的自架後端（Node.js / Docker）"]
        Scheduler["背景定時同步排程\n+ passToken 自動續期"]
        MiClient["MiClient (TypeScript)\nPassport 登入 + SkippedRC4"]
        Engine["生理分析引擎\nRecovery · TRIMP · Sleep"]
        API["Hono API (Bearer + CORS)\n+ 內建靜態 PWA"]
        DB[("SQLite (node:sqlite)\n憑證 AES-256-GCM 加密")]
        Scheduler --> MiClient <-->|HTTPS| MiCloud
        MiClient --> DB --> Engine --> API
    end

    PWA["iPhone PWA / 瀏覽器\n(cmwang.dev/miband-pulse 或同源網址)"] <-->|"HTTPS + Bearer Token\n(不受 iOS ITP Cookie 封鎖)"| API
    Shortcuts["選配：iOS 捷徑\n記錄健康樣本"] -.->|"GET /api/export/hrv"| API
```

---

## 快速開始

不綁定特定作業系統或 NAS——**不用裝 C++ 編譯工具、不用付費雲端、不用付費蘋果開發者帳號**。

### 方式一：本機直接以 Node.js 執行（免 Docker）

需要 **Node.js `22.13+` 或 `24 LTS`**（macOS / Linux / Windows 皆可）：

```bash
git clone https://github.com/chiehmin/miband-pulse.git
cd miband-pulse
cp .env.example .env
npm install
npm run build
npm start
```

打開瀏覽器前往 **`http://localhost:3000`**，接著看下方 [初次連結小米帳號](#初次連結小米帳號)。

---

### 方式二：使用 Docker / Docker Compose（Linux、Mac、Synology NAS、QNAP、Raspberry Pi）

直接使用 GitHub Actions 自動建置的多架構映像（支援 `linux/amd64` 與 `linux/arm64`）：

```yaml
services:
  miband-pulse:
    image: ghcr.io/chiehmin/miband-pulse:latest
    container_name: miband-pulse
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      - TZ=Asia/Taipei
      - PORT=3000
      - DATA_DIR=/app/data
      # 若要透過 HTTPS 對外連線，請務必設定強密碼
      - API_AUTH_PASSWORD=改成你的強密碼
      - CORS_ORIGIN=*
      - SYNC_INTERVAL_MINUTES=60
    volumes:
      - ./data:/app/data
```

啟動容器：

```bash
docker compose up -d
```

> **Synology NAS（Container Manager）使用者：** 在 `docker/` 下建立 `miband-pulse/data` 資料夾，用上方內容新增「專案」啟動後，到 **控制台 → 登入入口網站 → 進階 → 反向代理伺服器** 設定 HTTPS（或直接走 **Tailscale**）即可從外面連回家。

---

### 方式三：在 iPhone 安裝為 PWA App（支援遠端連線）

1. 將你的後端透過 **HTTPS** 開放給手機連線（例如 Synology 反向代理、Caddy、Nginx、Cloudflare Tunnel 或 Tailscale Serve），並於 `.env` 設定 `API_AUTH_PASSWORD`。
2. 用 **iPhone Safari** 打開 **[https://cmwang.dev/miband-pulse/](https://cmwang.dev/miband-pulse/)**（或直接開你自己的 HTTPS 後端網址）。
3. 點底部 **分享按鈕 → 加入主畫面**（`MiBand Pulse`）。
4. 從桌面圖示打開後，輸入你的 **後端伺服器網址** 與 **密碼**（或 `API_ACCESS_TOKEN`）：
   - 採用 `Authorization: Bearer` Token 存在手機本機，完全避開 iOS Safari ITP 封鎖跨網域 Cookie 的問題。
   - **不同人可以共用同一個公開 PWA 介面**，但每個人的小米帳號與健康資料庫完全留在各自架設的伺服器裡。

---

## 初次連結小米帳號

1. 切換到底部 **「設定」** 分頁。
2. 在 **小米運動健康（Mi Fitness）帳號** 區塊輸入你的 **小米帳號（Email / 手機 / ID）** 與 **密碼**，點擊 **「登入並同步 60 天資料」**。
   - 若觸發**二階段驗證**，系統會自動觸發寄出 **6 位數 Email 驗證碼**，直接填進黃色輸入框按 **「驗證並完成登入」** 即可。
   - 若出現**圖形驗證碼**，依圖片輸入即可繼續。
3. 系統會**自動探測全球 6 個小米伺服器節點**（`cn` / `sg` / `us` / `de` / `ru` / `i2`）並自動切到你最新資料所在的區域（台灣帳號通常落在 `sg.hlth.io.mi.com`），登入後也能隨時在設定卡片手動切換區域。
4. 系統會自動回溯同步 **60 天歷史資料**建立個人基準線，之後每 `SYNC_INTERVAL_MINUTES`（預設 60 分鐘）自動增量同步並續期 `passToken`。

### 選配：用 iOS 內建「捷徑」將 HRV 寫入 Apple Health

如果你還是想在 Apple Health（或 Bevel）裡看到小米手環的 HRV，可以不用付 \$99 開發者帳號：
1. 在 `.env` 設定一組 `API_ACCESS_TOKEN`。
2. 在 iPhone 內建「**捷徑**」建立自動化：每天早上呼叫 `GET https://你的伺服器/api/export/hrv?days=3`（Header 帶 `Authorization: Bearer <API_ACCESS_TOKEN>`）。
3. 用迴圈把回傳的 `hrvMs`（單位 `ms`）與 `isoTime` 接進蘋果原生的「**記錄健康樣本 → 心率變異性**」即可。

---

## 環境變數一覽

| 變數名稱 | 預設值 | 說明 |
|---|---|---|
| `PORT` | `3000` | HTTP 服務監聽埠號 |
| `HOST` | `0.0.0.0` | 綁定網路介面 |
| `DATA_DIR` | `./data` | 資料庫（`miband-pulse.db`）與金鑰檔（`.secret`）儲存目錄 |
| `TZ` | `Asia/Taipei` | 統計每日睡眠、靜息心率與步數使用的 IANA 時區 |
| `API_AUTH_PASSWORD` | *（空）* | 設定後即啟用密碼鎖，前端登入會換發 30 天 HMAC Bearer Token |
| `API_ACCESS_TOKEN` | *（空）* | 選配的固定長效 Bearer Token（適合給 iOS 捷徑或直接貼入 PWA） |
| `APP_SECRET` | *（自動產生）* | 32-byte 加密與簽章金鑰（留空時自動產生並寫入 `${DATA_DIR}/.secret`） |
| `CORS_ORIGIN` | `*` | 允許跨網域連線的前端 PWA 來源（可設為特定網域如 `https://cmwang.dev`） |
| `SYNC_INTERVAL_MINUTES` | `60` | 背景自動同步間隔分鐘數（設 `0` 關閉） |

---

## 隱私與安全設計

- **零第三方中繼伺服器：** 後端只直接連線至小米官方伺服器（`account.xiaomi.com`、`sts-hlth.io.mi.com`、`*.hlth.io.mi.com`）。
- **靜態加密儲存：** 小米登入後的 `serviceToken`、`ssecurity`、`passToken` 以 **AES-256-GCM** 加密存入 SQLite；你的小米登入密碼不會寫入硬碟。
- **防暴力破解：** `/api/auth/login` 採用常數時間比對（`crypto.timingSafeEqual`）與單一 IP 速率限制（每 15 分鐘最多嘗試 10 次）。

---

## 開發指令

```bash
npm run dev        # 同時啟動後端 API (:3000) 與 Vite 前端 (:5173) 熱重載
npm test           # 執行 Vitest 單元測試與 API 整合測試
npm run typecheck  # 前後端 TypeScript 型別檢查
npm run build      # 編譯正式版 PWA 靜態檔與後端程式
```

## 致謝

小米 Passport 加密協議（`SkippedRC4`、`MiCloudSigner`、STS `clientSign` 與 Mi Fitness 欄位解析規格）參考了開源專案 [better-mi-fitness-sync](https://github.com/ilyasaftr/better-mi-fitness-sync)。

## 授權條款

[MIT](LICENSE)
