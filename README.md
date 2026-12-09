# MiBand Pulse

Self-hosted, open-source **Recovery, Strain & Sleep** analytics dashboard (PWA) for **Xiaomi Mi Band** & Mi Fitness users — inspired by Bevel & WHOOP, backed by transparent exercise physiology models, and completely free of Apple HealthKit signing fees or cloud subscriptions.

> **Live Hosted PWA:** `https://chiehmin.github.io/miband-pulse/`  
> Anyone can open the hosted PWA and connect it to their **own** self-hosted backend (`Server URL + Password / Bearer Token`). Your Xiaomi credentials and health data never leave your own server.

---

## Features

- **Science-Backed Metrics**
  - **Recovery (0–100%, Green / Yellow / Red):** Rolling 30–60 day personal baseline Z-score combining overnight $\ln(\text{HRV})$ (45%), Resting Heart Rate (30%, inverted), and Sleep Performance (25%), with automatic weight renormalization if a night lacks HRV.
  - **Strain (0–100% & WHOOP-equivalent 0–21):** Banister exponential TRIMP model using Heart Rate Reserve ($\%HRR$) + Heart Rate Zone 1–5 breakdown.
  - **Sleep & Dynamic Sleep Need:** Stage breakdown (Deep / REM / Light / Awake), efficiency, and sleep need adjusted by prior sleep debt & cardiovascular strain.
- **Direct Mi Fitness Cloud Sync:** Implements Xiaomi Passport auth (both **Browser Redirect URL** so you never type your password into the app, and **Email/Password** login), automatic regional shard discovery, SkippedRC4 encrypted API requests, and background `passToken` session refresh.
- **Decoupled Remote PWA Architecture:** Works both **all-in-one** (backend serves the PWA on the same origin) and **decoupled** (GitHub Pages PWA connecting to any remote HTTPS backend using iOS Safari-friendly `Authorization: Bearer` tokens — immune to ITP third-party cookie blocking).
- **Zero Native Compilation Pain:** Built on Node.js 24+ built-in `node:sqlite` + `AES-256-GCM` credential encryption at rest.
- **Optional iOS Shortcuts Export:** Includes `GET /api/export/hrv` so iPhone users can also log Mi Band HRV into Apple Health via Apple's built-in Shortcuts app.

---

## Quick Start

### Option 1: Run Directly with Node.js (macOS / Linux / Windows — No Docker Required)

Requires **Node.js 22.13+ / 24 LTS**.

```bash
git clone https://github.com/chiehmin/miband-pulse.git
cd miband-pulse
cp .env.example .env
npm install
npm run build
npm start
```

Open `http://localhost:3000` in your browser, go to **Settings**, and connect your Mi Fitness account.

### Option 2: Run with Docker / Docker Compose (Linux, Mac, Raspberry Pi, Synology NAS, QNAP, Unraid)

```bash
cp .env.example .env
# Edit .env and set a strong API_AUTH_PASSWORD before exposing over HTTPS
docker compose up -d
```

All data (SQLite database + auto-generated encryption key) is persisted in `./data`.

### Option 3: Use the Hosted PWA on iPhone with Your Remote Backend

1. Deploy your backend on any machine (VPS, home NAS, Raspberry Pi, or Mac) behind HTTPS (e.g., Caddy, Nginx, Cloudflare Tunnel, Tailscale, or Synology Reverse Proxy) with `API_AUTH_PASSWORD` set in `.env`.
2. Open `https://chiehmin.github.io/miband-pulse/` in iPhone Safari → tap **Share → Add to Home Screen**.
3. Enter your **Backend Server URL** and **Password** (or `API_ACCESS_TOKEN`). Credentials are saved locally on your device only.

---

## Development & Tests

```bash
npm run dev        # Run API (port 3000) + Vite PWA (port 5173) concurrently
npm test           # Run Vitest unit & API integration tests
npm run typecheck  # TypeScript type checking across server & web
npm run build      # Build production PWA & server bundle
```

## Privacy & Security

- Your Mi account tokens (`serviceToken`, `ssecurity`, `passToken`) are encrypted at rest in SQLite using **AES-256-GCM**.
- The backend communicates **only** with official Xiaomi endpoints (`account.xiaomi.com`, `sts-hlth.io.mi.com`, `*.hlth.io.mi.com`).
- No telemetry, no analytics trackers, no third-party proxy servers.

## License

MIT
