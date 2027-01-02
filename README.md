<div align="center">

<img src="packages/web/public/icon.svg" alt="MiBand Pulse Logo" width="88" height="88" />

# MiBand Pulse

**Unlock the full physiology potential of your Xiaomi Mi Band — a free, open-source Android & iOS mobile app powered by transparent sports science, optional Bring-Your-Own-AI insights, meal photo logging, and zero subscriptions.**

[English](README.md) · [繁體中文](README.zh-TW.md) · [简体中文](README.zh-CN.md)

**[Website](https://cmwang.dev/miband-pulse/)** · **[Live Demo](https://cmwang.dev/miband-pulse/demo/)** · **[Google Play](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)** · **[App Store](https://apps.apple.com/app/id6853649802)** · **[Metrics & Formulas Wiki](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms)**

[![Latest Release](https://img.shields.io/github/v/release/chiehmin/miband-pulse?style=flat&label=Release&color=10b981)](https://github.com/chiehmin/miband-pulse/releases/latest)
[![CI & Docker](https://img.shields.io/github/actions/workflow/status/chiehmin/miband-pulse/ci.yml?style=flat&label=CI%20%26%20Docker)](https://github.com/chiehmin/miband-pulse/actions)
[![Google Play](https://img.shields.io/badge/Google%20Play-Download-10b981?style=flat&logo=googleplay&logoColor=white)](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)
[![App Store](https://img.shields.io/badge/App%20Store-Download-10b981?style=flat&logo=apple&logoColor=white)](https://apps.apple.com/app/id6853649802)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-6b7280?style=flat)](LICENSE)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-PayPal-f59e0b?style=flat&logo=paypal&logoColor=white)](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)

</div>

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/readme-hero.png" alt="MiBand Pulse — Desktop &amp; Mobile Today Dashboard (Dark Theme)" width="100%" />
  <br />
  <sub><b>Today Dashboard (Dark)</b> · Recovery, Strain &amp; Sleep rings, Overnight HRV, Resting HR, SpO₂, Health Monitor Radar, Sleep Depth &amp; HR + Steps Curve</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-mobile.png" alt="MiBand Pulse — Mobile App 4-Tab Overview (Today, Trends, Activity &amp; Settings)" width="100%" />
  <br />
  <sub><b>Standalone Mobile App (4 Tabs · Android / iOS)</b> · Today (Dark), Trends &amp; 7D/30D Compare (Light), Activity &amp; VO₂ max (Dark), and Mi Cloud Settings (Dark)</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-ai.png" alt="MiBand Pulse — Optional Bring Your Own AI Assistant &amp; Model Settings (Dark Theme)" width="100%" />
  <br />
  <sub><b>Bring Your Own AI (Optional, Off by Default)</b> · Swipe-to-dismiss AI chat sheet with adjustable Thinking level, 30-day summary insights, searchable model picker &amp; multi-provider setup</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-trends.png" alt="MiBand Pulse — Desktop 30-Day Baseline Trends &amp; Comparison (Light Theme)" width="100%" />
  <br />
  <sub><b>Long-Term Trends (Light)</b> · Today vs. 7D vs. 30D Baseline Table, 30-Day Recovery vs. Strain, Overnight HRV, Resting HR &amp; Stress × HRV Correlation</sub>
</p>

---

## Why MiBand Pulse?

Modern Xiaomi wearables (like **Mi Band 11** / **Mi Band 10 Pro** and Xiaomi watches) already capture rich raw signals — continuous heart rate, resting HR, daytime stress, sleep stages, SpO₂, workouts, and overnight **HRV** — yet the default companion app leaves two gaps:

1. **Missing readiness, stress & training load insights:** Official Mi Fitness lacks baseline-driven HRV Recovery, Health Monitor anomaly alerts, Stress × HRV correlation, Banister TRIMP Strain, ACWR weekly load balance, Today vs. 7D/30D baseline tables, and elevation-aware VO₂ max / Fitness Age.
2. **Restricted Apple Health bridge on iOS:** Overnight HRV and complete readiness data are not exported to Apple Health, preventing iPhone users from feeding band metrics into third-party analytics apps.

### What MiBand Pulse Calculates

Every metric is implemented transparently in [`packages/core/src/analytics/`](packages/core/src/analytics) and organized across **4 clean tabs** (`Today`, `Trends`, `Activity`, `Settings`):

| Metric | What It Measures |
|---|---|
| **Recovery (`0–100%`) & 7-Day HRV Status** | Overnight `ln(HRV)` (45%), resting HR (30%), Sleep Score (25%) & low-SpO₂ penalty vs. your 60-day baseline, plus a 7-day HRV adaptation band |
| **Health Monitor (Body Anomaly Radar)** | Watches 4 overnight vitals (RHR, `ln(HRV)`, median SpO₂ ≥3 readings & breath rate) vs. your MAD-Winsorized 60-day baseline; escalates `Watch` / `Alert`, auto-caps target strain at `0–25%` on Alert, and shields marginal noise during jet lag |
| **Cardiovascular Strain (`0–100%` / `0–21`)** | Sex-specific Banister exponential TRIMP with quadratic light-movement ramp, 15-min off-wrist protection, 5 HR zones & ambient hourly steps overlay |
| **Sleep Score, Depth & Jet-Lag Guard** | Bedtime/wake-up times & daytime naps (35% sleep-debt credit), Borbély Process S dynamic need, Deep/REM/efficiency, latency, awakenings, regularity (social jetlag), breathing rate & jet-lag protection |
| **Autonomic Daytime Stress & HRV Link** | Proprietary Whoop-style non-exercise 15-min `p25` floor-HR model vs. 60-day RHR/HRR with hourly step compensation, cross-midnight 45m workout EPOC & unlogged-exercise filtering (switchable to Xiaomi native in Settings), plus Stress × Next-Day HRV correlation |
| **Today vs. 7D vs. 30D Comparison** | Leakage-free `[D-7..D-1]` & `[D-30..D-1]` comparison table across 9 recovery & activity metrics with polarity-aware deltas |
| **Elevation-Aware VO₂ max & Fitness Age** | Flat outdoor run (ACSM) & brisk walk (Rockport) calibration with automatic hill & forgotten-timer filtering, per-workout VO₂ max & FRIEND age norms |
| **Training Load (ACWR) & Workouts** | 7-day acute vs. 28-day chronic balance, weekly Z2+ cardio goal, sport-filterable workout logs with expandable HR zones/pace/elevation/SpO₂ & Flex-HR calorie burn |
| **Meal Photo Logging (Optional)** | Offline meal photo capture, history & storage management with automatic client-side EXIF/GPS stripping; stays privately on-device or on your self-hosted server |

### Spotlight: Bring Your Own AI (Optional)

Want conversational guidance over your own recovery, sleep, and training trends — or one-tap calorie estimates for meal photos — without paying a recurring AI subscription? Enable **Settings → AI Assistant (Optional)** to plug in your own provider key directly:

- **Off by Default, Zero Clutter:** Until configured, there are zero AI buttons, banners, or AI meal-estimate prompts anywhere in the app (the 4-tab layout stays unchanged).
- **8 Presets, 3 Wire Dialects, Single-Model Simplicity:** Works with **Google Gemini, Anthropic Claude, OpenAI, DeepSeek, OpenRouter, Moonshot, Ollama** *(no API key required; needs an HTTPS reverse proxy on mobile, or `ALLOW_AI_LOCAL_NETWORK=true` on self-hosted Server where `http://` is loopback-only)*, and custom compatible endpoints (`openai-chat`, `anthropic`, `gemini`). Pick **one model** per profile for both chat and optional meal photo estimation *(vision-capable model required for photos)*, with a searchable model picker (sorted by weekly popularity on OpenRouter).
- **Adjustable Thinking Level:** Switch anytime between `Auto`, `Off`, `Low`, `Medium`, and `High` — directly inside the swipe-to-dismiss bottom-sheet chat modal or in Settings — to balance reasoning depth, speed, and token usage.
- **Direct & Privacy-First:** API keys stay encrypted and strictly origin-bound (Android Keystore / iOS Keychain / Server AES-256-GCM; never in `localStorage`) with explicit per-origin consent. Chat sends only a de-identified health summary (plus up to 30 trailing days and pre-computed aggregates); meal photos are sent only when you tap **AI estimate**.
- 📖 **[AI Architecture, Security & Data-Sent Reference](docs/ai-health-analysis.md)**

### Spotlight: Health Monitor (Body Anomaly Radar)

Multi-vital autonomic shifts often appear **1–2 days before** you feel feverish or overtrained. Every morning, [`calculateHealthMonitor`](packages/core/src/analytics/healthMonitor.ts) screens four overnight signals against your personal 60-day MAD-Winsorized baseline (requiring `≥ 7` baseline days to avoid first-week false alarms):

- **4 Tracked Overnight Signals:** Resting HR (`z ≥ +1.5 / +2.0` & `+3 / +4 bpm`), overnight `ln(HRV)` (`z ≤ -1.0 / -1.5`), overnight median SpO₂ (`< 95% / < 94%` or `≥ 2.5%` personal drop), and respiratory rate (`≥ 20 / ≥ 21 br/min` or personal spike).
- **Tiered Alerts & Auto Strain Cap:** Escalates cleanly across `Normal` → `Watch Closely` → `Rest Advised` (`alert`). When `Rest Advised` triggers, today's **Target Strain automatically caps at `0–25%` (`0.0–5.3`)**.
- **Cross-Timezone Jet-Lag Protection:** During flights crossing `≥ 3 hours` of timezone offset, marginal RHR/HRV-only `Watch` alerts are suppressed while all `Alert`, SpO₂, and respiratory-rate alerts remain active.
- 👉 **[Preview an Alert Day in the Live Demo](https://cmwang.dev/miband-pulse/demo/nightly/?lang=en&preview=alert)** · 📖 **[Full Radar Thresholds & Rules (Wiki)](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms#8-health-monitor-body-anomaly-radar)**

> 📖 **Full Equations & Thresholds:** Read the **[GitHub Wiki — Metrics & Algorithms](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms)**.

> **Disclaimer:** MiBand Pulse is an open-source wellness and training analytics tool, **not a medical device**.

---

## Quick Start (Android & iOS App)

Install MiBand Pulse directly on your phone. Your 155-day HR/SpO₂/stress history and 1-year sleep/workout history stay locally on your device in SQLite, with Xiaomi credentials secured in **Android Keystore (AES-256-GCM) / iOS device-only Keychain**.

| Platform | Store Status | How to Get It |
| :--- | :--- | :--- |
| **Web Live Demo** | Instant preview (no install) | [Stable Demo](https://cmwang.dev/miband-pulse/demo/) · [Nightly Demo](https://cmwang.dev/miband-pulse/demo/nightly/) |
| **Android** | 🟢 **Available on Google Play** | [Google Play](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse) · [Download APK](#android) |
| **iOS** | 🟢 **Available on the App Store** | [App Store](https://apps.apple.com/app/id6853649802) · [Download IPA](#ios) |
| **Desktop / NAS** | Optional self-hosted Web App | [Self-Hosting Guide (Wiki)](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting) |

<a id="android"></a>

### Android
- 👉 **[Get it on Google Play](https://play.google.com/store/apps/details?id=dev.cmwang.mibandpulse)** *(recommended — automatic updates)*
- 📦 **Manual install (devices without Google Play):** [Download Latest Signed APK](https://github.com/chiehmin/miband-pulse/releases/latest) *(notifies in-app on new versions and upgrades in place over prior APK builds)*
- Requires Android 7.0+. All health history stays locally on your phone.
- *Note: Google Play and GitHub APK builds use different signing keys — uninstall before switching between them (your data syncs back automatically after signing in).*

<a id="ios"></a>

### iOS
- 👉 **[Download on the App Store](https://apps.apple.com/app/id6853649802)** *(recommended — automatic updates)*
- 📦 **Manual install (IPA):** [Download Latest Unsigned iOS IPA](https://github.com/chiehmin/miband-pulse/releases/latest) *(download it yourself and install via [Sideloadly](https://sideloadly.io/))*
- Requires iOS 15.0+ (iPhone). All health history stays locally on your phone.

### First-Time Mi Account Setup
1. Open **Settings → Mi Fitness Account**, enter your Xiaomi Email/Phone/ID and Password, and tap **Sign In to Mi Account**.
2. Complete **Email or SMS OTP (2FA)** or **Captcha** inline if Xiaomi prompts for verification.
3. MiBand Pulse auto-detects your regional Mi Health shard (e.g. `sg`, `cn`, `us`, `de`, `ru`, `i2`), pulls today's metrics in seconds, and finishes a **60-day background backfill** for your personal baselines.

<details>
<summary><b>🧪 Nightly Builds (Pre-release Testing)</b> — Android APK, iOS IPA &amp; Web Demo Nightly</summary>

Nightly builds are published automatically after passing CI + Android Emulator smoke tests, display `vX.Y.Z-nightly+<sha>` in Settings, and never affect stable updates:
- **Web Demo Nightly** *(live preview of `main`)*: https://cmwang.dev/miband-pulse/demo/nightly/
- **Nightly Pre-release:** https://github.com/chiehmin/miband-pulse/releases/tag/nightly
- **Android Nightly (APK):** [`miband-pulse-nightly-android.apk`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-android.apk)
- **iOS Nightly (IPA):** [`miband-pulse-nightly-ios-unsigned.ipa`](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa) *(download and install yourself via Sideloadly)*
- **Docker Nightly** *(`linux/amd64` &amp; `linux/arm64`, also aliased as `:main`)*: `ghcr.io/chiehmin/miband-pulse:nightly`

</details>

### Optional: Self-Hosted Web App (Docker / Node.js)

Need 24/7 background sync, multi-user accounts, a browser Web App (add to home screen in Chrome or Safari), or Apple Health HRV export via iOS Shortcuts? You can optionally self-host via Docker or Node.js (`linux/amd64` & `linux/arm64`) — see the **[Self-Hosting Guide (Wiki)](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting)** or expand the quick snippet below:

<details>
<summary><b>Quick Docker Compose snippet</b></summary>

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

Start with `docker compose up -d` and open `http://localhost:3000`.

</details>

---

## Privacy & Security

- **Zero developer relay servers:** Your Mi credentials and synced health data connect **only** to official Xiaomi endpoints (`account.xiaomi.com`, `sts-hlth.io.mi.com`, `hlth.io.mi.com`, `*.hlth.io.mi.com`) by default. Mobile `MiHttpPlugin` enforces HTTPS + domain allowlisting and strips auth headers across redirects.
- **Encrypted credentials at rest:** Xiaomi session tokens are encrypted using **Android Keystore (AES-256-GCM) / iOS device-only Keychain** (excluded from backups) on mobile, or **AES-256-GCM** encrypted credential storage inside SQLite on self-hosted servers (using a local `0600` secret key). Your Xiaomi password is never saved to disk.
- **Private meal photos (optional):** Camera and photo-library access are only requested when you choose to log a meal photo (Android uses the system camera intent and Photo Picker with no broad media permission). Photos are compressed client-side with EXIF metadata (including GPS) stripped, stored privately on your device or self-hosted server, never uploaded to Xiaomi or analytics, and preserved when clearing cached health data.
- **Optional BYOK AI assistant & meal photo estimation (off by default):** Disabled with zero UI footprint until configured under **Settings → AI Assistant (Optional)** (the 4-tab layout stays unchanged). Supports `openai-chat`, `anthropic`, and `gemini` wire dialects across multiple provider profiles (Gemini, DeepSeek, Claude, OpenAI, OpenRouter, Moonshot, Ollama, Custom), a single-model searchable picker (popularity-sorted on OpenRouter), adjustable **Thinking level** (`auto`/`none`/`low`/`medium`/`high`), strict origin-bound API keys (AES-256-GCM on Server, Keychain/Keystore on Mobile, never in `localStorage`), explicit per-origin consent, SSRF-hardened direct connections, and optional meal calorie/macro estimation using the active model. Chat runs inside a swipe-to-dismiss modal and sends only de-identified summaries (including up to 30 trailing days and pre-computed aggregates). Disabled in Demo / Sample Preview. See [docs/ai-health-analysis.md](docs/ai-health-analysis.md).
- **Optional cookieless usage stats:** To count active installs and upgrades, the app sends anonymous heartbeats to [Umami](https://umami.is/) — `install` once on first open, `app_updated` once per version upgrade (`from_version` → `version`), and (once Xiaomi setup & sync finish) at most one `daily_active` per day and one `monthly_active` per month — tagged with a **random install ID** generated locally (self-hosted servers use one random instance ID). `daily_active` includes platform, normalized app version (e.g. `0.2.3` or `0.2.3-nightly`), UI language/theme, screen resolution, Mi cloud region, resolved public wearable model name (e.g. `Xiaomi Smart Band 11 NFC`, or whitelisted `miwear.watch.*` slug fallback — never serial/MAC/nickname), 7-day workout count, whether overnight HRV is available, and a coarse install-age bucket. Ad-hoc events report Mi login step outcomes (`success` / `challenge` / coarse error category), deduplicated sync error categories, and manual region switches. Requests go directly to Umami Cloud first and only fall back to an author-hosted Cloudflare Workers relay (`mp-edge.chiehmin18.workers.dev`) forwarding the identical anonymous payload when Umami Cloud is unreachable. No cookies, and never any Xiaomi ID, email, device serial/MAC, or raw health data. The app also checks GitHub Releases for updates. You can toggle off anonymous analytics anytime in **Settings**.

---

## Support, Acknowledgments & License

- ☕ **[Buy Me a Coffee via PayPal](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)** *(optional — MiBand Pulse is 100% free, open-source, and ad-free)*
- **Acknowledgments:** Xiaomi Passport crypto (`SkippedRC4`, `MiCloudSigner`, STS `clientSign`) and payload keys were inspired by [better-mi-fitness-sync](https://github.com/ilyasaftr/better-mi-fitness-sync). The optional Bring-Your-Own-AI assistant was inspired by community proposal [#63](https://github.com/chiehmin/miband-pulse/pull/63) by [@1TRhez](https://github.com/1TRhez) (tracked in [#66](https://github.com/chiehmin/miband-pulse/issues/66)).
- **Development:** Run `npm test`, `npm run typecheck`, `npm run build`, and `npm run build:mobile` — full build & mobile dev commands are documented on the [Wiki](https://github.com/chiehmin/miband-pulse/wiki/Architecture-and-Self-Hosting#local-development--mobile-builds).
- **License:** Copyright © 2026–2027 **Chieh-Min Wang (chiehmin)** — licensed under **[CC BY-NC-SA 4.0](LICENSE)** (Attribution-NonCommercial-ShareAlike 4.0 International).
