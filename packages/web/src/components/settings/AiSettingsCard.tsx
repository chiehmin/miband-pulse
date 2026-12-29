import {
  Check,
  ChevronDown,
  ExternalLink,
  Eye,
  EyeOff,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  AiError,
  isValidAiBaseUrl,
  requestAiChat,
  requestAiModels,
} from '../../lib/ai/client';
import {
  clearAiApiKey,
  loadAiApiKey,
  loadAiSettingsState,
  saveAiApiKey,
  saveAiSettings,
} from '../../lib/ai/settings';
import { getAiErrorMessage, getAiProviderLabel } from '../../lib/ai/text';
import {
  AI_PROVIDERS,
  getAiProvider,
  type AiProviderId,
} from '../../lib/ai/types';
import { copy, type Lang } from '../../lib/i18n';

interface AiSettingsCardProps {
  lang: Lang;
}

type BusyKind = 'save' | 'test' | 'clear' | 'models' | null;

interface ModelCatalog {
  source: string;
  models: string[];
}

const MODEL_CATALOG_CACHE_LIMIT = 6;
const modelCatalogCache = new Map<string, string[]>();

function rememberModelCatalog(source: string, models: string[]): void {
  if (!modelCatalogCache.has(source) && modelCatalogCache.size >= MODEL_CATALOG_CACHE_LIMIT) {
    const oldest = modelCatalogCache.keys().next().value;
    if (oldest !== undefined) modelCatalogCache.delete(oldest);
  }
  modelCatalogCache.set(source, [...models]);
}

export function AiSettingsCard({ lang }: AiSettingsCardProps) {
  const t = copy[lang];
  const [provider, setProvider] = useState<AiProviderId>('deepseek');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [hasStoredKey, setHasStoredKey] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<BusyKind>(null);
  const [notice, setNotice] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [modelCatalog, setModelCatalog] = useState<ModelCatalog | null>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    let active = true;
    void loadAiSettingsState()
      .then((state) => {
        if (!active) return;
        setProvider(state.provider);
        setBaseUrl(state.baseUrl);
        setModel(state.model);
        setHasStoredKey(state.hasApiKey);
      })
      .catch((err) => {
        if (!active) return;
        setNotice({ tone: 'error', text: getAiErrorMessage(err, t) });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      mountedRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const preset = getAiProvider(provider);
  // A fetched catalogue belongs to the exact provider + base URL it came from.
  // Editing either field hides it immediately, so a stale list is never offered.
  const modelSource = `${provider}\u0000${baseUrl.trim()}`;
  const visibleModels = modelCatalog?.source === modelSource ? modelCatalog.models : [];

  // Keep a small in-memory catalogue per endpoint so opening Settings again
  // does not force another network round-trip for an unchanged provider.
  useEffect(() => {
    const cached = modelCatalogCache.get(modelSource);
    setModelCatalog((current) => {
      if (cached) {
        return current?.source === modelSource && current.models === cached
          ? current
          : { source: modelSource, models: cached };
      }
      return current?.source === modelSource ? current : null;
    });
  }, [modelSource]);

  function handleProviderChange(next: AiProviderId) {
    if (busyRef.current) return;
    setProvider(next);
    const nextPreset = getAiProvider(next);
    if (next !== 'custom') {
      setBaseUrl(nextPreset.baseUrl);
      setModel(nextPreset.defaultModel);
    }
    setNotice(null);
  }

  function validateFields(requireKey: boolean): string | null {
    if (!baseUrl.trim() || !model.trim()) return t.aiSettingsValidation;
    if (!isValidAiBaseUrl(baseUrl)) return t.aiErrInvalidUrl;
    if (!apiKey.trim() && (requireKey || !hasStoredKey)) return t.aiApiKeyValidation;
    return null;
  }

  async function handleSave() {
    if (busyRef.current) return;
    const validation = validateFields(false);
    if (validation) {
      setNotice({ tone: 'error', text: validation });
      return;
    }
    const activeApiKey = apiKey.trim();
    busyRef.current = true;
    setBusy('save');
    setNotice(null);
    try {
      // Store the credential first: if secure storage rejects it, do not leave
      // the user with a half-applied provider/model configuration.
      if (activeApiKey) {
        await saveAiApiKey(activeApiKey);
        if (!mountedRef.current) return;
        setHasStoredKey(true);
        setApiKey('');
      }
      saveAiSettings({ provider, baseUrl: baseUrl.trim(), model: model.trim() });
      if (!mountedRef.current) return;
      setNotice({ tone: 'ok', text: t.aiSavedNotice });
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ tone: 'error', text: getAiErrorMessage(err, t) });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(null);
    }
  }

  async function handleTest() {
    if (busyRef.current) return;
    const validation = validateFields(false);
    if (validation) {
      setNotice({ tone: 'error', text: validation });
      return;
    }
    busyRef.current = true;
    setBusy('test');
    setNotice(null);
    try {
      const activeKey = apiKey.trim() || (await loadAiApiKey());
      if (!activeKey) throw new AiError('missing_key');
      const reply = await requestAiChat({
        settings: { provider, baseUrl: baseUrl.trim(), model: model.trim() },
        apiKey: activeKey,
        messages: [{ role: 'user', content: 'Reply with the single word OK.' }],
        maxTokens: 8,
        temperature: 0,
        timeoutMs: 45_000,
        allowEmptyResponse: true,
      });
      if (!mountedRef.current) return;
      const preview = reply.trim().slice(0, 40);
      setNotice({
        tone: 'ok',
        text: preview ? t.aiTestOk.replace('{reply}', preview) : t.aiTestConnected,
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({
        tone: 'error',
        text: t.aiTestFailed.replace('{error}', getAiErrorMessage(err, t)),
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(null);
    }
  }

  async function handleFetchModels() {
    if (busyRef.current) return;
    if (!baseUrl.trim() || !isValidAiBaseUrl(baseUrl)) {
      setNotice({ tone: 'error', text: t.aiErrInvalidUrl });
      return;
    }
    if (!apiKey.trim() && !hasStoredKey) {
      setNotice({ tone: 'error', text: t.aiApiKeyValidation });
      return;
    }
    busyRef.current = true;
    setBusy('models');
    setNotice(null);
    const source = modelSource;
    try {
      const activeKey = apiKey.trim() || (await loadAiApiKey());
      if (!activeKey) throw new AiError('missing_key');
      const models = await requestAiModels({
        settings: { provider, baseUrl: baseUrl.trim() },
        apiKey: activeKey,
        timeoutMs: 30_000,
      });
      rememberModelCatalog(source, models);
      if (!mountedRef.current) return;
      setModelCatalog({ source, models });
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({
        tone: 'error',
        text: t.aiModelsFetchFailed.replace('{error}', getAiErrorMessage(err, t)),
      });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(null);
    }
  }

  async function handleClearKey() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('clear');
    setNotice(null);
    try {
      await clearAiApiKey();
      if (!mountedRef.current) return;
      setHasStoredKey(false);
      setApiKey('');
      modelCatalogCache.delete(modelSource);
      setModelCatalog(null);
      setNotice({ tone: 'ok', text: t.aiSavedNotice });
    } catch (err) {
      if (!mountedRef.current) return;
      setNotice({ tone: 'error', text: getAiErrorMessage(err, t) });
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setBusy(null);
    }
  }

  if (loading) {
    return (
      <div className="h-56 animate-pulse rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-white/8 dark:bg-zinc-900/70 md:col-span-2" />
    );
  }

  const inputClass =
    'h-10 w-full min-w-0 rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 placeholder:text-zinc-500 focus:border-emerald-500 focus:bg-white focus:outline-none disabled:cursor-not-allowed disabled:opacity-60 dark:border-white/15 dark:bg-zinc-950 dark:text-zinc-100 dark:caret-emerald-400 dark:placeholder:text-zinc-400 dark:focus:border-emerald-400/70';
  const labelClass = 'mb-1.5 block text-xs font-medium leading-snug text-zinc-700 dark:text-zinc-300';
  const selectedListedModel = visibleModels.includes(model.trim()) ? model.trim() : '';

  return (
    <div
      id="ai-settings-card"
      className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/10 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:p-5"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-100">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>{t.aiSettingsTitle}</span>
        </h3>
        {busy === 'save' && (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            <RefreshCw className="h-3 w-3 animate-spin" />
            {t.aiSave}…
          </span>
        )}
        {busy === 'test' && (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            <RefreshCw className="h-3 w-3 animate-spin" />
            {t.aiTesting}
          </span>
        )}
      </div>
      <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
        {t.aiSettingsDesc}
      </p>

      <div className="mt-3.5 grid grid-cols-1 gap-4 md:grid-cols-2">
        <div>
          <label htmlFor="ai-provider" className={labelClass}>
            {t.aiProviderLabel}
          </label>
          <div className="relative">
            <select
              id="ai-provider"
              disabled={busy !== null}
              value={provider}
              onChange={(event) => handleProviderChange(event.target.value as AiProviderId)}
              className={`${inputClass} appearance-none pr-10`}
            >
              {AI_PROVIDERS.map((item) => (
                <option
                  key={item.id}
                  value={item.id}
                  className="bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
                >
                  {getAiProviderLabel(item.id, t)}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400 dark:text-zinc-300" />
          </div>
        </div>

        <div>
          <label htmlFor="ai-model" className={labelClass}>
            {t.aiModelLabel}
          </label>
          <div className="flex items-stretch gap-2">
            <input
              id="ai-model"
              type="text"
              autoComplete="off"
              spellCheck={false}
              disabled={busy !== null}
              value={model}
              placeholder={t.aiModelPlaceholder}
              onChange={(event) => {
                setModel(event.target.value);
                setNotice(null);
              }}
              className={`${inputClass} flex-1`}
            />
            <button
              type="button"
              disabled={busy !== null}
              aria-busy={busy === 'models'}
              aria-controls={visibleModels.length > 0 ? 'ai-model-select' : undefined}
              onClick={() => void handleFetchModels()}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 text-xs font-medium text-emerald-700 transition hover:border-emerald-500/50 hover:bg-emerald-500/15 disabled:cursor-not-allowed disabled:opacity-50 dark:border-emerald-400/30 dark:bg-emerald-400/10 dark:text-emerald-300 dark:hover:bg-emerald-400/15"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy === 'models' ? 'animate-spin' : ''}`} />
              {busy === 'models' ? t.aiFetchingModels : t.aiFetchModels}
            </button>
          </div>
          {visibleModels.length > 0 && (
            <div className="mt-2">
              <label htmlFor="ai-model-select" className="sr-only">
                {t.aiModelsSelectLabel}
              </label>
              <div className="relative">
                <select
                  id="ai-model-select"
                  disabled={busy !== null}
                  value={selectedListedModel}
                  onChange={(event) => {
                    if (!event.target.value) return;
                    setModel(event.target.value);
                    setNotice(null);
                  }}
                  className={`${inputClass} appearance-none pr-9`}
                >
                  <option value="" disabled className="bg-white text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
                    {t.aiModelsChoose}
                  </option>
                  {visibleModels.map((item) => (
                    <option
                      key={item}
                      value={item}
                      className="bg-white text-zinc-900 dark:bg-zinc-900 dark:text-zinc-100"
                    >
                      {item}
                    </option>
                  ))}
                </select>
                <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400 dark:text-zinc-300" />
              </div>
              <p aria-live="polite" className="mt-1.5 text-[11px] leading-relaxed text-zinc-700 dark:text-zinc-200">
                {t.aiModelsFound.replace('{count}', String(visibleModels.length))}
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                {t.aiModelListHint}
              </p>
            </div>
          )}
        </div>

        <div className="md:col-span-2">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <label htmlFor="ai-base-url" className={`${labelClass} mb-0`}>
              {t.aiBaseUrlLabel}
            </label>
            {preset.keyUrl && (
              <a
                href={preset.keyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-700 hover:underline dark:text-emerald-400"
              >
                {t.aiGetKey}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
          <input
            id="ai-base-url"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            disabled={busy !== null}
            value={baseUrl}
            placeholder={t.aiBaseUrlPlaceholder}
            onChange={(event) => {
              setBaseUrl(event.target.value);
              setNotice(null);
            }}
            className={inputClass}
          />
        </div>

        <div className="md:col-span-2">
          <label htmlFor="ai-api-key" className={labelClass}>
            {t.aiApiKeyLabel}
          </label>
          <div className="relative">
            <input
              id="ai-api-key"
              type={showKey ? 'text' : 'password'}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={busy !== null}
              value={apiKey}
              placeholder={hasStoredKey ? t.aiApiKeyStoredPlaceholder : t.aiApiKeyPlaceholder}
              onChange={(event) => {
                setApiKey(event.target.value);
                setNotice(null);
              }}
              className={`${inputClass} pr-11`}
            />
            <button
              type="button"
              title={showKey ? t.aiHideKey : t.aiShowKey}
              aria-label={showKey ? t.aiHideKey : t.aiShowKey}
              onClick={() => setShowKey((value) => !value)}
              className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div
          className={`mt-3 rounded-xl border px-3 py-2 text-xs ${
            notice.tone === 'ok'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
          }`}
        >
          {notice.tone === 'ok' && <Check className="mr-1 inline h-3.5 w-3.5" />}
          {notice.text}
        </div>
      )}

      <div className="mt-3.5 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleSave()}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
        >
          {t.aiSave}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void handleTest()}
          className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-300 bg-white px-3.5 py-2 text-xs font-medium text-zinc-700 transition hover:border-zinc-400 hover:text-zinc-900 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-white/20 dark:hover:text-zinc-50"
        >
          {busy === 'test' ? <RefreshCw className="h-3 w-3 animate-spin" /> : null}
          {t.aiTest}
        </button>
        {hasStoredKey && (
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void handleClearKey()}
            className="inline-flex items-center justify-center rounded-xl px-2.5 py-2 text-xs font-medium text-zinc-500 transition hover:text-rose-600 disabled:opacity-50 dark:text-zinc-400 dark:hover:text-rose-300"
          >
            {t.aiClearKey}
          </button>
        )}
      </div>

      <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600/80 dark:text-emerald-400/80" />
        <span>{t.aiSettingsSecurity}</span>
      </p>
    </div>
  );
}
