<div align="center">

<img src="packages/web/public/icon.svg" alt="MiBand Pulse Logo" width="88" height="88" />

# MiBand Pulse

**Unlock the full physiology potential of your Xiaomi Mi Band — available as a zero-server Standalone Mobile App (Android APK / iOS IPA) or a Self-Hosted Server (Docker / Node.js + PWA), with transparent sports science and zero subscriptions.**

[English](README.md) · [繁體中文](README.zh-TW.md)

**[Website](https://cmwang.dev/miband-pulse/)** · **[Live Demo](https://cmwang.dev/miband-pulse/demo/)** · **[Download APK / IPA](https://github.com/chiehmin/miband-pulse/releases/latest)** · **[iOS Sideload Guide](docs/ios-sideload.md#english-guide)**

[![Latest Release](https://img.shields.io/github/v/release/chiehmin/miband-pulse?style=flat&label=Release&color=10b981)](https://github.com/chiehmin/miband-pulse/releases/latest)
[![CI & Docker](https://img.shields.io/github/actions/workflow/status/chiehmin/miband-pulse/ci.yml?style=flat&label=CI%20%26%20Docker)](https://github.com/chiehmin/miband-pulse/actions)
[![License: CC BY-NC-SA 4.0](https://img.shields.io/badge/License-CC%20BY--NC--SA%204.0-6b7280?style=flat)](LICENSE)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-PayPal-f59e0b?style=flat&logo=paypal&logoColor=white)](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)

</div>

---

## Screenshots

<p align="center">
  <img src="docs/screenshots/readme-hero.png" alt="MiBand Pulse — Desktop &amp; Mobile Today Dashboard (Dark Theme)" width="100%" />
  <br />
  <sub><b>Today Dashboard (Dark)</b> · Recovery, Strain &amp; Sleep rings, Overnight HRV, Resting HR, SpO₂, Daily Movement Goal &amp; Sleep Stages — across desktop &amp; mobile</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-mobile.png" alt="MiBand Pulse — Mobile App &amp; PWA (Today, Trends &amp; Settings)" width="100%" />
  <br />
  <sub><b>Standalone Mobile App &amp; PWA (Android / iOS)</b> · Today (Dark), 30-Day Trends &amp; VO₂ max (Light), and Mi Cloud Sync &amp; Settings (Dark)</sub>
</p>

<p align="center">
  <img src="docs/screenshots/readme-trends.png" alt="MiBand Pulse — Desktop 30-Day Baseline Trends (Light Theme)" width="100%" />
  <br />
  <sub><b>Long-Term Trends (Light)</b> · Weekly Activity Balance (ACWR), Cardio Fitness &amp; Fitness Age, and 30-Day Recovery vs. Strain</sub>
</p>

---

## Why MiBand Pulse?

Modern Xiaomi wearables (like **Mi Band 11** / **Mi Band 10 Pro** and Xiaomi watches) already capture rich raw signals — continuous heart rate, resting heart rate, sleep stages, SpO₂, workout records, and overnight **HRV** — yet the default companion experience leaves major gaps:

1. **Missing Recovery & Training Load insights:** Official Mi Fitness focuses on basic daily step/sleep summaries and lacks baseline-driven HRV readiness, Banister TRIMP strain, ACWR weekly load balance, and estimated VO₂ max / Fitness Age.
2. **Restricted Apple Health bridge on iOS:** Official Mi Fitness does not export overnight HRV and complete readiness metrics to Apple Health, preventing iPhone users from feeding their band's data directly into third-party analytics apps.

**MiBand Pulse** bridges these gaps with **two flexible deployment modes** sharing the exact same open-source physiology engine (`@miband-pulse/core`) and UI:

| Mode | Best For | Where Data Lives | Highlights |
|---|---|---|---|
| 📱 **[Standalone Mobile App](#option-1-standalone-mobile-app-android--ios--zero-server)** | Individual Android / iOS users with **no server or NAS** | On-device **SQLite** + **Android Keystore / iOS Keychain** | [Signed Android APK & unsigned iOS IPA](https://github.com/chiehmin/miband-pulse/releases/latest) ([iOS sideload guide](docs/ios-sideload.md#english-guide)), pull-to-refresh, swipe-to-change-day, built-in auto-update alerts |
| 🐳 **[Self-Hosted Server](#option-2-self-hosted-with-docker--docker-compose)** | NAS / Raspberry Pi / Home Lab, **iPhone PWA** & **Family multi-user** | Self-hosted **SQLite** (`AES-256-GCM` credentials) | 24/7 background sync scheduler, multi-user family isolation, optional password lock, iOS Shortcuts → Apple Health HRV export |

---

## How the Metrics Are Calculated

Unlike closed-source wellness apps, every single number in MiBand Pulse is computed by pure, unit-tested TypeScript functions in [`packages/core/src/analytics/`](packages/core/src/analytics).

### 1. Recovery Score (`0–100%`)

Built on **HRV-guided training** research (*Plews, Laursen, Buchheit et al.*) which shows that **day-to-day deviations of $`\ln(\text{RMSSD})`$ and Resting Heart Rate from a 30–60 day rolling personal baseline** reflect autonomic nervous system readiness far better than raw population averages.

For each day, MiBand Pulse builds a rolling baseline from up to **60 prior days** (minimum 7 days before exiting `Calibrating` mode):

**1. Overnight HRV (`45%` weight)** — Computed in log-space ($`\ln\text{HRV}`$) to normalize right-skewed parasympathetic variation:

```math
z_{\text{HRV}} = \frac{\ln(\text{HRV}_{\text{today}}) - \mu_{\ln(\text{HRV})}}{\max(\sigma_{\ln(\text{HRV})},\ 0.12)}
```

**2. Resting Heart Rate (`30%` weight, inverted)** — Lower resting heart rate than your personal baseline indicates better cardiovascular recovery:

```math
z_{\text{RHR}} = \frac{\mu_{\text{RHR}} - \text{RHR}_{\text{today}}}{\max(\sigma_{\text{RHR}},\ 2.5)}
```

**3. Sleep Performance (`25%` weight)** — Directly incorporates your overnight Sleep Score (see below).

**4. Z-Score Mapping & Graceful Fallbacks**
- Each Z-score uses an asymmetric curve centered at **`70` on your personal baseline** ($`z = 0 \rightarrow 70`$; positive deviations rise at `+15/σ` while negative deviations drop steeper at `−26/σ`, e.g. $`z = +1.5 \rightarrow 93`$, $`z = -1.5 \rightarrow 31`$) so suppressed recovery reliably surfaces in yellow/red zones.
- If overnight sleeping SpO₂ drops below `94%`, a small physiological stress penalty (up to `-15`) is applied.
- If a night has no HRV sample (e.g., older bands or loose wrist fit), weights automatically renormalize across RHR and Sleep and the UI flags it clearly.

| Zone | Score | Training Guidance |
|---|---|---|
| 🟢 **Green** | `67–100%` | **Primed** · Autonomic recovery is above or near baseline — ideal for high-intensity intervals or PR attempts. |
| 🟡 **Yellow** | `34–66%` | **Steady** · Normal maintenance state — stick to planned aerobic volume or moderate effort. |
| 🔴 **Red** | `1–33%` | **Recover** · Significant suppression vs. baseline — prioritize sleep, hydration, and active rest. |

---

### 2. Cardiovascular Strain (`0–100%` & `0–21` Index)

Powered by **Banister's exponential Training Impulse (TRIMP)** model (*Banister, 1991*), because blood lactate and cardiovascular stress rise **exponentially** — not linearly — as heart rate climbs.

**1. Heart Rate Reserve ($`\%\text{HRR}`$)** — Max HR defaults to the **Tanaka equation** (*Tanaka et al., 2001*): $`\text{HR}_{\max} = 208 - 0.7 \times \text{age}`$ (or your custom $`\text{HR}_{\max}`$ in Settings):

```math
\%\text{HRR} = \text{clamp}\left(\frac{\text{HR} - \text{RHR}}{\text{HR}_{\max} - \text{RHR}},\ 0,\ 1.05\right)
```

**2. Smooth Quadratic Ramp Above Resting Threshold** — Full exponential weight (`1.0×`) applies once $`\%\text{HRR} \ge 0.50`$ (structured brisk walk / run / training), ramping smoothly along a quadratic curve $`w(\%\text{HRR}) = 0.12 + 0.88 \cdot \left(\frac{\%\text{HRR} - 0.25}{0.25}\right)^2`$ across $`0.25 < \%\text{HRR} < 0.50`$ so sedentary desk heart-rate fluctuations don't inflate workout Strain without abrupt cliffs. Uses Banister's sex-specific constants: male $`a = 0.64, k = 1.92`$, female $`a = 0.86, k = 1.67`$, neutral $`a = 0.75, k = 1.80`$:

```math
\Delta \text{TRIMP} = w(\%\text{HRR}) \cdot \Delta t_{\min} \cdot \%\text{HRR} \cdot a \cdot e^{k \cdot \%\text{HRR}}
```

- **Off-wrist protection:** Sensor gaps longer than `15 minutes` are never interpolated (capped to a 1-minute slice), and periodic gaps up to `15 minutes` use midpoint HR capped at `10 minutes` so taking your band off never inflates Strain.

**3. Logarithmic Strain Scaling** — Marginal returns compress smoothly as cumulative fatigue builds, matching real cardiovascular exhaustion curves:

```math
\text{Strain}_{\%} = \min\left(100,\ \text{round}\left(\frac{\ln(1 + \text{TRIMP}/14)}{\ln(1 + 240/14)} \times 100\right)\right), \qquad \text{Strain}_{21} = \frac{\text{Strain}_{\%}}{100} \times 21
```

| Daily TRIMP | Strain (`0–100%`) | Index (`0–21`) | Typical Day |
|---:|---:|---:|---|
| `5–10` | `10–19%` | `2.1–4.0` | Rest / office day |
| `35` | `~43%` | `~9.0` | Brisk walk or light 30 min cardio |
| `60–100` | `58–73%` | `12.2–15.3` | 35–60 min run or structured workout |
| `160+` | `~87%+` | `~18.3+` | Long endurance ride or race effort |

Heart rate samples are also grouped into **5 training zones** (`Z1: 50–60%`, `Z2: 60–70%`, `Z3: 70–80%`, `Z4: 80–90%`, `Z5: 90%+` of $`\text{HR}_{\max}`$).

---

### 3. Sleep Score & Dynamic Sleep Need

Inspired by **Borbély's Two-Process Model** (*Process S homeostatic sleep pressure*):

**Dynamic Sleep Need** *(Strain Bonus kicks in smoothly once yesterday's Strain exceeds `40%`, adding up to 45 extra recovery minutes)*:

```math
\text{Sleep Need} = \text{Base Target} + \min(90\text{m},\ 0.4 \times \text{Prior Sleep Debt}) + \text{Strain Bonus}_{\le 45\text{m}}
```

**Sleep Score (`0–100%`):**
- `70%` **Duration vs. Sleep Need** — steep concave curve $`(\text{effective duration}/\text{need})^{1.85}`$ (crediting `35%` of daytime naps toward sleep debt) plus a duration ceiling on short nights so stage ratios can't mask severe sleep deprivation
- `22%` **Restorative Sleep Minutes** — actual Deep (~20% of need) and REM (~23% of need) duration vs. personal target
- `8%` **Sleep Efficiency** — scaled tightly across `85%–100%` with an awake-interruption penalty

---

### 4. Cardio Fitness (`Est. VO₂ max` & `Fitness Age`) & Workout Logs

- **Workout Sync & Insights:** Pulls structured sport sessions (`/app/v1/data/get_sport_records_by_time`) with duration, distance, pace/avg speed, calories, Avg/Max HR, 5-zone HR distribution, and overlapping SpO₂ readings.
- **Daily Calorie Burn:** Active burn is estimated from all-day heart rate using the Flex-HR method (Spurr 1988) with the Keytel 2005 HR energy equation (weight, age, sex) — every minute above resting HR + 25% HR reserve counts (excluding sleep windows and capping sensor gaps), so rest days still reflect everyday movement. BMR comes from Mifflin–St Jeor (height & weight); together they give estimated total daily burn.
- **Estimated $\text{VO}_2\max$ (`mL/kg/min`):** Calibrated strictly from real outdoor aerobic workouts over the past 60 days (no resting-HR-only guessing). Qualifying flat outdoor runs ($\ge 15\text{ min}$, $\ge 1.5\text{ km}$, `5.4–21 km/h`, `55–98% HRR`, cadence $\ge 115\text{ spm}$ when reported) take priority using the median **ACSM running equation** ($`3.5 + (0.2 \times v_{\text{m/min}}) / \%\text{HRR}`$ across up to the latest 5 runs); when no qualifying runs exist, brisk flat outdoor walks ($\ge 15\text{ min}$, $\ge 1.6\text{ km}$, `5.0–7.5 km/h`, `30–85% HRR`) fall back to the **Kline (1987) Rockport 1-Mile Walk** equation. Both modes enforce an active HR-zone coverage check ($\ge 65\%$ of duration inside HR zones when reported) to filter out forgotten timers, display per-workout $\text{VO}_2\max$ directly on qualifying rows in the Workout Log, and prompt you to record outdoor cardio when uncalibrated.
- **Fitness Age:** Maps your estimated $\text{VO}_2\max$ against **FRIEND Registry** sex-specific age norms to estimate your biological cardiorespiratory age.
- **Full Metric & Algorithm Reference:** See the [GitHub Wiki — Metrics & Algorithms](https://github.com/chiehmin/miband-pulse/wiki/Metrics-and-Algorithms) for complete equations, thresholds, baseline windows, and edge-case rules.

> **Disclaimer:** MiBand Pulse is an open-source wellness and training insight tool, **not a medical device**. Wrist-based optical PPG sensors are reliable during overnight rest and steady aerobic exercise, while high-motion intervals and wrist-inferred sleep stages have inherent wearable tolerances.

---

## Architecture

```mermaid
flowchart LR
    Band["Xiaomi Mi Band\n(e.g. Mi Band 11)"] -->|Bluetooth| MiApp["Mi Fitness App"]
    MiApp -->|Sync| MiCloud["Mi Health Cloud\n(*.hlth.io.mi.com)"]

    subgraph Mobile["Mode 1: Standalone Mobile App (Zero Server)"]
        CapApp["Android APK / iOS IPA\n@miband-pulse/core + On-Device SQLite\nKeystore / Keychain"]
    end

    subgraph Server["Mode 2: Self-Hosted Server (Docker / Node.js)"]
        Backend["Hono API + Auto-Sync Scheduler\n@miband-pulse/core + SQLite (AES-256-GCM)\nBuilt-in Static PWA (:3000)"]
    end

    CapApp <-->|"Direct Native HTTPS"| MiCloud
    Backend <-->|"HTTPS"| MiCloud
    PWA["Browser / iPhone PWA\n+ Family Multi-User"] <-->|"HTTP / HTTPS"| Backend
    Shortcuts["Optional: iOS Shortcuts\nApple Health HRV"] -.->|"GET /api/export/hrv"| Backend
```

---

## Quick Start

Choose **Standalone Mobile App** if you want zero setup on Android/iOS, or **Self-Hosted Server** if you want a 24/7 Docker/Node backend with family multi-user accounts, iPhone Safari PWA, and Apple Health Shortcuts export.

### Option 1: Standalone Mobile App (Android / iOS — Zero Server)

Run MiBand Pulse directly on your phone with **no home server, NAS, or Docker**. `packages/mobile` bundles the shared UI and `@miband-pulse/core` engine with **Capacitor 8**, keeping 120 days of high-frequency HR/SpO₂ and 1 year of sleep/workout history in on-device SQLite and Xiaomi tokens encrypted in **Android Keystore (AES-256-GCM) / iOS Keychain (device-only, excluded from cloud backups)**.

- **Android (`.apk`) — Direct Download:**
  - 👉 **[Download Latest Signed Android APK (GitHub Releases)](https://github.com/chiehmin/miband-pulse/releases/latest)**
  - Signed with a persistent release key so future versions upgrade cleanly in place without losing local history or your Xiaomi login — and the app automatically notifies you when a new version is released.
  - Or build locally:
    ```bash
    npm install
    npm run build:mobile
    npm run cap:sync:android -w @miband-pulse/mobile
    cd packages/mobile/android && ./gradlew assembleRelease
    ```
- **iOS (`.ipa`) — Pre-built Unsigned IPA + Official AltStore Source:**
  - ✨ **[One-Tap Add to AltStore](https://cmwang.dev/miband-pulse/#altstore-source)** (auto-updates via `https://cmwang.dev/miband-pulse/altstore-source.json`)
  - 👉 **[Download Latest Unsigned iOS IPA (GitHub Releases)](https://github.com/chiehmin/miband-pulse/releases/latest)** (`miband-pulse-x.y.z-ios-unsigned.ipa`)
  - 📖 **[Full iOS Sideloading Guide (AltStore / Sideloadly / LiveContainer / TrollStore)](docs/ios-sideload.md#english-guide)**
  - Requires **no paid Apple Developer account or special entitlements** — install with a free Apple ID via **[AltStore](https://altstore.io/)** (recommended, supports automatic Wi-Fi refreshes via AltServer + one-tap source updates) or **Sideloadly**. Re-signing future `.ipa` updates with the same tool and Apple ID keeps your local SQLite history and Keychain login intact.
  - Or compile from source on macOS (Xcode + CocoaPods) for direct device install / TestFlight:
    ```bash
    npm install
    npm run build:mobile
    npm run cap:sync:ios -w @miband-pulse/mobile
    open packages/mobile/ios/App/App.xcworkspace
    ```
  > **iOS note:** Free Apple ID sideloads require a 7-day refresh (automatically refreshed over Wi-Fi with AltStore + AltServer). If you prefer zero-maintenance iPhone access without sideloading, Option 2 (Docker/Node self-hosting + Safari PWA) never expires.
- **Native mobile touches:** Pull-to-refresh sync, horizontal swipe between days on Today, pinned App Bar, foreground/background auto-sync, and automatic GitHub Releases update alerts (direct APK download on Android, direct IPA download on iOS).
- **Nightly Builds (Pre-release Testing):** Want to try upcoming fixes before the next stable release? Rolling Nightly artifacts are published automatically after passing the Android Emulator smoke test (they never affect stable release updates or the main AltStore feed, and share the same package/Bundle ID so upgrades keep your local SQLite data and Xiaomi login):
  - 🧪 **[Nightly Pre-release Page](https://github.com/chiehmin/miband-pulse/releases/tag/nightly)**
  - 🤖 **[Download Nightly Android APK](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-android.apk)** *(signed with the release keystore — installs directly over stable)*
  - 🍎 **[Download Nightly iOS IPA](https://github.com/chiehmin/miband-pulse/releases/download/nightly/miband-pulse-nightly-ios-unsigned.ipa)** · **iOS Nightly AltStore Source URL** *(paste into AltStore → Sources → `+` for one-tap Nightly updates)*:
    ```text
    https://github.com/chiehmin/miband-pulse/releases/download/nightly/altstore-nightly-source.json
    ```

---

### Option 2: Self-Hosted with Docker / Docker Compose

Best for **24/7 scheduled sync**, **Family Multi-User accounts**, **iPhone Safari PWA**, and **iOS Shortcuts → Apple Health**. Works out of the box on Linux, macOS, Synology NAS, QNAP, and Raspberry Pi (`linux/amd64` & `linux/arm64` image on GHCR):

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
      # Optional: set a strong password if exposing outside your LAN
      - API_AUTH_PASSWORD=
      - SYNC_INTERVAL_MINUTES=60
    volumes:
      - ./data:/app/data
```

Start everything with one command:

```bash
docker compose up -d
```

Open **`http://localhost:3000`** (or `http://<your-server-ip>:3000`) and jump to [First-Time Mi Account Setup](#first-time-mi-account-setup).

> **Synology Container Manager users:** Create a `docker/miband-pulse/data` folder, create a **Project** with the Compose file above, and access privately via **Tailscale** or expose HTTPS through **Control Panel → Login Portal → Reverse Proxy**.

---

### Option 3: Run Directly with Node.js (No Docker)

Requires **Node.js `22.13+` or `24 LTS`** on macOS, Linux, or Windows:

```bash
git clone https://github.com/chiehmin/miband-pulse.git
cd miband-pulse
cp .env.example .env
npm install
npm run build
npm start
```

Open **`http://localhost:3000`** in your browser.

---

### Install Self-Hosted Mode on iPhone as a PWA

1. If accessing from outside your home network, put port `3000` behind **HTTPS** (Tailscale Serve, Cloudflare Tunnel, Caddy, Nginx, or Synology Reverse Proxy) and set `API_AUTH_PASSWORD` in `.env` / Compose.
2. Open your own server URL in **iPhone Safari**.
3. Tap **Share → Add to Home Screen** (`MiBand Pulse`).
4. If `API_AUTH_PASSWORD` is set, unlock once with your password (passwordless LAN/Tailscale setups open straight into the dashboard).

---

## First-Time Mi Account Setup

1. Go to the **Settings** tab inside MiBand Pulse.
2. Under **Mi Fitness Account**, enter your **Xiaomi Account (Email / Phone / ID)** and **Password**, then click **Sign In to Mi Account**.
   - If Xiaomi triggers **2FA**, MiBand Pulse automatically requests the **6-digit Email OTP** — check your inbox, enter the code, and click **Verify OTP & Sign In**.
   - If Xiaomi requests a **Captcha**, solve the displayed image right inside the form.
3. MiBand Pulse **fast-probes your Xiaomi login region first** (e.g. `sg`, `cn`, `us`, `de`, `ru`, `i2`) and probes remaining shards in parallel only if needed (you can also override the region anytime in Settings).
4. Once connected, MiBand Pulse immediately fetches recent days so **Today** appears in seconds, then quietly completes a **60-day background backfill** to establish your personal HRV & RHR baselines. Afterwards, auto-sync keeps your metrics fresh and rotates `passToken` sessions automatically.

### Optional: Sync HRV to Apple Health via iOS Shortcuts

If you run Self-Hosted Mode and also want Mi Band overnight HRV inside Apple Health on iOS:
1. Open **Settings → iOS Shortcuts → Apple Health** to copy your **Personal Shortcuts Bearer Token** (or set `API_ACCESS_TOKEN` in `.env` for the default admin).
2. In Apple's built-in **Shortcuts** app, create an automation that calls `GET https://your-server/api/export/hrv?days=3` with header `Authorization: Bearer <YOUR_TOKEN>`.
3. Loop over `samples` and pass each `hrvMs` (`ms`) + `isoTime` into Apple's native **Log Health Sample → Heart Rate Variability** action.

---

## Multi-User / Family Support

Share a single container with family members — everyone keeps completely isolated Mi Fitness credentials, physiology baselines, sync schedules, and Shortcuts export tokens:

1. Open **Settings → Family Members** (visible to admin accounts) and click **Add Member** (`Display Name`, `Username`, `Password`, `Role`).
2. Family members open the same server URL on their phone, enter their `username` and `password` (leaving username blank defaults to `admin`), and link their own Xiaomi account & Mi Band.
3. On passwordless local/Tailscale setups, an active-member dropdown appears right in the header so household members can switch profiles directly.
4. Existing single-user SQLite databases are **migrated automatically** on startup into the default `admin` account with zero data loss.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `HOST` | `0.0.0.0` | Bind address |
| `DATA_DIR` | `./data` | Directory for `miband-pulse.db` and `.secret` |
| `TZ` | `Asia/Taipei` | IANA timezone used to bucket daily sleep, RHR, and steps |
| `API_AUTH_PASSWORD` | *(empty)* | Optional password to lock the web UI & mint 30-day Bearer session tokens |
| `API_ACCESS_TOKEN` | *(empty)* | Optional static Bearer token (for iOS Shortcuts or direct token unlock) |
| `APP_SECRET` | *(auto)* | 32-byte secret for AES-256-GCM + HMAC signing (auto-generated in `${DATA_DIR}/.secret` if omitted) |
| `SYNC_INTERVAL_MINUTES` | `60` | Background sync interval (`0` disables auto-sync) |
| `CORS_ORIGIN` | *(empty)* | Cross-origin allowlist (empty = same-origin only; comma-separated origins if exposing API cross-origin) |
| `TRUST_PROXY` | `0` | Set to `1` only behind a trusted reverse proxy so rate-limiting uses `X-Forwarded-For` safely |

---

## Privacy & Security

- **Zero third-party health servers:** Your Mi credentials and health telemetry connect **only** to official Xiaomi endpoints (`account.xiaomi.com`, `sts-hlth.io.mi.com`, `*.hlth.io.mi.com`) and are never sent to any developer backend. On mobile, `MiHttpPlugin` enforces an HTTPS + Xiaomi/Mi domain allowlist and strips `Cookie`/`Authorization` across host redirects.
- **Encrypted at rest:** Xiaomi session tokens (`serviceToken`, `ssecurity`, `passToken`) are encrypted in SQLite using **AES-256-GCM** (or hardware-backed **Android Keystore AES-256-GCM / iOS device-only Keychain**, excluded from cloud & device-to-device backups in the standalone mobile app). Your Mi password is never persisted to disk. Personal Shortcuts tokens (`mpk_*`) are strictly scoped to read-only `GET /api/export/*`.
- **Optional cookieless usage stats:** To count real active installs, the app sends anonymous heartbeats to [Umami](https://umami.is/) — `install` once on first open, then (once Xiaomi setup & sync finish) at most one `daily_active` per day and one `monthly_active` per month — tagged with a **random install ID** generated locally (self-hosted servers use one random instance ID shared by all browsers). `daily_active` includes platform, app version, UI language/theme, Mi cloud region, resolved public wearable model name (e.g. `Xiaomi Smart Band 11 NFC`, or whitelisted `miwear.watch.*` slug fallback — never serial/MAC/nickname), 7-day workout count, whether overnight HRV is available, and a coarse install-age bucket. Ad-hoc events report Mi login step outcomes (`success` / `challenge` / coarse error category), deduplicated sync error categories, and manual region switches. No cookies, and never any Xiaomi ID, email, device serial/MAC, or raw health data. The app also checks GitHub Releases for updates. You can toggle off anonymous analytics anytime in **Settings**.
- **Brute-force & timing protection:** `/api/auth/login` uses `crypto.timingSafeEqual` and per-IP rate limiting (10 attempts / 15 min).

---

## Development

```bash
npm run dev          # Run Hono API (:3000) + Vite React PWA (:5173) concurrently
npm run dev:mobile   # Preview standalone mobile wrapper in browser (:5174)
npm test             # Run Vitest unit & integration suites (core, server, web, mobile, scripts)
npm run typecheck    # TypeScript check across core, server, web & mobile
npm run build        # Production build for core, web PWA & Node.js server
npm run build:mobile # Production build for core + Capacitor mobile web bundle
npm run cap:sync     # Build mobile bundle and sync Android & iOS native projects
```

## Support

MiBand Pulse is 100% free, open-source, and ad-free. If it helps your training, recovery, or sleep tracking, feel free to support ongoing development:

- ☕ **[Buy Me a Coffee via PayPal](https://www.paypal.com/ncp/payment/9DTDTDPS7HE38)** *(suggested: S \$3 · M \$5 · L \$10 · XL \$20 USD — or any amount you like)*

## Acknowledgments

Protocol details for Xiaomi Passport (`SkippedRC4`, `MiCloudSigner`, STS `clientSign`, and Mi Fitness payload keys) were inspired by the open-source [better-mi-fitness-sync](https://github.com/ilyasaftr/better-mi-fitness-sync) project.

## License

Copyright © 2026 **Chieh-Min Wang (chiehmin)**.

Licensed under **[CC BY-NC-SA 4.0](LICENSE)** (Attribution-NonCommercial-ShareAlike 4.0 International):
- **Attribution (BY):** You must give appropriate credit to Chieh-Min Wang (`chiehmin`), provide a link to the license, and indicate if changes were made.
- **NonCommercial (NC):** You may not use this project or any derivative work for commercial purposes.
- **ShareAlike (SA):** If you remix, transform, or build upon the material, you must distribute your contributions under the same **CC BY-NC-SA 4.0** open license.
