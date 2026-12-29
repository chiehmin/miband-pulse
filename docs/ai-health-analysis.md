# AI health analysis

MiBand Pulse includes an optional, bring-your-own-key AI assistant for asking questions
about your recent health and training data. It is available in the shared web UI, the
server/PWA build and the Android/iOS app.

The assistant sends your question and a compact health summary directly to the
OpenAI-compatible provider you configure. MiBand Pulse does not operate a proxy or
provide a model API key.

## Setup

1. Sign in to your Xiaomi account and let at least one sync complete, so the AI tab has
   health data to summarize.
2. Open **Settings → AI analysis**.
3. Pick a provider, or choose **Custom** for another OpenAI-compatible API, and enter
   your API key.
4. Enter a model name, or use **Fetch models** to load the provider's `GET /models`
   catalogue and pick one from the dropdown. Manual entry remains available.
5. Use **Test connection** if you want to verify the endpoint, then **Save**.
6. Open the **AI** tab and choose a suggested question or type your own.

Built-in presets cover DeepSeek, OpenAI, OpenRouter and Moonshot (Kimi), with custom
base URLs supported as well. HTTPS is required except for localhost development.

## Behavior

- Models returned by `/models` are cached in memory per provider and base URL for the
  current app session. Changing either endpoint hides the list immediately; clearing the
  saved API key also clears that endpoint's cached list.
- Chat history, the current question, the draft and an in-flight response live outside
  the individual tab view. Switching between **AI**, **Today**, **Trends**, **Activity**
  and **Settings** keeps an analysis running and restores it when you return.
- **Stop generating** cancels the in-flight turn. An empty composer is refilled with the
  interrupted question; a follow-up already typed in the composer is kept.
- Only recent completed question/answer pairs are sent as model history. Cancelled,
  failed and unanswered turns are not treated as assistant replies.
- Long answers are capped at 20,000 characters before storage and rendering.
- Reasoning models that explicitly reject `max_tokens` or a custom temperature are
  retried with `max_completion_tokens` / the provider's default temperature where the
  error identifies that incompatibility.
- The assistant renders a safe subset of Markdown (headings, lists, tables, links and
  code). Provider responses are rendered without raw HTML.
- Light and dark themes are supported for chat bubbles, Markdown, errors, settings,
  selectors and the composer.

## Data sent to the provider

The **Preview data sent to AI** panel on the AI tab shows the complete JSON payload for
the current snapshot. In general, the snapshot includes:

- Today's recovery, sleep, stress, strain, training-load, cardio-fitness and
  health-monitor signals, plus recent workouts.
- Up to 30 days of compact daily trend points and recent workout summaries.
- Baseline statistics, period comparisons and training-load summaries.

It deliberately excludes Xiaomi account credentials, tokens, user and device
identifiers, sync metadata, raw heart-rate samples, raw stress series and raw sleep-stage
records.

Your API key is stored in the existing on-device secure storage
(Android Keystore / iOS Keychain) in the mobile app. Server/PWA builds use browser
storage. The key is sent as a bearer token only to the configured provider endpoint.
Conversation history is stored locally for the current user and can be cleared from the
AI tab.

## Limitations

- Responses are not streamed: the answer appears after the provider finishes, which can
  take 10–60 seconds. Conversational state survives **in-app view switches**, not a full
  page reload or process restart while an HTTP request is in flight. Completed turns and
  unsent drafts remain available where browser storage survives.
- Web and server/PWA deployments use the browser's `fetch`, so the chosen provider must
  allow cross-origin requests from the app origin. The mobile app includes a native
  Android transport to avoid WebView CORS restrictions; iOS uses its normal WebView
  networking stack.
- One API key is stored per device. Switching to a different provider normally requires
  entering that provider's key.
- AI output is reference material, not a medical diagnosis or a substitute for
  professional care. The UI and system prompt both say so.

## Implementation

- `packages/web/src/lib/ai/`: provider client, settings/secure-store adapter, snapshot
  builder, conversation store and transport registration.
- `packages/web/src/components/AiView.tsx` and `components/settings/AiSettingsCard.tsx`:
  chat UI and provider configuration.
- `packages/mobile/src/native/aiHttpTransport.ts` and
  `packages/mobile/src/native/aiSecretStore.ts`: mobile native adapters.
- `packages/mobile/android/app/src/main/java/dev/cmwang/mibandpulse/AiHttpPlugin.java`:
  HTTPS-only native request transport.
- `packages/web/src/__tests__/ai.test.ts` and `ai-models-chat.test.ts`: model-list,
  streaming-state, cancellation, history, retry and truncation coverage.
