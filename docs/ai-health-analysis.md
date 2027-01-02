# Optional BYOK AI Health Assistant & Meal Photo Estimation

MiBand Pulse includes an **optional, off-by-default** Bring-Your-Own-Key (BYOK) AI assistant and meal photo calorie/macro estimator. Users who do not enable it see **zero** AI buttons, banners, or meal-composer prompts anywhere in the dashboard (the 4-tab navigation stays `Today`, `Trends`, `Activity`, `Settings`).

> **Non-medical disclaimer:** AI replies and meal nutrition estimates are for general wellness reflection only—never medical advice, diagnosis, or treatment.

## Architecture

- **Shared multi-protocol core (`packages/core/src/ai/`):** Separates provider brand presets (`gemini`, `deepseek`, `anthropic`, `openai`, `openrouter`, `moonshot`, `ollama`, `custom`) from three wire dialects:
  - `openai-chat` — `/chat/completions`, `/models` (OpenRouter appends `?sort=top-weekly` for popularity ranking, with HTTP 400 fallback to `/models`), `Authorization: Bearer` (with safe HTTP 400/422 payload adaptation for `max_completion_tokens` / `temperature`).
  - `anthropic` — `/messages`, `/models`, `x-api-key` + `anthropic-version: 2023-06-01`.
  - `gemini` — `/models/{model}:generateContent`, `/models`, `x-goog-api-key` header (never query string `?key=`), `systemInstruction`, `inlineData`, and `responseSchema`.
- **Unified `/api/ai/*` contract:** `packages/web` talks only to `/api/ai/*` (`state`, `profiles/:id`, `profiles/:id/key`, `test`, `models`, `chat`, `estimate-meal`). API keys are **never** stored in `localStorage` or returned to the browser.
- **Multi-profile & single-model simplicity:** Up to 10 profiles per user/device. Each profile configures one model used for both health chat and optional meal photo estimation (legacy `vision_model` / `vision_profile_id` SQLite columns remain nullable for compatibility).
- **Demo & Sample Preview:** Completely disabled (`supported: false`)—zero outbound AI requests, zero Keychain/SQLite writes.

## Security & Privacy Guarantees

1. **Strict origin-bound API keys:** Every saved key is bound to `(user, profileId, origin)`. Changing a profile's base URL origin refuses to reuse the previously stored key and requires entering a key for the new origin and confirming consent again.
2. **Encrypted / hardware-backed storage:**
   - **Self-hosted Server (`packages/server`):** Encrypted at rest in SQLite `ai_profiles.api_key_enc` with AES-256-GCM (`data/.secret`). `mpk_*` personal API tokens are denied (`403`) on all `/api/ai/*` routes. Rate-limited to 30 outbound requests/minute/user. Upstream `401/403` errors are mapped to HTTP `400` (`code: 'unauthorized'`) so a bad AI key never logs you out of MiBand Pulse.
   - **Mobile Android/iOS (`packages/mobile`):** Stored via fail-closed `MiSecureStorage` (Android Keystore AES-256-GCM / iOS Keychain `AfterFirstUnlockThisDeviceOnly`). Never falls back to `localStorage` or SQLite plaintext.
3. **SSRF, redirect, & size hardening:**
   - Rejects URL userinfo, query strings, and fragments in user-configured base URLs (outbound requests append only the fixed `?sort=top-weekly` parameter for OpenRouter `/models`, falling back to `/models` on HTTP 400), as well as HTTP redirects and cookies.
   - Validates all resolved IPv4/IPv6 addresses (including IPv4-mapped `::ffff:`, IPv4-translated `::ffff:0:0:0/96`, NAT64 `64:ff9b::`, 6to4 `2002::/16`, Teredo `2001::/32`, benchmarking/ORCHID/discard/documentation prefixes, ULA `fc00::/7`, link-local `fe80::/10`, loopback, RFC1918, CGNAT, and metadata ranges) against DNS rebinding (Server uses `agent: false` + socket `lookup`; Android uses isolated OkHttp `ConnectionPool` + custom `Dns` with a 10 s connect timeout cap; iOS pins public requests to validated literal IPs via `NWConnection` with `AI_ADDRCONFIG`, interleaved IPv6/IPv4 fast failover, TLS SNI, and `SecPolicyCreateSSL` verification).
   - Caps request and response payloads (including decompressed gzip/deflate/br bodies on Server, single- or multi-member gzip/x-gzip bodies on iOS pinned public endpoints, and transparently decompressed bodies on iOS local `URLSession` and Android OkHttp gzip) at **2 MiB**.
   - Supports cooperative cancellation (`AbortSignal` on Server; `AiHttp.cancel({ requestId })` on Android OkHttp & iOS `URLSession` / `NWConnection`).
4. **Explicit per-origin consent:** Enabling AI (and sending any chat or meal-photo request) requires checking an affirmative consent box naming the exact destination hostname. Profiles can be saved without consent (staying disabled until consented), and unchecking consent and saving explicitly revokes it and disables AI if active.
5. **Store-build compliance:** When built with `VITE_DISTRIBUTION_CHANNEL=playstore` or `appstore` (`IS_STORE_BUILD`), external provider API-key console links are stripped at compile time.

## Local / Private Network Endpoints (e.g. Ollama)

- **Self-hosted Server:** Blocked by default to prevent SSRF. Set `ALLOW_AI_LOCAL_NETWORK=true` in the server environment to allow users to opt in per profile (cleartext `http://` is permitted only for loopback hosts such as `http://localhost:11434/v1` when enabled).
- **Mobile Android/iOS:** Private/LAN hosts can be enabled per profile, **HTTPS only** (e.g. behind a Tailscale or LAN reverse proxy with a trusted certificate). Cleartext HTTP stays blocked by Android `usesCleartextTraffic="false"` and iOS ATS.

## Data Sent to Your Chosen Provider

- **Chat snapshot:** `reportDate`, `isToday`, `lang`, daily summary (recovery, HRV/RHR/SpO₂, sleep totals/efficiency, strain & target strain, steps/calories, stress summary, health monitor reason codes, training load ACWR, cardio fitness VO₂ max & relative `ageDeltaYears`—omitting `fitnessAge` so exact age cannot be reconstructed), trailing 30-day daily points, `fullRangeAggregates` labeled with `rangeDays`, and up to **24 most recent workouts** (sanitized sport/category labels).
- **Conversation context:** Up to 4 most recent completed user/assistant turns. Stored history is capped at 40 messages and cleared on manual clear, Mi account disconnect/switch, or local cache clear (mobile standalone).
- **Meal photo estimation:** Sent **only** when you explicitly tap **AI estimate** inside the meal composer (the EXIF-stripped, compressed JPEG only).
- **Never sent:** Xiaomi `userId`, username, email, password, tokens, `did`, `sn`, `mac`, custom device alias, `miConnected`, `syncStatus`, raw HR/stress/hourly-step series, `sleepStages`, `weatherCityId`, GPS coordinates, or chronological `actualAge`.

## Acknowledgements

Inspired by community proposal [#63](https://github.com/chiehmin/miband-pulse/pull/63) by [@1TRhez](https://github.com/1TRhez) and tracked in [#66](https://github.com/chiehmin/miband-pulse/issues/66).
