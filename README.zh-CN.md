<div align="center">

<img src="packages/web/public/icon.svg" alt="MiBand Pulse Logo" width="88" height="88" />

# MiBand Pulse

**补足小米手环官方 App 的进阶分析缺口——免费开源的 Android / iOS 手机 App，以公开透明的运动科学公式计算恢复度、身体异常雷达、全天压力、运动负荷、睡眠深度与体能年龄，并支持可选自带 AI（Bring Your Own AI）分析与饮食拍照记录，免订阅、数据完全自主。**

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md)

**[项目官网](https://cmwang.dev/miband-pulse/zh-cn/)** · **[在线体验 Demo](https://cmwang.dev/miband-pulse/demo/?lang=zh-CN)** · **[Google Play 下载](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)** · **[App Store 下载](https://apps.apple.com/app/id6853649802)** · **[指标算法 Wiki](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-CN)**

[![Latest Release](https://img.shields.io/github/v/release/chiehmin/miband-pulse?style=flat&label=Release&color=10b981)](https://github.com/chiehmin/miband-pulse/releases/latest)
[![CI & Docker](https://img.shields.io/github/actions/workflow/status/chiehmin/miband-pulse/ci.yml?style=flat&label=CI%20%26%20Docker)](https://github.com/chiehmin/miband-pulse/actions)
[![Google Play](https://img.shields.io/badge/Google%20Play-Download-10b981?style=flat&logo=googleplay&logoColor=white)](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)
[![App Store](https://img.shields.io/badge/App%20Store-Download-10b981?style=flat&logo=apple&logoColor=white)](https://apps.apple.com/app/id6853649802)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-6b7280?style=flat)](LICENSE)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-PayPal-f59e0b?style=flat&logo=paypal&logoColor=white)](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)

</div>

---

## 界面预览

<p align="center">
  <img src="docs/screenshots/zh-CN/readme-hero.png" alt="MiBand Pulse 桌面与手机今日总览（深色主题）" width="100%" />
  <br />
  <sub><b>今日总览（深色主题）</b> · 恢复度／负荷／睡眠圆环、夜间 HRV、静息心率、血氧 SpO₂、身体异常雷达、睡眠深度与心率＋步数曲线</sub>
</p>

<p align="center">
  <img src="docs/screenshots/zh-CN/readme-mobile.png" alt="MiBand Pulse 手机 App 四大标签页界面预览（今日、趋势、活动、设置）" width="100%" />
  <br />
  <sub><b>独立手机 App（4 大标签页 · Android / iOS）</b> · 今日总览（深色）、趋势与 7/30 天对比（浅色）、活动与体能年龄（深色）、小米云端与设置（深色）</sub>
</p>

<p align="center">
  <img src="docs/screenshots/zh-CN/readme-ai.png" alt="MiBand Pulse 可选自带 AI 助手（Bring Your Own AI）对话与模型设置界面（深色主题）" width="100%" />
  <br />
  <sub><b>自带 AI 助手（Bring Your Own AI · 默认关闭）</b> · 支持下滑收起的底部 AI 对话弹窗、实时调节思考程度、近 30 天摘要解读、可搜索模型列表与多提供商配置</sub>
</p>

<p align="center">
  <img src="docs/screenshots/zh-CN/readme-trends.png" alt="MiBand Pulse 桌面版 30 天个人基线趋势与多期对比（浅色主题）" width="100%" />
  <br />
  <sub><b>长期个人基线趋势（浅色主题）</b> · 今日 vs. 7 天 vs. 30 天多期对照表、30 天恢复度／负荷、夜间 HRV、静息心率与压力×HRV 关联</sub>
</p>

---

## 为什么做 MiBand Pulse？

新款小米穿戴设备（例如 **小米手环 11**、**小米手环 10 Pro** 与小米手表）硬件本身已经能够完整测量连续心率、静息心率、日间压力、睡眠分期、血氧 SpO₂、运动轨迹与夜间 **HRV**，但官方软件生态仍有两大缺口：

1. **官方 App 缺少长周期生理趋势与训练负荷评估**：官方小米运动健康（Mi Fitness）偏重单日步数与睡眠摘要，缺少个人 30–60 天基线 HRV 恢复度、身体异常雷达、压力×隔夜 HRV 关联、Banister TRIMP 负荷、今日 vs. 7/30 天多期对照、ACWR 训练平衡与海拔校正 VO₂ max／体能年龄。
2. **无法完整接入 iOS Apple Health**：官方小米运动健康并未将夜间 HRV 与完整恢复指标同步至 Apple Health，导致 iPhone 用户难以直接把这些手环数据交给第三方健康分析 App 使用。

### 支持的核心健康指标

所有算法均在 [`packages/core/src/analytics/`](packages/core/src/analytics) 中以无黑箱纯函数实现，清晰归类于 **4 大标签页**（`今日`、`趋势`、`活动`、`设置`）：

| 指标 | 计算内容说明 |
|---|---|
| **Recovery 恢复度与 7 日 HRV 状态** | 夜间 `ln(HRV)`（45%）、静息心率（30%）、睡眠表现（25%）与低血氧惩罚对照个人 60 天基线，并以 7 日 HRV 平衡状态区分短期波动与真实趋势 |
| **身体异常雷达（Health Monitor）** | 持续监测 4 项夜间指标（静息心率、`ln(HRV)`、夜间血氧中位数与呼吸频率）对照 MAD 抗干扰 60 天基线；分级预警（`留意身体变化` / `建议减量休息`）、警示日自动将建议负荷锁定在 `0–25%`，并内置跨时区防误报 |
| **Strain 心血管负荷与心率步数** | 分性别 Banister 指数 TRIMP、轻量活动二次渐进曲线、15 分钟离腕保护、Zone 1–5 心率区间与每小时步数叠加曲线 |
| **睡眠分数、深度指标与跨时区保护** | 显示当地入睡／起床时间与日间午睡（35% 睡眠债折抵）、Borbély Process S 动态需求、入睡耗时、夜醒次数、作息规律（周末时差）、呼吸速率质量与跨时区防呆保护 |
| **自研全天压力与 HRV 关联分析** | 默认采用 Whoop 原理的非运动 15 分钟 `p25` 地板心率模型（对照 60 天 RHR／HRR、扣除步行步数抬升，并排除睡眠、跨午夜 45 分钟运动 EPOC 与未记录有氧；设置页可切换小米原生压力），并自动对照高压日与隔夜 HRV 变化 |
| **今日 vs. 7 天 vs. 30 天多期对比** | 排除当日（无自我稀释）的 `[D-7..D-1]` 与 `[D-30..D-1]` 9 项生理／活动指标分组对照表 |
| **海拔校正 VO₂ max 与体能年龄** | 严格依据近 60 天平地户外跑（ACSM）或健走（Rockport）推估，自动排除起伏地形与忘记停表，并对照 FRIEND 同龄分级常模 |
| **训练负荷（ACWR）、运动记录与热量** | 7/28 天负荷平衡与每周 Z2+ 有氧目标、可按运动类型筛选并展开心率区间／配速／海拔／血氧的运动列表，以及全天 Flex-HR 热量估算 |
| **饮食拍照记录（可选）** | 支持离线拍摄／选取餐食照片、历史回顾与存储空间管理，端侧自动压缩并移除 EXIF／GPS，仅私密保存在本地或自建服务器 |

### 亮点功能：自带 AI 助手（Bring Your Own AI，可选）

想直接用自然语言询问近期的恢复度、睡眠与训练趋势，或拍张餐食照快速估算热量，又不想被绑定高价 AI 月费订阅？随时在 **「设置 → AI 助手（可选）」** 填入你自己的 API 密钥即可启用：

- **默认关闭、界面零干扰**：未启用前不会显示任何 AI 按钮、横幅或饮食估算提示，保持清爽的 4 大标签页布局。
- **8 种提供商预设 × 单一模型配置**：内置 **Google Gemini、Anthropic Claude、OpenAI、DeepSeek、OpenRouter、Moonshot、Ollama** *（免 API 密钥；移动端需经 HTTPS 反向代理，自建服务器需设 `ALLOW_AI_LOCAL_NETWORK=true` 且仅本机 loopback 允许 `http://`）* 与自定义端点（支持 `openai-chat`、`anthropic`、`gemini` 三种协议）。每组配置只需选择**一个模型**即可同时处理健康对话与饮食照片估算 *（照片估算需使用支持视觉的模型）*，并内置可搜索模型列表（OpenRouter 支持按每周热度排序）。
- **可调思考程度（Thinking Level）**：可直接在支持下滑收起的底部 AI 对话弹窗或设置页实时切换 `自动 / 关闭 / 低 / 中 / 高`，按需平衡推理深度、响应速度与 Token 消耗。
- **直连提供商、隐私优先**：API 密钥通过 Android Keystore／iOS Keychain（自建版 AES-256-GCM）加密保存并严格绑定端点来源（绝不存于 `localStorage`），启用前需针对确切域名勾选同意。对话仅发送去标识化健康摘要（含近 30 天数据与预先汇总统计）；餐食照片仅在你主动点击 **「AI 估算」** 时发出。
- 📖 **[完整 AI 架构、安全与发送数据说明](docs/ai-health-analysis.md)**

### 亮点功能：身体异常雷达（Health Monitor）

过度疲劳、熬夜炎症或感冒初期的自主神经偏移，往往比自觉不适早 **1–2 天**出现。[`calculateHealthMonitor`](packages/core/src/analytics/healthMonitor.ts) 每天自动以近 60 天 **MAD 抗离群值个人基线**（需满 `≥ 7` 天才启用 Z-score，避免首周误报）扫描四项夜间生理指标：

- **四维夜间监测**：静息心率（`z ≥ +1.5 / +2.0` 且 `+3 / +4 bpm`）、夜间 `ln(HRV)`（`z ≤ -1.0 / -1.5`）、夜间主睡眠血氧中位数（`< 95% / < 94%` 或较个人基线下降 `≥ 2.5%`）与夜间呼吸频率（`≥ 20 / ≥ 21 次/分` 或显著升高）。
- **分级预警 × 自动调降负荷**：按偏离程度分为 `正常` → `留意身体变化（Watch）` → `建议减量休息（Alert）`；一旦进入 `Alert`，系统会自动将当日 **建议负荷目标锁定在 `0–25%`（`0.0–5.3`）**，提醒优先休息补水。
- **跨时区飞行保护**：检测到跨越 `≥ 3 小时` 时区飞行后的生理适应期间，会自动过滤单纯 RHR/HRV 的边界 `Watch` 噪声，同时完整保留所有 `Alert` 与低血氧／呼吸异常预警。
- 👉 **[一键预览在线 Demo 异常警示日](https://cmwang.dev/miband-pulse/demo/nightly/?lang=zh-CN&preview=alert)** · 📖 **[完整雷达判定公式与阈值（Wiki）](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-CN#8-%E8%BA%AB%E4%BD%93%E5%BC%82%E5%B8%B8%E9%9B%B7%E8%BE%BEhealth-monitor)**

> 📖 **完整数学公式与阈值参数**：请参阅 **[GitHub Wiki — 健康指标与算法详解](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms-zh-CN)**。

> **免责声明：** MiBand Pulse 为开源运动健康与自我追踪工具，**并非医疗器械**。

---

## 快速开始（Android / iOS 手机 App）

直接在手机安装即可使用。近 155 天高频心率／血氧／压力与一年份睡眠／运动记录均保存在手机本地 SQLite，小米登录凭证加密存放于 **Android Keystore（AES-256-GCM）／ iOS 仅限本地 Keychain**。

| 平台 | 商店状态 | 获取方式 |
| :--- | :--- | :--- |
| **Web 在线体验** | 免安装立即可用 | [正式版 Demo](https://cmwang.dev/miband-pulse/demo/?lang=zh-CN) · [Nightly Demo](https://cmwang.dev/miband-pulse/demo/nightly/?lang=zh-CN) |
| **Android** | 🟢 **Google Play 已上架** | [Google Play 下载](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse) · [独立 APK 下载](#android) |
| **iOS** | 🟢 **App Store 已上架** | [App Store 下载](https://apps.apple.com/app/id6853649802) · [独立 IPA 下载](#ios) |
| **桌面端 / NAS** | 可选自建 Web App | [自建部署指南 (Wiki)](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-CN) |

<a id="android"></a>

### Android
- 👉 **[前往 Google Play 下载](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)** *（推荐 — 支持自动更新）*
- 📦 **手动安装（无 Google Play 设备，如中国大陆设备）：** [前往 GitHub Releases 下载最新正式签名 APK](https://github.com/chiehmin/miband-pulse/releases/latest) *（新版会在 App 内提醒，可直接覆盖旧版 APK 升级）*
- 支持 Android 7.0+，所有历史记录均保存在手机本地。
- *提醒：Google Play 版与 GitHub APK 版签名密钥不同，互相切换前请先卸载旧版再安装（重新登录小米账号即可自动同步补齐数据）。*

<a id="ios"></a>

### iOS
- 👉 **[前往 App Store 下载](https://apps.apple.com/app/id6853649802)** *（推荐 — 支持自动更新）*
- 📦 **手动安装（IPA，如无法使用商店的中国大陆地区）：** [前往 GitHub Releases 下载最新未签名 iOS IPA](https://github.com/chiehmin/miband-pulse/releases/latest) *（可自行下载后使用 [Sideloadly](https://sideloadly.io/) 安装）*
- 支持 iOS 15.0+（iPhone），所有历史记录均保存在手机本地。

### 首次绑定小米账号
1. 打开底部 **「设置 → 小米运动健康账号」**，输入你的小米账号（邮箱／手机号／ID）与密码并登录。
2. 若小米触发 **两步验证（邮箱／短信 OTP）** 或 **图形验证码**，直接在表单内输入即可完成。
3. 系统会优先快速探测所属小米区域节点（如中国大陆为 `cn`，新加坡／台湾为 `sg`），几秒内拉出「今日」数据后，在后台自动补齐 **60 天历史基线**。

<details>
<summary><b>🧪 Nightly 测试版（抢先体验／发版前实测）</b> — Android APK、iOS IPA &amp; 网页 Nightly Demo</summary>

Nightly 预览版在通过 CI 与 Android 模拟器启动测试后自动发布，设置页会显示 `vX.Y.Z-nightly+<sha>`，完全不影响正式版更新：
- **网页版 Nightly Demo** *（实时预览 `main` 最新界面）*：https://cmwang.dev/miband-pulse/demo/nightly/?lang=zh-CN
- **Nightly Pre-release 页面：** https://github.com/chiehmin/miband-pulse/releases/tag/nightly
- **Android Nightly（APK）：** [`miband-pulse-nightly-android.apk`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-android.apk)
- **iOS Nightly（IPA）：** [`miband-pulse-nightly-ios-unsigned.ipa`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa) *（可自行下载后使用 Sideloadly 安装）*
- **Docker Nightly 镜像** *（支持 `linux/amd64` &amp; `linux/arm64`，同时保留 `:main` 别名）*：`ghcr.io/chiehmin/miband-pulse:nightly`

</details>

### 可选：自建 Web App（Docker / Node.js）

如果需要 24 小时后台同步、多人共用、浏览器 Web App（通过 Chrome / Safari 添加到主屏幕），或通过 iOS 快捷指令将夜间 HRV 写入 Apple Health，项目也提供 Docker / Node.js 自建方案（支持 `linux/amd64` & `linux/arm64`）。完整步骤请参阅 **[自建部署指南（Wiki）](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-CN)**，或展开下方快速配置：

<details>
<summary><b>快速 Docker Compose 示例</b></summary>

```yaml
services:
  miband-pulse:
    image: ghcr.io/chiehmin/miband-pulse:latest
    pull_policy: always
    restart: unless-stopped
    ports:
      - "127.0.0.1:3000:3000"
    environment:
      - TZ=Asia/Shanghai
      - API_AUTH_PASSWORD=
    volumes:
      - ./data:/app/data
```

执行 `docker compose up -d` 后在浏览器打开 `http://localhost:3000`。

</details>

---

## 隐私与安全设计

- **健康数据零中继服务器：** 你的小米凭证与所有健康／运动数据默认仅直接连接至小米官方服务器（`account.xiaomi.com`、`sts-hlth.io.mi.com`、`hlth.io.mi.com`、`*.hlth.io.mi.com`）。手机版 `MiHttpPlugin` 同样强制 HTTPS 与小米域名白名单，跨主机重定向会自动剥离认证请求头。
- **静态加密存储：** 小米登录后的 Session 凭证在手机端存放在 **Android Keystore（AES-256-GCM）／ iOS 仅限本地 Keychain**（排除云端备份），自建版则使用 **AES-256-GCM** 加密存入 SQLite；小米登录密码绝不写入硬盘。
- **私密饮食照片（可选）：** 仅在你主动拍摄或选取餐食照片时才会使用相机／相册（Android 采用系统相机与 Photo Picker，不请求完整相册权限）。照片会在端侧压缩并移除 EXIF 元数据（含 GPS 位置），仅存储在你的手机私有目录或自建服务器，绝不上传至小米或分析服务，且不会随清除健康缓存或切换小米账号而被删除。
- **可选 BYOK AI 助手与饮食照片估算（默认关闭）：** 未启用前界面零存在感（保持原有 4 个标签页），仅在 **设置 → AI 助手（可选）** 展开配置后启用。支持 `openai-chat`、`anthropic`、`gemini` 三种协议与多组配置（Gemini、DeepSeek、Claude、OpenAI、OpenRouter、Moonshot、Ollama、自定义端点）、单一模型可搜索列表（OpenRouter 支持热度排序）、可调 **思考程度**（`auto`/`none`/`low`/`medium`/`high`）、严格绑定来源（Origin）的 API 密钥存储（Server 采 AES-256-GCM、移动端采 Keychain／Keystore，绝不存于 `localStorage`）、每端点明确同意、SSRF 防护直连，以及可选的饮食照片热量／营养素估算（直接使用当前启用的模型）。对话采用支持下滑收起的弹窗，仅发送去标识化摘要（含近 30 天与预先汇总统计）。演示／示例预览模式完全禁用。详见 [docs/ai-health-analysis.md](docs/ai-health-analysis.md)。
- **可关闭的匿名使用统计：** 为了统计实际活跃的安装与升级数，App 会向 [Umami](https://umami.is/) 发送匿名心跳：首次安装发送一次 `install`、跨版本升级时发送一次 `app_updated`（含 `from_version` → `version`），待小米账号配置与同步完成后，每天最多一次 `daily_active`、每月最多一次 `monthly_active`，并附带**在本地随机生成的安装 ID**（自建服务器则由所有浏览器共用同一组随机 instance ID）。`daily_active` 内容包含平台、规范化版本号（如 `0.2.3` 或 `0.2.3-nightly`）、界面语言／主题、屏幕分辨率、小米区域、经白名单解析的手环市售型号名称（如 `Xiaomi Smart Band 11 NFC`，未收录时回退为公开型号代码 `miwear.watch.*`，绝不含序列号／MAC／自定义名称）、近 7 天运动次数、是否有夜间 HRV，以及安装天数区间；单次事件包含小米登录步骤结果（成功／验证／错误分类）、去重后的同步错误分类与手动切换区域。请求默认直连 Umami Cloud，仅在网络受阻时自动改经作者维护的 Cloudflare Workers 中继（`mp-edge.chiehmin18.workers.dev`）转发完全相同的匿名内容。不使用 Cookie，绝不含任何小米账号、邮箱、设备序列号或个人健康数值；App 也会自动检查 GitHub Releases 新版本。你可随时在 **「设置」** 中一键关闭匿名统计。

---

## 支持项目、致谢与许可证

- ☕ **[通过 PayPal 请我喝杯咖啡](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)** *（可选赞助 — MiBand Pulse 完全免费开源、无广告）*
- **致谢：** 小米 Passport 加密协议（`SkippedRC4`、`MiCloudSigner`、STS `clientSign` 与字段规范）参考自开源项目 [better-mi-fitness-sync](https://github.com/ilyasaftr/better-mi-fitness-sync)；可选自带 AI（BYOK）助手功能受社区提案 [#63](https://github.com/chiehmin/miband-pulse/pull/63)（[@1TRhez](https://github.com/1TRhez)）启发，并于 [#66](https://github.com/chiehmin/miband-pulse/issues/66) 跟踪实现。
- **开发与本地编译：** 可运行 `npm test`、`npm run typecheck`、`npm run build`、`npm run build:mobile` — 完整本地与移动端编译步骤请参阅 [Wiki](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting-zh-CN#本地开发与移动端编译指令)。
- **开源协议：** Copyright © 2026–2027 **Chieh-Min Wang (chiehmin)** — 采用 **[CC BY-NC-SA 4.0](LICENSE)**（署名－非商业性使用－相同方式共享 4.0 国际）协议授权。
