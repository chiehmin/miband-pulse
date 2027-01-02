import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { formatAiError, isAiCancelledError } from '../../lib/ai/errors';
import { filterAiModels } from '../../lib/ai/models';
import { IS_DEMO_MODE } from '../../lib/demoMode';
import { IS_STORE_BUILD, isExternalAccountLinksEnabled } from '../../lib/distribution';
import { type Lang, useCopy } from '../../lib/i18n';
import { PRIVACY_POLICY_URL } from '../../lib/legalLinks';
import { IS_MOBILE_BUILD, isSamplePreviewActive, isStandaloneMobile } from '../../lib/localAdapter';
import {
  AI_DIALECTS,
  AI_MAX_PROFILES,
  AI_PROVIDER_PRESETS,
  AI_REASONING_EFFORTS,
  type AiDialect,
  type AiProfile,
  type AiProviderPresetId,
  type AiReasoningEffort,
  type AiStateResponse,
  extractHostSafe,
  extractOriginSafe,
  getAiProviderPreset,
  isAiProfileConsentedForOrigin,
  isAiProfileReady,
  isAiReasoningEffort,
} from '../../lib/types';

/**
 * External provider API-key console links. Gated behind compile-time `IS_STORE_BUILD`
 * so Vite/Rollup dead-code-eliminates all external billing/account URLs from App Store
 * and Google Play Store bundles (Apple Guideline 3.1.1).
 */
const PROVIDER_KEY_URLS: Partial<Record<AiProviderPresetId, string>> | null = IS_STORE_BUILD
  ? null
  : {
      gemini: 'https://aistudio.google.com/apikey',
      deepseek: 'https://platform.deepseek.com/api_keys',
      anthropic: 'https://console.anthropic.com/settings/keys',
      openai: 'https://platform.openai.com/api-keys',
      openrouter: 'https://openrouter.ai/keys',
      moonshot: 'https://platform.moonshot.cn/console/api-keys',
    };

interface AiSettingsCardProps {
  lang: Lang;
  api: PulseApiClient;
  aiState: AiStateResponse | null;
  loading?: boolean;
  layoutLoading?: boolean;
  loadError?: string | null;
  onRetryLoad?: () => void;
  forceExpandNonce?: number;
  defaultExpanded?: boolean;
  onExpandHandled?: () => void;
  onAiStateChanged: (next: AiStateResponse) => void;
  onUnauthorized?: () => void;
}

interface NoticeState {
  kind: 'success' | 'error' | 'info';
  text: string;
}

function generateProfileId(presetId: AiProviderPresetId, existing: readonly AiProfile[]): string {
  const taken = new Set(existing.map((p) => p.id));
  if (!taken.has(presetId)) return presetId;
  for (let i = 2; i <= 99; i++) {
    const candidate = `${presetId}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `p-${Date.now().toString(36)}`;
}

function dialectLabel(dialect: AiDialect, t: ReturnType<typeof useCopy>): string {
  switch (dialect) {
    case 'anthropic':
      return t.aiDialectAnthropic;
    case 'gemini':
      return t.aiDialectGemini;
    default:
      return t.aiDialectOpenAi;
  }
}

export function AiSettingsCard({
  lang,
  api,
  aiState,
  loading = false,
  layoutLoading = false,
  loadError = null,
  onRetryLoad,
  forceExpandNonce = 0,
  defaultExpanded = false,
  onExpandHandled,
  onAiStateChanged,
  onUnauthorized,
}: AiSettingsCardProps) {
  const t = useCopy(lang);
  const tRef = useRef(t);
  tRef.current = t;
  const apiRef = useRef(api);
  apiRef.current = api;
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const testAbortRef = useRef<AbortController | null>(null);
  const modelsAbortRef = useRef<AbortController | null>(null);
  const expandRafRef = useRef<number | null>(null);
  const modelPickerFocusRafRef = useRef<number | null>(null);
  const modelInputRef = useRef<HTMLInputElement | null>(null);
  const modelSearchRef = useRef<HTMLInputElement | null>(null);
  const modelPickerToggleRef = useRef<HTMLButtonElement | null>(null);
  const modelOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const isDemoOrPreview = IS_DEMO_MODE || isSamplePreviewActive();
  const isStandalone = !isDemoOrPreview && (IS_MOBILE_BUILD || isStandaloneMobile());
  const supported = !isDemoOrPreview && (aiState ? aiState.supported : true);

  const [expanded, setExpanded] = useState(defaultExpanded);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isCreatingNew, setIsCreatingNew] = useState(false);

  const [name, setName] = useState('');
  const [presetId, setPresetId] = useState<AiProviderPresetId>('gemini');
  const [dialect, setDialect] = useState<AiDialect>('gemini');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [reasoningEffort, setReasoningEffort] = useState<AiReasoningEffort>('auto');
  const [allowLocalNetwork, setAllowLocalNetwork] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [consentChecked, setConsentChecked] = useState(false);

  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsSort, setModelsSort] = useState<'popularity' | 'default'>('default');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [modelsNotice, setModelsNotice] = useState<NoticeState | null>(null);
  const filteredModels = useMemo(
    () => filterAiModels(fetchedModels, modelQuery),
    [fetchedModels, modelQuery],
  );
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [testing, setTesting] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [notice, setNotice] = useState<NoticeState | null>(null);

  const hydratedApiRef = useRef<PulseApiClient | null>(null);
  const handledForceNonceRef = useRef(0);
  const syncedProfileEffortRef = useRef<{ id: string; effort: AiReasoningEffort } | null>(null);

  function clearFetchedModels() {
    setFetchedModels([]);
    setModelsSort('default');
    setModelPickerOpen(false);
    setModelQuery('');
    setModelsNotice(null);
  }

  function scheduleFocus(getter: () => HTMLElement | null) {
    if (typeof window === 'undefined') return;
    if (modelPickerFocusRafRef.current !== null) {
      window.cancelAnimationFrame(modelPickerFocusRafRef.current);
    }
    modelPickerFocusRafRef.current = window.requestAnimationFrame(() => {
      modelPickerFocusRafRef.current = null;
      if (!mountedRef.current) return;
      getter()?.focus({ preventScroll: true });
    });
  }

  function loadProfileIntoForm(p: AiProfile) {
    setSelectedId(p.id);
    setIsCreatingNew(false);
    setName(p.name);
    setPresetId(p.presetId);
    setDialect(p.dialect);
    setBaseUrl(p.baseUrl);
    setModel(p.model);
    setReasoningEffort(p.reasoningEffort);
    syncedProfileEffortRef.current = { id: p.id, effort: p.reasoningEffort };
    setAllowLocalNetwork(p.allowLocalNetwork);
    setApiKeyInput('');
    setShowKey(false);
    setConsentChecked(isAiProfileConsentedForOrigin(p));
    clearFetchedModels();
    setConfirmClearKey(false);
    setConfirmDelete(false);
  }

  function loadNewPresetIntoForm(nextPresetId: AiProviderPresetId) {
    const preset = getAiProviderPreset(nextPresetId);
    setSelectedId(null);
    setIsCreatingNew(true);
    setName(preset.id === 'custom' ? '' : preset.label);
    setPresetId(preset.id);
    setDialect(preset.dialect);
    setBaseUrl(preset.defaultBaseUrl);
    setModel(preset.defaultModel);
    setReasoningEffort('auto');
    syncedProfileEffortRef.current = null;
    setAllowLocalNetwork(preset.allowLocalHttp === true && Boolean(aiState?.localNetworkAllowed));
    setApiKeyInput('');
    setShowKey(false);
    setConsentChecked(false);
    clearFetchedModels();
    setConfirmClearKey(false);
    setConfirmDelete(false);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      testAbortRef.current?.abort();
      modelsAbortRef.current?.abort();
      if (expandRafRef.current !== null) {
        if (typeof window !== 'undefined') {
          window.cancelAnimationFrame(expandRafRef.current);
        }
        expandRafRef.current = null;
        handledForceNonceRef.current = 0;
      }
      if (modelPickerFocusRafRef.current !== null) {
        if (typeof window !== 'undefined') {
          window.cancelAnimationFrame(modelPickerFocusRafRef.current);
        }
        modelPickerFocusRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    testAbortRef.current?.abort();
    testAbortRef.current = null;
    modelsAbortRef.current?.abort();
    modelsAbortRef.current = null;
    if (expandRafRef.current !== null) {
      if (typeof window !== 'undefined') {
        window.cancelAnimationFrame(expandRafRef.current);
      }
      expandRafRef.current = null;
    }
    busyRef.current = false;
    hydratedApiRef.current = null;
    handledForceNonceRef.current = 0;
    syncedProfileEffortRef.current = null;
    setReasoningEffort('auto');
    setSaving(false);
    setToggling(false);
    setTesting(false);
    setFetchingModels(false);
    setNotice(null);
    clearFetchedModels();
    setConfirmClearKey(false);
    setConfirmDelete(false);
    setApiKeyInput('');
    setShowKey(false);
  }, [api]);

  useEffect(() => {
    if (forceExpandNonce === 0) {
      handledForceNonceRef.current = 0;
      return;
    }
    if (forceExpandNonce === handledForceNonceRef.current) return;
    setExpanded(true);
    if (loading || layoutLoading || (aiState === null && loadError === null)) {
      return;
    }
    handledForceNonceRef.current = forceExpandNonce;
    onExpandHandled?.();
    if (typeof window === 'undefined') return;
    if (expandRafRef.current !== null) {
      window.cancelAnimationFrame(expandRafRef.current);
    }
    const reduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    expandRafRef.current = window.requestAnimationFrame(() => {
      expandRafRef.current = null;
      if (!mountedRef.current) return;
      const card = document.getElementById('ai-settings-card');
      card?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
      const heading = document.getElementById('ai-settings-heading');
      heading?.focus({ preventScroll: true });
    });
  }, [forceExpandNonce, loading, layoutLoading, aiState, loadError, onExpandHandled]);

  // Hydrate initial draft form once per `api` when `aiState` arrives, or if the
  // currently selected profile disappeared externally.
  useEffect(() => {
    if (!aiState || !aiState.supported) return;
    const isFreshApi = hydratedApiRef.current !== api;
    if (isFreshApi) {
      hydratedApiRef.current = api;
      const shouldExpand =
        defaultExpanded || aiState.enabled || aiState.profiles.length > 0 || forceExpandNonce > 0;
      setExpanded(shouldExpand);
      const initial =
        aiState.profiles.find((p) => p.id === aiState.activeProfileId) ??
        aiState.profiles[0] ??
        null;
      if (initial) {
        loadProfileIntoForm(initial);
      } else {
        loadNewPresetIntoForm('gemini');
      }
      return;
    }
    if (!isCreatingNew && selectedId) {
      const current = aiState.profiles.find((p) => p.id === selectedId);
      if (!current) {
        const fallback = aiState.profiles[0] ?? null;
        if (fallback) loadProfileIntoForm(fallback);
        else loadNewPresetIntoForm('gemini');
      } else {
        const prev = syncedProfileEffortRef.current;
        if (!prev || prev.id !== current.id || prev.effort !== current.reasoningEffort) {
          syncedProfileEffortRef.current = { id: current.id, effort: current.reasoningEffort };
          setReasoningEffort(current.reasoningEffort);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiState, api]);

  if (!supported) {
    return (
      <section
        id="ai-settings-card"
        aria-labelledby="ai-settings-heading"
        className="scroll-mt-[calc(env(safe-area-inset-top,0px)+4.25rem)] rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:scroll-mt-[calc(env(safe-area-inset-top,0px)+4.5rem)] md:p-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h3
            id="ai-settings-heading"
            tabIndex={-1}
            className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 outline-none dark:text-zinc-200"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <span className="truncate">{t.aiSettingsTitle}</span>
          </h3>
          <span className="shrink-0 whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400">
            {t.aiStatusDisabled}
          </span>
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
          {t.aiSettingsDemoUnsupported}
        </p>
      </section>
    );
  }

  if (!aiState && loading) {
    return (
      <div
        id="ai-settings-card"
        className="h-20 scroll-mt-[calc(env(safe-area-inset-top,0px)+4.25rem)] animate-pulse rounded-2xl border border-zinc-200/90 bg-white p-4 dark:border-white/8 dark:bg-zinc-900/70 md:col-span-2 md:scroll-mt-[calc(env(safe-area-inset-top,0px)+4.5rem)]"
      />
    );
  }

  if (!aiState && loadError) {
    return (
      <section
        id="ai-settings-card"
        aria-labelledby="ai-settings-heading"
        className="scroll-mt-[calc(env(safe-area-inset-top,0px)+4.25rem)] rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:scroll-mt-[calc(env(safe-area-inset-top,0px)+4.5rem)] md:p-5"
      >
        <div className="flex items-center justify-between gap-2">
          <h3
            id="ai-settings-heading"
            tabIndex={-1}
            className="flex min-w-0 items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 outline-none dark:text-zinc-200"
          >
            <Sparkles className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
            <span className="truncate">{t.aiSettingsTitle}</span>
          </h3>
          {onRetryLoad && (
            <button
              type="button"
              onClick={onRetryLoad}
              className="shrink-0 whitespace-nowrap rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-200"
            >
              {t.aiRetryBtn}
            </button>
          )}
        </div>
        <p role="alert" className="mt-1.5 text-xs leading-relaxed text-rose-700 dark:text-rose-300">
          {t.aiLoadStateError}
        </p>
      </section>
    );
  }

  const profiles = aiState?.profiles ?? [];
  const editingProfile =
    !isCreatingNew && selectedId ? (profiles.find((p) => p.id === selectedId) ?? null) : null;
  const activeProfile =
    profiles.find((p) => p.id === aiState?.activeProfileId) ?? null;
  const activeReady = Boolean(activeProfile && isAiProfileReady(activeProfile));
  const preset = getAiProviderPreset(presetId);
  const draftOrigin = extractOriginSafe(baseUrl);
  const draftHost = extractHostSafe(baseUrl);
  const originChanged = Boolean(
    editingProfile &&
      editingProfile.origin &&
      draftOrigin &&
      editingProfile.origin !== draftOrigin,
  );
  const hasKeyForDraftOrigin = Boolean(
    editingProfile &&
      editingProfile.hasApiKey &&
      editingProfile.keyOrigin &&
      draftOrigin &&
      editingProfile.keyOrigin === draftOrigin,
  );
  const keyUrl =
    !IS_STORE_BUILD && isExternalAccountLinksEnabled() && PROVIDER_KEY_URLS
      ? (PROVIDER_KEY_URLS[presetId] ?? null)
      : null;
  const busy = saving || toggling || testing || fetchingModels;
  const effectiveDialect = presetId === 'custom' ? dialect : preset.dialect;
  const isEnabled = Boolean(aiState?.enabled);

  function handlePresetChange(nextId: AiProviderPresetId) {
    const nextPreset = getAiProviderPreset(nextId);
    setPresetId(nextId);
    setDialect(nextPreset.dialect);
    if (!editingProfile || isCreatingNew) {
      setName(nextId === 'custom' ? '' : nextPreset.label);
    }
    setBaseUrl(nextPreset.defaultBaseUrl);
    setModel(nextPreset.defaultModel);
    setReasoningEffort('auto');
    setAllowLocalNetwork(
      nextPreset.allowLocalHttp === true && Boolean(aiState?.localNetworkAllowed),
    );
    const nextOrigin = extractOriginSafe(nextPreset.defaultBaseUrl);
    if (!editingProfile || editingProfile.consentedOrigin !== nextOrigin) {
      setConsentChecked(false);
    }
    clearFetchedModels();
    setNotice(null);
  }

  function handleBaseUrlChange(nextUrl: string) {
    setBaseUrl(nextUrl);
    const nextOrigin = extractOriginSafe(nextUrl);
    if (!editingProfile || !nextOrigin || editingProfile.consentedOrigin !== nextOrigin) {
      setConsentChecked(false);
    }
    clearFetchedModels();
  }

  async function handleToggleEnabled() {
    if (!aiState || busyRef.current) return;
    const nextEnabled = !aiState.enabled;
    if (nextEnabled && !activeReady) {
      setExpanded(true);
      setNotice({ kind: 'info', text: t.aiNeedReadyToEnableNotice });
      return;
    }
    busyRef.current = true;
    const activeApi = api;
    setToggling(true);
    setNotice(null);
    try {
      const next = await activeApi.updateAiState({ enabled: nextEnabled });
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      onAiStateChanged(next);
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
        return;
      }
      setNotice({ kind: 'error', text: formatAiError(err, tRef.current) });
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) {
        busyRef.current = false;
        setToggling(false);
      }
    }
  }

  async function handleSetActive(profileId: string) {
    if (!aiState || busyRef.current) return;
    busyRef.current = true;
    const activeApi = api;
    setToggling(true);
    setNotice(null);
    try {
      const next = await activeApi.updateAiState({ activeProfileId: profileId });
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      onAiStateChanged(next);
      setNotice({ kind: 'success', text: tRef.current.aiActiveSwitchedNotice });
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
        return;
      }
      setNotice({ kind: 'error', text: formatAiError(err, tRef.current) });
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) {
        busyRef.current = false;
        setToggling(false);
      }
    }
  }

  async function handleSave(enableAfterSave: boolean) {
    if (busyRef.current) return;
    if (enableAfterSave && !consentChecked) {
      setNotice({ kind: 'error', text: t.aiNeedConsentNotice });
      return;
    }
    busyRef.current = true;
    const activeApi = api;
    const targetId = editingProfile
      ? editingProfile.id
      : generateProfileId(presetId, profiles);
    setSaving(true);
    setNotice(null);
    setModelsNotice(null);
    setConfirmClearKey(false);
    setConfirmDelete(false);
    try {
      const res = await activeApi.upsertAiProfile(targetId, {
        name: name.trim() || undefined,
        presetId,
        dialect: presetId === 'custom' ? dialect : undefined,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        visionModel: null,
        visionProfileId: null,
        reasoningEffort,
        allowLocalNetwork: Boolean(aiState?.localNetworkAllowed && allowLocalNetwork),
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        consentAccepted: consentChecked,
        setActive: enableAfterSave
          ? true
          : editingProfile
            ? editingProfile.id === aiState?.activeProfileId
            : profiles.length === 0,
        ...(enableAfterSave ? { enableAi: true } : {}),
      });
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      onAiStateChanged(res.state);
      loadProfileIntoForm(res.profile);
      setNotice({ kind: 'success', text: tRef.current.aiSavedNotice });
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
        return;
      }
      setNotice({ kind: 'error', text: formatAiError(err, tRef.current) });
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) {
        busyRef.current = false;
        setSaving(false);
      }
    }
  }

  const MAX_RENDERED_MODELS = 150;
  const visibleModels =
    filteredModels.length > MAX_RENDERED_MODELS
      ? filteredModels.slice(0, MAX_RENDERED_MODELS)
      : filteredModels;
  modelOptionRefs.current.length = visibleModels.length;

  async function handleTest() {
    if (busyRef.current) return;
    busyRef.current = true;
    const activeApi = api;
    const ctrl = new AbortController();
    testAbortRef.current?.abort();
    testAbortRef.current = ctrl;
    setTesting(true);
    setNotice(null);
    setModelsNotice(null);
    setConfirmClearKey(false);
    setConfirmDelete(false);
    try {
      const res = await activeApi.testAiConnection(
        {
          ...(editingProfile ? { profileId: editingProfile.id } : {}),
          presetId,
          dialect: effectiveDialect,
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          allowLocalNetwork: Boolean(aiState?.localNetworkAllowed && allowLocalNetwork),
        },
        ctrl.signal,
      );
      if (
        !mountedRef.current ||
        apiRef.current !== activeApi ||
        testAbortRef.current !== ctrl ||
        ctrl.signal.aborted
      ) {
        return;
      }
      setNotice({
        kind: 'success',
        text: tRef.current.aiTestSuccessNotice
          .replace('{host}', res.host)
          .replace('{dialect}', dialectLabel(res.dialect, tRef.current)),
      });
    } catch (err) {
      if (
        !mountedRef.current ||
        apiRef.current !== activeApi ||
        testAbortRef.current !== ctrl ||
        ctrl.signal.aborted ||
        isAiCancelledError(err)
      ) {
        return;
      }
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
        return;
      }
      setNotice({ kind: 'error', text: formatAiError(err, tRef.current) });
    } finally {
      if (testAbortRef.current === ctrl) {
        testAbortRef.current = null;
        if (mountedRef.current && apiRef.current === activeApi && !ctrl.signal.aborted) {
          busyRef.current = false;
          setTesting(false);
        }
      }
    }
  }

  function handleCancelTest() {
    const ctrl = testAbortRef.current;
    if (!ctrl) return;
    testAbortRef.current = null;
    ctrl.abort();
    busyRef.current = false;
    setTesting(false);
  }

  function handleCancelFetchModels() {
    const ctrl = modelsAbortRef.current;
    if (!ctrl) return;
    modelsAbortRef.current = null;
    ctrl.abort();
    busyRef.current = false;
    setFetchingModels(false);
  }

  async function handleFetchModels() {
    if (busyRef.current) return;
    busyRef.current = true;
    const activeApi = api;
    const ctrl = new AbortController();
    modelsAbortRef.current?.abort();
    modelsAbortRef.current = ctrl;
    setFetchingModels(true);
    setModelsNotice(null);
    setNotice(null);
    setConfirmClearKey(false);
    setConfirmDelete(false);
    try {
      const res = await activeApi.listAiModels(
        {
          ...(editingProfile ? { profileId: editingProfile.id } : {}),
          presetId,
          dialect: effectiveDialect,
          baseUrl: baseUrl.trim(),
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          allowLocalNetwork: Boolean(aiState?.localNetworkAllowed && allowLocalNetwork),
        },
        ctrl.signal,
      );
      if (
        !mountedRef.current ||
        apiRef.current !== activeApi ||
        modelsAbortRef.current !== ctrl ||
        ctrl.signal.aborted
      ) {
        return;
      }
      setFetchedModels(res.models);
      setModelsSort(res.sortOrder === 'popularity' ? 'popularity' : 'default');
      setModelQuery('');
      setModelPickerOpen(true);
      setModelsNotice({
        kind: 'info',
        text: tRef.current.aiModelsLoadedNotice.replace('{count}', String(res.models.length)),
      });
    } catch (err) {
      if (
        !mountedRef.current ||
        apiRef.current !== activeApi ||
        modelsAbortRef.current !== ctrl ||
        ctrl.signal.aborted ||
        isAiCancelledError(err)
      ) {
        return;
      }
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
        return;
      }
      setModelsNotice({ kind: 'error', text: formatAiError(err, tRef.current) });
    } finally {
      if (modelsAbortRef.current === ctrl) {
        modelsAbortRef.current = null;
        if (mountedRef.current && apiRef.current === activeApi && !ctrl.signal.aborted) {
          busyRef.current = false;
          setFetchingModels(false);
        }
      }
    }
  }

  async function handleClearKey() {
    if (!editingProfile || busyRef.current) return;
    busyRef.current = true;
    const activeApi = api;
    setSaving(true);
    setNotice(null);
    setModelsNotice(null);
    try {
      const res = await activeApi.clearAiProfileKey(editingProfile.id);
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      onAiStateChanged(res.state);
      const updated = res.state.profiles.find((p) => p.id === editingProfile.id);
      if (updated) loadProfileIntoForm(updated);
      setApiKeyInput('');
      setShowKey(false);
      setConfirmClearKey(false);
      setNotice({ kind: 'info', text: tRef.current.aiKeyClearedNotice });
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
        return;
      }
      setNotice({ kind: 'error', text: formatAiError(err, tRef.current) });
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) {
        busyRef.current = false;
        setSaving(false);
      }
    }
  }

  async function handleDeleteProfile() {
    if (!editingProfile || busyRef.current) return;
    busyRef.current = true;
    const activeApi = api;
    setSaving(true);
    setNotice(null);
    setModelsNotice(null);
    try {
      const res = await activeApi.deleteAiProfile(editingProfile.id);
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      onAiStateChanged(res.state);
      const next =
        res.state.profiles.find((p) => p.id === res.state.activeProfileId) ??
        res.state.profiles[0] ??
        null;
      if (next) loadProfileIntoForm(next);
      else loadNewPresetIntoForm('gemini');
      setConfirmDelete(false);
      setNotice({ kind: 'info', text: tRef.current.aiProfileDeletedNotice });
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
        return;
      }
      setNotice({ kind: 'error', text: formatAiError(err, tRef.current) });
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) {
        busyRef.current = false;
        setSaving(false);
      }
    }
  }

  const statusBadge = isEnabled
    ? {
        text: t.aiStatusEnabled,
        cls: 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/25 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/25',
      }
    : profiles.length > 0 && !activeReady
      ? {
          text: t.aiStatusNeedsSetup,
          cls: 'bg-amber-500/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300',
        }
      : {
          text: t.aiStatusDisabled,
          cls: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400',
        };

  return (
    <section
      id="ai-settings-card"
      aria-labelledby="ai-settings-heading"
      className="scroll-mt-[calc(env(safe-area-inset-top,0px)+4.25rem)] rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:scroll-mt-[calc(env(safe-area-inset-top,0px)+4.5rem)] md:p-5"
    >
      {/* Collapsed / header trigger row */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h3
              id="ai-settings-heading"
              tabIndex={-1}
              className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 outline-none dark:text-zinc-200"
            >
              <Sparkles
                className={`h-3.5 w-3.5 shrink-0 ${
                  isEnabled ? 'text-emerald-600 dark:text-emerald-400' : 'text-zinc-400'
                }`}
              />
              <span>{t.aiSettingsTitle}</span>
            </h3>
            <span
              className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold ${statusBadge.cls}`}
            >
              {statusBadge.text}
            </span>
          </div>
          {!expanded && (
            <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
              {t.aiSettingsCollapsedDesc}
            </p>
          )}
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          data-testid="ai-settings-toggle-expand"
          onClick={() => setExpanded((v) => !v)}
          className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-xl border border-zinc-200 bg-zinc-50 px-2.5 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
        >
          <span>{expanded ? t.aiCollapseBtn : t.aiConfigureBtn}</span>
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {expanded && (
        <div className="mt-4 space-y-4 border-t border-zinc-200/80 pt-4 dark:border-white/10">
          {/* Master enable switch */}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2.5 dark:border-white/10 dark:bg-zinc-950/60">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-zinc-800 dark:text-zinc-100">
                {t.aiEnableToggleLabel}
              </div>
              <div className="mt-0.5 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                {t.aiEnableToggleDesc}
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={isEnabled}
              aria-label={t.aiEnableToggleLabel}
              disabled={busy}
              onClick={() => void handleToggleEnabled()}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
                isEnabled ? 'bg-emerald-600 dark:bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-700'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                  isEnabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Profile selector chips */}
          <div>
            <div className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
              {t.aiProfilesLabel}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {profiles.map((p) => {
                const selected = !isCreatingNew && p.id === selectedId;
                const isActive = p.id === aiState?.activeProfileId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      loadProfileIntoForm(p);
                      setNotice(null);
                    }}
                    className={`inline-flex max-w-full items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                      selected
                        ? 'bg-emerald-500/15 text-emerald-800 ring-1 ring-emerald-500/35 dark:bg-emerald-400/15 dark:text-emerald-200 dark:ring-emerald-400/30'
                        : 'border border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-300 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <span className="max-w-[140px] truncate">{p.name}</span>
                    {isActive && (
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-emerald-600/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300">
                        {t.aiActiveBadge}
                      </span>
                    )}
                  </button>
                );
              })}
              {profiles.length < AI_MAX_PROFILES && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    loadNewPresetIntoForm('gemini');
                    setNotice(null);
                  }}
                  className={`inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-dashed px-2.5 py-1.5 text-xs font-medium transition disabled:opacity-50 ${
                    isCreatingNew
                      ? 'border-emerald-500 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-zinc-300 text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 dark:border-white/15 dark:text-zinc-400 dark:hover:text-zinc-200'
                  }`}
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>{t.aiAddProfileBtn}</span>
                </button>
              )}
              {editingProfile && editingProfile.id !== aiState?.activeProfileId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleSetActive(editingProfile.id)}
                  className="ml-auto whitespace-nowrap rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                >
                  {t.aiSetActiveBtn}
                </button>
              )}
            </div>
          </div>

          {/* Preset, dialect, name */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                  {t.aiPresetLabel}
                </span>
                <span className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                  {dialectLabel(effectiveDialect, t)}
                </span>
              </div>
              <select
                value={presetId}
                disabled={busy}
                onChange={(e) => handlePresetChange(e.target.value as AiProviderPresetId)}
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-base text-zinc-900 outline-none focus:border-emerald-500 disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 sm:text-xs"
              >
                {AI_PROVIDER_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block min-w-0">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                {t.aiProfileNameLabel}
              </span>
              <input
                type="text"
                maxLength={48}
                disabled={busy}
                value={name}
                placeholder={t.aiProfileNamePlaceholder}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-base text-zinc-900 outline-none placeholder:text-zinc-400 focus:border-emerald-500 disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 sm:text-xs"
              />
            </label>
          </div>

          {presetId === 'custom' && (
            <label className="block min-w-0">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                {t.aiDialectLabel}
              </span>
              <select
                value={dialect}
                disabled={busy}
                onChange={(e) => {
                  setDialect(e.target.value as AiDialect);
                  clearFetchedModels();
                }}
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-base text-zinc-900 outline-none focus:border-emerald-500 disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 sm:text-xs"
              >
                {AI_DIALECTS.map((d) => (
                  <option key={d} value={d}>
                    {dialectLabel(d, t)}
                  </option>
                ))}
              </select>
            </label>
          )}

          {/* Base URL */}
          <div>
            <label className="block">
              <span className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                {t.aiBaseUrlLabel}
              </span>
              <input
                type="url"
                inputMode="url"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={busy}
                value={baseUrl}
                placeholder={t.aiBaseUrlPlaceholder}
                onChange={(e) => handleBaseUrlChange(e.target.value)}
                className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 font-mono text-base text-zinc-900 outline-none placeholder:font-sans placeholder:text-zinc-400 focus:border-emerald-500 disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 sm:text-xs"
              />
            </label>
            {originChanged && (
              <div className="mt-1.5 flex items-start gap-1.5 rounded-xl border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-snug text-amber-800 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{t.aiOriginChangedWarn}</span>
              </div>
            )}
            {aiState?.localNetworkAllowed ? (
              <div className="mt-2 space-y-1">
                <label className="inline-flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-300">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={allowLocalNetwork}
                    onChange={(e) => {
                      setAllowLocalNetwork(e.target.checked);
                      clearFetchedModels();
                    }}
                    className="h-3.5 w-3.5 rounded border-zinc-300 text-emerald-600 focus:ring-emerald-500 dark:border-white/20 dark:bg-zinc-900"
                  />
                  <span>{t.aiAllowLocalLabel}</span>
                </label>
                {allowLocalNetwork && !aiState.localHttpSupported && (
                  <p className="text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                    {t.aiLocalHttpsOnlyHint}
                  </p>
                )}
              </div>
            ) : (
              (presetId === 'ollama' || presetId === 'custom') && (
                <p className="mt-1 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                  {t.aiLocalServerDisabledHint}
                </p>
              )
            )}
          </div>

          {/* API Key */}
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <label
                  htmlFor="ai-api-key-input"
                  className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
                >
                  {t.aiApiKeyLabel}
                </label>
                {!preset.requiresApiKey && (
                  <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                    ({t.aiApiKeyOptionalHint})
                  </span>
                )}
                {hasKeyForDraftOrigin && (
                  <span className="inline-flex items-center gap-0.5 whitespace-nowrap rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-400/15 dark:text-emerald-300">
                    <Check className="h-2.5 w-2.5" />
                    {t.aiApiKeySavedBadge}
                  </span>
                )}
              </div>
              {keyUrl && (
                <a
                  href={keyUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[11px] font-medium text-emerald-700 hover:underline dark:text-emerald-400"
                >
                  <span>{t.aiGetApiKeyLink}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>
            <div className="relative mt-1">
              <input
                id="ai-api-key-input"
                type={showKey && apiKeyInput.length > 0 ? 'text' : 'password'}
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                disabled={busy}
                value={apiKeyInput}
                placeholder={
                  hasKeyForDraftOrigin ? t.aiApiKeyPlaceholderSaved : t.aiApiKeyPlaceholderNew
                }
                onChange={(e) => {
                  const val = e.target.value;
                  setApiKeyInput(val);
                  if (!val) setShowKey(false);
                }}
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50/70 py-2 pr-9 pl-3 font-mono text-base text-zinc-900 outline-none placeholder:font-sans placeholder:text-zinc-400 focus:border-emerald-500 disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 sm:text-xs"
              />
              {apiKeyInput.length > 0 && (
                <button
                  type="button"
                  aria-pressed={showKey}
                  aria-label={showKey ? t.aiHideKeyLabel : t.aiShowKeyLabel}
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute top-1/2 right-2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-200/70 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800"
                >
                  {showKey ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              )}
            </div>
            <p className="mt-1 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
              {isStandalone ? t.aiKeyStorageNoteMobile : t.aiKeyStorageNoteServer}
            </p>
          </div>

          {/* Chat model + fetch */}
          <div>
            <label
              htmlFor="ai-chat-model-input"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
            >
              {t.aiModelLabel}
            </label>
            <div className="mt-1 flex items-center gap-2">
              <input
                ref={modelInputRef}
                id="ai-chat-model-input"
                type="text"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                maxLength={160}
                disabled={busy}
                value={model}
                placeholder={t.aiModelPlaceholder}
                onChange={(e) => setModel(e.target.value)}
                className="min-w-0 flex-1 rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 font-mono text-base text-zinc-900 outline-none placeholder:font-sans placeholder:text-zinc-400 focus:border-emerald-500 disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 sm:text-xs"
              />
              {preset.supportsModelList && (
                <button
                  type="button"
                  aria-label={fetchingModels ? t.aiCancelFetchModelsLabel : undefined}
                  disabled={fetchingModels ? false : busy || !baseUrl.trim()}
                  onClick={() =>
                    fetchingModels ? handleCancelFetchModels() : void handleFetchModels()
                  }
                  className={`inline-flex min-w-[5.25rem] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-2 text-xs font-medium transition disabled:opacity-50 ${
                    fetchingModels
                      ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 hover:bg-rose-500/15 dark:border-rose-400/30 dark:bg-rose-400/15 dark:text-rose-200'
                      : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                  }`}
                >
                  {fetchingModels ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>{t.cancel}</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.aiFetchModelsBtn}</span>
                    </>
                  )}
                </button>
              )}
            </div>
            {(fetchingModels || testing) && (
              <span role="status" aria-live="polite" className="sr-only">
                {fetchingModels ? t.aiFetchingModelsStatus : t.aiTestingStatus}
              </span>
            )}
            {modelsNotice && (modelsNotice.kind === 'error' || fetchedModels.length === 0) && (
              <p
                role={modelsNotice.kind === 'error' ? 'alert' : 'status'}
                aria-live={modelsNotice.kind === 'error' ? 'assertive' : 'polite'}
                className={`mt-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] leading-snug [overflow-wrap:anywhere] ${
                  modelsNotice.kind === 'error'
                    ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                    : 'border-zinc-200 bg-zinc-100/80 text-zinc-700 dark:border-white/10 dark:bg-zinc-800/70 dark:text-zinc-200'
                }`}
              >
                {modelsNotice.text}
              </p>
            )}
            {fetchedModels.length > 0 && (
              <div className="mt-1.5">
                {modelsNotice?.kind === 'info' && (
                  <span role="status" aria-live="polite" className="sr-only">
                    {modelsNotice.text}
                  </span>
                )}
                {modelPickerOpen ? (
                  <div className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-white/10 dark:bg-zinc-950">
                    <div className="flex items-center gap-1.5 border-b border-zinc-200/80 px-2.5 py-1.5 dark:border-white/10">
                      <Search
                        className="h-3.5 w-3.5 shrink-0 text-zinc-400"
                        aria-hidden="true"
                      />
                      <input
                        ref={modelSearchRef}
                        type="search"
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-controls={visibleModels.length > 0 ? 'ai-models-listbox' : undefined}
                        aria-label={t.aiModelsSearchPlaceholder.replace(
                          '{count}',
                          String(fetchedModels.length),
                        )}
                        disabled={busy}
                        value={modelQuery}
                        placeholder={t.aiModelsSearchPlaceholder.replace(
                          '{count}',
                          String(fetchedModels.length),
                        )}
                        onChange={(e) => setModelQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.defaultPrevented || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) {
                            return;
                          }
                          if (e.key === 'ArrowDown' && visibleModels.length > 0) {
                            e.preventDefault();
                            modelOptionRefs.current[0]?.focus();
                          } else if (e.key === 'ArrowUp' && visibleModels.length > 0) {
                            e.preventDefault();
                            modelOptionRefs.current[visibleModels.length - 1]?.focus();
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            e.stopPropagation();
                            if (modelQuery) {
                              setModelQuery('');
                            } else {
                              setModelPickerOpen(false);
                              scheduleFocus(() => modelPickerToggleRef.current);
                            }
                          }
                        }}
                        className="min-w-0 flex-1 bg-transparent text-base text-zinc-900 outline-none placeholder:text-zinc-400 disabled:opacity-60 dark:text-zinc-100 sm:text-xs [&::-webkit-search-cancel-button]:hidden"
                      />
                      {modelQuery && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setModelQuery('');
                            modelSearchRef.current?.focus();
                          }}
                          aria-label={t.mealClearSearchLabel}
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-40 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                        >
                          <X className="h-3 w-3" aria-hidden="true" />
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setModelPickerOpen(false);
                          scheduleFocus(() => modelPickerToggleRef.current);
                        }}
                        aria-label={t.aiModelsClosePickerLabel}
                        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-40 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                      >
                        <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-b border-zinc-100 bg-zinc-50/80 px-2.5 py-1 text-[10.5px] text-zinc-500 dark:border-white/5 dark:bg-zinc-900/60 dark:text-zinc-400">
                      <span className="shrink-0 whitespace-nowrap tabular-nums">
                        {filteredModels.length} / {fetchedModels.length}
                      </span>
                      <span className="truncate">
                        {modelsSort === 'popularity'
                          ? t.aiModelsSortedPopular
                          : t.aiModelsSortedDefault}
                      </span>
                    </div>
                    {visibleModels.length === 0 ? (
                      <p className="px-3 py-3 text-center text-[11px] text-zinc-500 dark:text-zinc-400">
                        {t.aiModelsNoMatch}
                      </p>
                    ) : (
                      <>
                        <div
                          id="ai-models-listbox"
                          role="listbox"
                          aria-label={t.aiModelLabel}
                          className="max-h-56 divide-y divide-zinc-100 overflow-y-auto overscroll-contain dark:divide-white/5"
                        >
                          {visibleModels.map((m, idx) => {
                            const selected = m === model;
                            return (
                              <button
                                key={m}
                                ref={(el) => {
                                  modelOptionRefs.current[idx] = el;
                                }}
                                type="button"
                                role="option"
                                tabIndex={-1}
                                aria-selected={selected}
                                disabled={busy}
                                onKeyDown={(e) => {
                                  if (e.key === 'ArrowDown') {
                                    e.preventDefault();
                                    modelOptionRefs.current[
                                      Math.min(visibleModels.length - 1, idx + 1)
                                    ]?.focus();
                                  } else if (e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    if (idx === 0) modelSearchRef.current?.focus();
                                    else modelOptionRefs.current[idx - 1]?.focus();
                                  } else if (e.key === 'Home') {
                                    e.preventDefault();
                                    modelOptionRefs.current[0]?.focus();
                                  } else if (e.key === 'End') {
                                    e.preventDefault();
                                    modelOptionRefs.current[visibleModels.length - 1]?.focus();
                                  } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    e.stopPropagation();
                                    setModelPickerOpen(false);
                                    scheduleFocus(() => modelPickerToggleRef.current);
                                  }
                                }}
                                onClick={() => {
                                  setModel(m);
                                  setModelQuery('');
                                  setModelPickerOpen(false);
                                  scheduleFocus(() => modelInputRef.current);
                                }}
                                className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left font-mono text-xs transition outline-none focus:bg-emerald-500/15 disabled:opacity-60 ${
                                  selected
                                    ? 'bg-emerald-500/12 font-semibold text-emerald-800 dark:bg-emerald-400/15 dark:text-emerald-200'
                                    : 'text-zinc-800 hover:bg-zinc-100/80 dark:text-zinc-200 dark:hover:bg-zinc-800/70'
                                }`}
                              >
                                <span className="min-w-0 truncate">{m}</span>
                                {selected && (
                                  <Check
                                    className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                                    aria-hidden="true"
                                  />
                                )}
                              </button>
                            );
                          })}
                        </div>
                        {filteredModels.length > MAX_RENDERED_MODELS && (
                          <p className="border-t border-zinc-100 bg-zinc-50/70 px-3 py-1.5 text-center text-[10.5px] text-zinc-500 dark:border-white/5 dark:bg-zinc-900/50 dark:text-zinc-400">
                            {t.aiModelsRefineHint
                              .replace('{shown}', String(MAX_RENDERED_MODELS))
                              .replace('{total}', String(filteredModels.length))}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <button
                    ref={modelPickerToggleRef}
                    type="button"
                    aria-expanded={false}
                    disabled={busy}
                    onClick={() => {
                      setModelPickerOpen(true);
                      scheduleFocus(() => modelSearchRef.current);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Search className="h-3 w-3 text-zinc-500 dark:text-zinc-400" aria-hidden="true" />
                    <span>
                      {t.aiModelsOpenPickerBtn.replace('{count}', String(fetchedModels.length))}
                    </span>
                    <ChevronDown className="h-3 w-3 text-zinc-400" aria-hidden="true" />
                  </button>
                )}
              </div>
            )}
            <p className="mt-1 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
              {t.aiModelSingleHint}
            </p>
          </div>

          {/* Thinking level */}
          <div>
            <label
              htmlFor="ai-reasoning-effort-select"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
            >
              {t.aiReasoningLabel}
            </label>
            <select
              id="ai-reasoning-effort-select"
              value={reasoningEffort}
              disabled={busy}
              onChange={(e) => {
                if (isAiReasoningEffort(e.target.value)) setReasoningEffort(e.target.value);
              }}
              className="mt-1 w-full rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-base text-zinc-900 outline-none focus:border-emerald-500 disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950/70 dark:text-zinc-100 sm:text-xs"
            >
              {AI_REASONING_EFFORTS.map((level) => (
                <option key={level} value={level}>
                  {level === 'auto'
                    ? t.aiReasoningAuto
                    : level === 'none'
                      ? t.aiReasoningNone
                      : level === 'low'
                        ? t.aiReasoningLow
                        : level === 'medium'
                          ? t.aiReasoningMedium
                          : t.aiReasoningHigh}
                </option>
              ))}
            </select>
            <p className="mt-1 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
              {t.aiReasoningHint}
            </p>
          </div>

          {/* Explicit per-origin consent */}
          <label className="flex items-start gap-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs leading-relaxed text-zinc-700 dark:border-white/10 dark:bg-zinc-950/60 dark:text-zinc-200">
            <input
              type="checkbox"
              disabled={busy}
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              data-testid="ai-consent-checkbox"
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-zinc-300 text-emerald-600 focus:ring-emerald-500 dark:border-white/20 dark:bg-zinc-900"
            />
            <span className="min-w-0 break-words">
              <ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              {t.aiConsentLabel.replace('{host}', draftHost || '—')}{' '}
              <a
                href={PRIVACY_POLICY_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="font-medium text-emerald-700 underline underline-offset-2 hover:text-emerald-600 dark:text-emerald-400"
              >
                {t.aiPrivacyLink}
              </a>
            </span>
          </label>

          {/* Notice */}
          {notice && (
            <div
              role={notice.kind === 'error' ? 'alert' : 'status'}
              aria-live={notice.kind === 'error' ? 'assertive' : 'polite'}
              className={`rounded-xl border px-3 py-2 text-xs leading-relaxed [overflow-wrap:anywhere] ${
                notice.kind === 'error'
                  ? 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                  : notice.kind === 'success'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                    : 'border-zinc-200 bg-zinc-100/80 text-zinc-700 dark:border-white/10 dark:bg-zinc-800/70 dark:text-zinc-200'
              }`}
            >
              {notice.text}
            </div>
          )}

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy || !aiState || !baseUrl.trim() || !model.trim()}
              onClick={() => void handleSave(false)}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-600 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
            >
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{t.aiSaveBtn}</span>
            </button>

            {!isEnabled && consentChecked && (
              <button
                type="button"
                disabled={busy || !aiState || !baseUrl.trim() || !model.trim()}
                onClick={() => void handleSave(true)}
                className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-emerald-600/35 bg-emerald-500/12 px-3 py-2 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-500/20 disabled:opacity-50 dark:border-emerald-400/30 dark:bg-emerald-400/15 dark:text-emerald-200"
              >
                {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{t.aiSaveAndEnableBtn}</span>
              </button>
            )}

            <button
              type="button"
              aria-label={testing ? t.aiCancelTestLabel : undefined}
              disabled={testing ? false : busy || !baseUrl.trim() || !model.trim()}
              onClick={() => (testing ? handleCancelTest() : void handleTest())}
              className={`inline-flex min-w-[5rem] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl border px-3 py-2 text-xs font-medium transition disabled:opacity-50 ${
                testing
                  ? 'border-rose-500/35 bg-rose-500/10 text-rose-700 hover:bg-rose-500/15 dark:border-rose-400/30 dark:bg-rose-400/15 dark:text-rose-200'
                  : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
              }`}
            >
              {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>{testing ? t.cancel : t.aiTestBtn}</span>
            </button>

            {editingProfile?.hasApiKey &&
              (confirmClearKey ? (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-900 dark:text-amber-200">
                  <span>{t.aiClearKeyConfirm}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleClearKey()}
                    className="font-semibold text-rose-700 hover:underline dark:text-rose-300"
                  >
                    {t.aiClearKeyConfirmBtn}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmClearKey(false)}
                    className="text-zinc-600 hover:underline dark:text-zinc-300"
                  >
                    {t.cancel}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmClearKey(true);
                    setConfirmDelete(false);
                  }}
                  className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs font-medium text-zinc-700 hover:border-amber-500/40 hover:text-amber-700 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>{t.aiClearKeyBtn}</span>
                </button>
              ))}

            {editingProfile &&
              (confirmDelete ? (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-900 dark:text-rose-200">
                  <span>{t.aiDeleteProfileConfirm}</span>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDeleteProfile()}
                    className="font-semibold text-rose-700 hover:underline dark:text-rose-300"
                  >
                    {t.aiDeleteProfileConfirmBtn}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirmDelete(false)}
                    className="text-zinc-600 hover:underline dark:text-zinc-300"
                  >
                    {t.cancel}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmDelete(true);
                    setConfirmClearKey(false);
                  }}
                  className="ml-auto inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-500/15 disabled:opacity-50 dark:text-rose-300"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{t.aiDeleteProfileBtn}</span>
                </button>
              ))}
          </div>
        </div>
      )}
    </section>
  );
}
