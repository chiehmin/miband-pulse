import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, Loader2, X } from 'lucide-react';
import {
  collectAnalyticsSnapshot,
  isAnalyticsEnabled,
  trackHeartbeat,
  trackSyncFailure,
} from './lib/analytics';
import { ApiAuthError, pingServer, PulseApiClient } from './lib/api';
import {
  cancelAllAiChats,
  claimAiStateVersion,
  commitAiStateVersion,
  resetAiChatForApi,
} from './lib/ai/chatController';
import { isNightlyVersion } from './lib/appUpdate';
import {
  clearSession,
  loadSession,
  resolveInitialLang,
  type SavedSession,
  saveLang,
  saveSession,
} from './lib/connection';
import { IS_DEMO_MODE } from './lib/demoMode';
import { CAN_SHOW_STORE_UI_BUILD } from './lib/distribution';
import {
  copy,
  ensureLocaleLoaded,
  getLanguageMeta,
  isLocaleLoaded,
  type Lang,
  LocaleContext,
} from './lib/i18n';
import {
  enterSamplePreview,
  exitSamplePreview,
  getLocalApiAdapter,
  IS_MOBILE_BUILD,
  isSamplePreviewActive,
  isStandaloneMobile,
  type MobileSyncState,
} from './lib/localAdapter';
import { applyTheme, resolveInitialTheme, subscribeSystemTheme, type Theme } from './lib/theme';
import {
  buildStoreReviewPromptSnapshot,
  maybeRequestStoreReview,
  recordStoreReviewActiveDay,
} from './lib/storeReview';
import {
  type AiStateResponse,
  type AuthUser,
  type FamilyMemberSummary,
  isAiProfileReady,
  resolveActiveVisionTarget,
} from './lib/types';
import { AppHeader, type AppTab } from './components/layout/AppHeader';
import { MobileBottomNav } from './components/layout/MobileBottomNav';
import { StatusBanners } from './components/layout/StatusBanners';
import { ErrorBoundary, OverlayDialogFrame } from './components/ErrorBoundary';
import type { BeforeInstallPromptEvent } from './components/InstallBanner';
import { PullToRefresh } from './components/PullToRefresh';
import { TodayView } from './components/TodayView';
import { useAppUpdate } from './hooks/useAppUpdate';
import { useDashboardData } from './hooks/useDashboardData';
import { useKeyboardOpen } from './hooks/useKeyboardOpen';
import { useMealsData } from './hooks/useMealsData';
import { useSyncPolling } from './hooks/useSyncPolling';

const TrendsView = lazy(() =>
  import('./components/TrendsView').then((m) => ({ default: m.TrendsView })),
);
const ActivityView = lazy(() =>
  import('./components/ActivityView').then((m) => ({ default: m.ActivityView })),
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView })),
);
const AiAssistantModal = lazy(() =>
  import('./components/ai/AiAssistantModal').then((m) => ({ default: m.AiAssistantModal })),
);
const UnlockScreen = IS_MOBILE_BUILD
  ? null
  : lazy(() => import('./components/UnlockScreen').then((m) => ({ default: m.UnlockScreen })));

function resolveInitialTab(): AppTab {
  const param = new URLSearchParams(window.location.search).get('tab');
  return param === 'today' || param === 'trends' || param === 'activity' || param === 'settings'
    ? param
    : 'today';
}

export function App() {
  const standalone = isStandaloneMobile();
  const [lang, setLang] = useState<Lang>(resolveInitialLang);
  const [localeTick, setLocaleTick] = useState(0);
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);
  // Pre-populate open session synchronously in standalone mobile mode (no cold-boot flash)
  const [booting, setBooting] = useState(() => !standalone);
  const [session, setSession] = useState<SavedSession | null>(() =>
    standalone ? { token: '', authRequired: false, user: null } : null,
  );
  const [hasPasswordAuth, setHasPasswordAuth] = useState(!standalone);
  const [multiUser, setMultiUser] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [familyUsers, setFamilyUsers] = useState<FamilyMemberSummary[]>([]);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const [tab, setTab] = useState<AppTab>(resolveInitialTab);
  const [syncing, setSyncing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [mobileSyncState, setMobileSyncState] = useState<MobileSyncState>(
    () => getLocalApiAdapter()?.getSyncState?.() ?? { syncing: false, phase: null, days: null },
  );
  const [deferredInstallPrompt, setDeferredInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [samplePreview, setSamplePreview] = useState(false);
  const [samplePreviewNonce, setSamplePreviewNonce] = useState(0);
  const [aiStateEntry, setAiStateEntry] = useState<{
    api: PulseApiClient;
    state: AiStateResponse;
  } | null>(null);
  const [aiStateLoading, setAiStateLoading] = useState(false);
  const [aiStateErrorEntry, setAiStateErrorEntry] = useState<{
    api: PulseApiClient;
    message: string;
  } | null>(null);
  const [aiStateRetryNonce, setAiStateRetryNonce] = useState(0);
  const [aiModalOpen, setAiModalOpen] = useState(false);
  const [aiSettingsExpandNonce, setAiSettingsExpandNonce] = useState(0);

  const metaReqIdRef = useRef(0);
  const switchingUserRef = useRef(false);
  const initialDashLoadedRef = useRef(false);
  const currentUserRef = useRef(currentUser);
  currentUserRef.current = currentUser;
  const multiUserRef = useRef(multiUser);
  multiUserRef.current = multiUser;
  const langRef = useRef(lang);
  langRef.current = lang;
  const themeRef = useRef(theme);
  themeRef.current = theme;
  const isAnySyncingRef = useRef(false);
  const mobileSyncStateRef = useRef(mobileSyncState);
  mobileSyncStateRef.current = mobileSyncState;
  const allowBusyFallbackRef = useRef(false);

  const api = useMemo(
    () => (session ? new PulseApiClient(session.token) : null),
    [session, samplePreviewNonce],
  );
  const apiRef = useRef<PulseApiClient | null>(null);
  apiRef.current = api;

  useEffect(() => {
    return () => {
      api?.revokeCachedMealPhotos();
      resetAiChatForApi(api);
    };
  }, [api]);

  useEffect(() => {
    return () => {
      cancelAllAiChats();
    };
  }, []);

  useEffect(() => {
    setAiModalOpen(false);
    setAiSettingsExpandNonce(0);
    setAiStateErrorEntry(null);
  }, [api]);

  useEffect(() => {
    if (tab !== 'settings') {
      setAiSettingsExpandNonce(0);
    }
  }, [tab]);

  useEffect(() => {
    if (!api) {
      setAiStateLoading(false);
      return;
    }
    if (IS_DEMO_MODE || samplePreview) {
      setAiStateLoading(false);
      setAiStateErrorEntry(null);
      setAiStateEntry({
        api,
        state: {
          enabled: false,
          activeProfileId: null,
          profiles: [],
          supported: false,
          localNetworkAllowed: false,
          localHttpSupported: false,
        },
      });
      commitAiStateVersion(api);
      return;
    }
    const ctrl = new AbortController();
    const loadSeq = claimAiStateVersion(api);
    let active = true;
    setAiStateLoading(true);
    setAiStateErrorEntry(null);
    void api
      .getAiState(ctrl.signal)
      .then((state) => {
        if (!active || apiRef.current !== api) return;
        if (!commitAiStateVersion(api, loadSeq)) return;
        setAiStateEntry({ api, state });
        setAiStateErrorEntry(null);
      })
      .catch((err) => {
        if (!active || apiRef.current !== api || ctrl.signal.aborted) return;
        if (err instanceof ApiAuthError) {
          handleSessionExpiredRef.current();
          return;
        }
        setAiStateErrorEntry({
          api,
          message: err instanceof Error && err.message ? err.message : 'Failed to load AI settings.',
        });
      })
      .finally(() => {
        if (active && apiRef.current === api) setAiStateLoading(false);
      });
    return () => {
      active = false;
      ctrl.abort();
    };
  }, [api, samplePreview, aiStateRetryNonce]);

  const keyboardOpen = useKeyboardOpen();
  const {
    updateCheck,
    updateBannerDismissed,
    handleUpdateChecked,
    handleDismissUpdateBanner,
  } = useAppUpdate();

  const clearInstallPrompt = useCallback(() => setDeferredInstallPrompt(null), []);

  const langReqIdRef = useRef(0);
  const handleSetLang = useCallback((next: Lang) => {
    const reqId = ++langReqIdRef.current;
    if (isLocaleLoaded(next)) {
      saveLang(next);
      setLang(next);
      return;
    }
    void ensureLocaleLoaded(next)
      .then(() => {
        if (reqId !== langReqIdRef.current) return;
        saveLang(next);
        setLang(next);
        setLocaleTick((n) => n + 1);
      })
      .catch(() => {
        // Stay on currently loaded locale if the target locale chunk fails to load offline.
      });
  }, []);

  useEffect(() => {
    if (isLocaleLoaded(lang)) return;
    let active = true;
    void ensureLocaleLoaded(lang)
      .then(() => {
        if (active) setLocaleTick((n) => n + 1);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [lang]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      applyTheme(next, true);
      return next;
    });
  }, []);

  const prevLangRef = useRef<Lang>(lang);
  useEffect(() => {
    document.documentElement.lang = getLanguageMeta(lang).htmlLang;
    if (prevLangRef.current !== lang) {
      prevLangRef.current = lang;
      if (IS_DEMO_MODE || isSamplePreviewActive()) {
        notifyMealsMutatedRef.current();
      }
    }
  }, [lang]);

  useEffect(() => {
    applyTheme(theme, false);
    return subscribeSystemTheme(setTheme);
  }, []);

  // Capture `beforeinstallprompt` early on mount so it isn't missed while UnlockScreen is visible
  useEffect(() => {
    if (IS_MOBILE_BUILD || IS_DEMO_MODE || isStandaloneMobile()) return;
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setDeferredInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  // Boot: probe same-origin backend and verify saved token if auth is enabled
  useEffect(() => {
    if (IS_MOBILE_BUILD || isStandaloneMobile()) return;
    let active = true;
    (async () => {
      const saved = loadSession();
      try {
        const ping = await pingServer(saved?.token ?? '');
        if (!active) return;
        setHasPasswordAuth(ping.hasPasswordAuth);
        setMultiUser(ping.multiUser);
        if (!ping.authRequired) {
          const openSession: SavedSession = {
            token: ping.authenticated && saved?.token ? saved.token : '',
            authRequired: false,
            user: ping.user,
          };
          saveSession(openSession);
          setSession(openSession);
          setCurrentUser(ping.user);
        } else if (ping.authenticated && saved) {
          const restored: SavedSession = {
            token: saved.token,
            authRequired: true,
            user: ping.user,
          };
          saveSession(restored);
          setSession(restored);
          setCurrentUser(ping.user);
        } else if (saved?.token) {
          clearSession();
          setUnlockError(copy[langRef.current].sessionExpiredError);
        }
      } catch {
        if (!active) return;
        setUnlockError(copy[langRef.current].serverUnreachableError);
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const resetDashboardRef = useRef<() => void>(() => {});
  const resetMealsRef = useRef<() => void>(() => {});
  const notifyMealsMutatedRef = useRef<() => void>(() => {});
  const handleSessionExpiredRef = useRef<() => void>(() => {});

  const resetSession = useCallback((opts: { expired: boolean; resetTab?: boolean }) => {
    metaReqIdRef.current++;
    apiRef.current?.revokeCachedMealPhotos();
    cancelAllAiChats();
    resetAiChatForApi(apiRef.current);
    setAiModalOpen(false);
    setAiStateEntry(null);
    setAiStateErrorEntry(null);
    resetDashboardRef.current();
    resetMealsRef.current();
    clearSession();
    setUnlockError(opts.expired ? copy[langRef.current].sessionExpiredError : null);
    setActionError(null);
    setSwitcherOpen(false);
    setSyncing(false);
    setSession(null);
    setCurrentUser(null);
    setFamilyUsers([]);
    if (opts.resetTab) {
      setTab('today');
    }
  }, []);

  const handleSessionExpired = useCallback(
    () => resetSession({ expired: true }),
    [resetSession],
  );
  handleSessionExpiredRef.current = handleSessionExpired;

  const handleLock = useCallback(
    () => resetSession({ expired: false, resetTab: true }),
    [resetSession],
  );

  const handleEnterSamplePreview = useCallback(() => {
    void enterSamplePreview().then((entered) => {
      if (!entered) return;
      apiRef.current?.revokeCachedMealPhotos();
      cancelAllAiChats();
      resetAiChatForApi(apiRef.current);
      setAiModalOpen(false);
      resetDashboardRef.current();
      resetMealsRef.current();
      setActionError(null);
      setSyncing(false);
      setSamplePreview(true);
      setSamplePreviewNonce((n) => n + 1);
    });
  }, []);

  const handleExitSamplePreview = useCallback(() => {
    if (!exitSamplePreview()) return;
    apiRef.current?.revokeCachedMealPhotos();
    cancelAllAiChats();
    resetAiChatForApi(apiRef.current);
    setAiModalOpen(false);
    resetDashboardRef.current();
    resetMealsRef.current();
    setActionError(null);
    setSyncing(false);
    setSamplePreview(false);
    setSamplePreviewNonce((n) => n + 1);
  }, []);

  const dashboard = useDashboardData({
    api,
    langRef,
    onSessionExpired: handleSessionExpired,
    onError: setActionError,
  });
  resetDashboardRef.current = dashboard.resetDashboardState;

  const {
    todayDate,
    selectedDate,
    dayData,
    setDayData,
    trends,
    trendDays,
    setTrendDays,
    loading,
    initialPending: dashboardInitialPending,
    trendsLoading,
    dayDataRef,
    trendsRef,
    selectedDateRef,
    todayDateRef,
    trendDaysRef,
    dayZones,
    invalidateCaches,
    abortInFlight,
    loadDashboard,
    loadTrends,
    handleSelectDate,
    handleShiftDate,
    handleGoToday,
  } = dashboard;

  const activeMealDate = selectedDate || dayData?.date || todayDate;
  const {
    meals,
    summary: mealsSummary,
    loading: mealsLoading,
    error: mealsError,
    mealDates,
    mealsRevision,
    ensureMealMonth,
    notifyMealsMutated,
    resetMealsState,
  } = useMealsData({
    api,
    activeDate: activeMealDate,
    onSessionExpired: handleSessionExpired,
  });
  resetMealsRef.current = resetMealsState;
  notifyMealsMutatedRef.current = () => notifyMealsMutated();

  // Quietly send cookieless Umami heartbeats (install / daily / monthly, opt-out in Settings).
  const sendHeartbeat = useCallback(() => {
    if (!api || !session) return;
    const phase = mobileSyncStateRef.current.phase;
    const allowBusyReturningFallback =
      allowBusyFallbackRef.current && phase !== 'quick' && phase !== 'backfill';
    void trackHeartbeat({
      lang: langRef.current,
      theme: themeRef.current,
      token: session.token,
      getSnapshot: () =>
        collectAnalyticsSnapshot(api, {
          isSyncingLocally: isAnySyncingRef.current,
          cachedToday:
            !selectedDateRef.current || selectedDateRef.current === todayDateRef.current
              ? dayDataRef.current
              : null,
          cachedTrends: trendsRef.current,
          allowBusyReturningFallback,
        }),
    });
  }, [api, session, dayDataRef, selectedDateRef, todayDateRef, trendsRef]);

  useEffect(() => {
    if (!api || !session) return;
    allowBusyFallbackRef.current = false;
    const bootTimer = window.setTimeout(sendHeartbeat, 2000);
    const graceTimer = window.setTimeout(() => {
      allowBusyFallbackRef.current = true;
      sendHeartbeat();
    }, 12_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      allowBusyFallbackRef.current = false;
      window.clearTimeout(bootTimer);
      window.clearTimeout(graceTimer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [api, session, sendHeartbeat]);

  const refreshFamilyMeta = useCallback(
    async (forceAccountFetch = false) => {
      const activeApi = api;
      if (
        IS_MOBILE_BUILD ||
        !activeApi ||
        !session ||
        isStandaloneMobile() ||
        apiRef.current !== activeApi
      ) {
        return;
      }
      const reqId = ++metaReqIdRef.current;
      try {
        let activeUser = currentUserRef.current;
        if (forceAccountFetch || !activeUser) {
          const acc = await activeApi.getAccount();
          if (reqId !== metaReqIdRef.current || apiRef.current !== activeApi) return;
          activeUser = acc.user;
          setCurrentUser(acc.user);
          if (acc.user.hasPassword) setHasPasswordAuth(true);
        }
        const canListUsers = activeUser?.role === 'admin' || !session.authRequired;
        if (canListUsers && (multiUserRef.current || forceAccountFetch || !session.authRequired)) {
          const list = await activeApi.listUsers();
          if (reqId !== metaReqIdRef.current || apiRef.current !== activeApi) return;
          setFamilyUsers(list.users);
          setMultiUser(list.users.length > 1);
          if (list.users.some((u) => u.hasPassword)) {
            setHasPasswordAuth(true);
          }
        } else if (!canListUsers) {
          setFamilyUsers([]);
        }
      } catch {
        // ignore meta errors (dashboard handlers deal with 401)
      }
    },
    [api, session],
  );

  const trendsFetchedForApiRef = useRef<PulseApiClient | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  useEffect(() => {
    setSyncing(false);
    if (!api) return;
    let active = true;
    initialDashLoadedRef.current = false;
    trendsFetchedForApiRef.current = null;
    void loadDashboard(undefined, { bypassCache: true }).finally(() => {
      if (!active) return;
      initialDashLoadedRef.current = true;
      if (trendsFetchedForApiRef.current !== api) {
        trendsFetchedForApiRef.current = api;
        void loadTrends(trendDaysRef.current);
      }
    });
    void refreshFamilyMeta();
    return () => {
      active = false;
      abortInFlight();
    };
  }, [api, abortInFlight, loadDashboard, loadTrends, refreshFamilyMeta, trendDaysRef]);

  // Reload trends when the user changes `trendDays` (or on direct ?tab=trends / ?tab=activity boot)
  // without re-triggering or aborting in-flight fetches on unrelated tab switches.
  useEffect(() => {
    if (!api) return;
    if (
      initialDashLoadedRef.current ||
      tabRef.current === 'trends' ||
      tabRef.current === 'activity'
    ) {
      trendsFetchedForApiRef.current = api;
      void loadTrends(trendDays);
    }
  }, [api, loadTrends, trendDays]);

  // If the user switches to Trends/Activity while initial Today dashboard is still loading,
  // kick off the initial trends fetch immediately once.
  useEffect(() => {
    if (!api) return;
    if ((tab === 'trends' || tab === 'activity') && trendsFetchedForApiRef.current !== api) {
      trendsFetchedForApiRef.current = api;
      void loadTrends(trendDaysRef.current);
    }
  }, [api, loadTrends, tab, trendDaysRef]);

  useSyncPolling({
    api,
    hasSession: Boolean(session),
    dayData,
    dayDataRef,
    selectedDateRef,
    todayDateRef,
    trendDaysRef,
    setDayData,
    setMobileSyncState,
    invalidateCaches,
    loadDashboard,
    loadTrends,
    onSessionExpired: handleSessionExpired,
  });

  const isAnySyncing = syncing || mobileSyncState.syncing;
  const effectiveSyncing = isAnySyncing || Boolean(dayData?.syncing);
  isAnySyncingRef.current = effectiveSyncing;

  const prevHeartbeatSignalRef = useRef({
    api: null as PulseApiClient | null,
    connected: false,
    syncing: false,
    lastSyncAt: null as number | null,
  });

  useEffect(() => {
    if (!api || !session) {
      prevHeartbeatSignalRef.current = { api: null, connected: false, syncing: false, lastSyncAt: null };
      return;
    }
    if (prevHeartbeatSignalRef.current.api !== api) {
      prevHeartbeatSignalRef.current = { api, connected: false, syncing: false, lastSyncAt: null };
    }
    if (!dayData) return;
    const connected = Boolean(dayData.miConnected);
    const lastSyncAt = dayData.syncStatus?.lastSyncAt ?? null;
    const prev = prevHeartbeatSignalRef.current;
    prevHeartbeatSignalRef.current = { api, connected, syncing: effectiveSyncing, lastSyncAt };

    const becameConnectedAndIdle = !prev.connected && connected && !effectiveSyncing;
    if (prev.connected && !connected) {
      resetAiChatForApi(api);
    }
    const finishedSyncing = prev.syncing && !effectiveSyncing && connected;
    const completedFirstSync = prev.lastSyncAt === null && lastSyncAt !== null && connected;
    if (becameConnectedAndIdle || finishedSyncing || completedFirstSync) {
      sendHeartbeat();
    }
  }, [api, session, dayData, effectiveSyncing, sendHeartbeat]);

  // Track active calendar days on native store builds and quietly trigger the official
  // OS rating prompt during calm, healthy, established sessions (zero custom pre-gating).
  useEffect(() => {
    if (!CAN_SHOW_STORE_UI_BUILD || !session || samplePreview) return;
    recordStoreReviewActiveDay();
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        recordStoreReviewActiveDay();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [session, samplePreview]);

  useEffect(() => {
    if (!CAN_SHOW_STORE_UI_BUILD || !session || samplePreview) return;
    if (tab !== 'today' && tab !== 'trends') return;
    if (!dayData || effectiveSyncing || Boolean(actionError)) return;
    const timer = window.setTimeout(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      const hasOpenDialog =
        typeof document !== 'undefined' && Boolean(document.querySelector('[role="dialog"]'));
      const snapshot = buildStoreReviewPromptSnapshot({
        dayData,
        syncing: effectiveSyncing,
        hasActionError: Boolean(actionError),
        samplePreview,
        hasOpenDialog,
      });
      void maybeRequestStoreReview(snapshot);
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [session, samplePreview, tab, dayData, effectiveSyncing, actionError]);

  // Handle native hardware back button (Android): return to Today tab before exiting
  useEffect(() => {
    function onNativeBack(e: Event) {
      if (e.defaultPrevented) return;
      if (tab !== 'today') {
        e.preventDefault();
        setTab('today');
        window.scrollTo({ top: 0 });
      }
    }
    window.addEventListener('miband-pulse:back', onNativeBack);
    return () => window.removeEventListener('miband-pulse:back', onNativeBack);
  }, [tab]);

  const handleSelectTab = useCallback(
    (next: AppTab) => {
      if (next === tab) {
        window.scrollTo({ top: 0, behavior: 'smooth' });
        return;
      }
      setTab(next);
      window.scrollTo({ top: 0 });
    },
    [tab],
  );

  async function handleSyncNow() {
    const activeApi = apiRef.current;
    if (!activeApi) return;
    setActionError(null);
    setSyncing(true);
    try {
      await activeApi.syncNow(7);
      if (apiRef.current !== activeApi) return;
      if (!isStandaloneMobile()) {
        invalidateCaches();
        const curSelected = selectedDateRef.current;
        const curToday = todayDateRef.current;
        await Promise.all([
          loadDashboard(curSelected && curSelected !== curToday ? curSelected : undefined, {
            bypassCache: true,
          }),
          loadTrends(trendDaysRef.current, { bypassCache: true }),
        ]);
      }
    } catch (err) {
      if (apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        handleSessionExpired();
        return;
      }
      const errMsg = err instanceof Error ? err.message : String(err ?? 'Sync failed');
      setActionError(`${copy[langRef.current].syncFailedPrefix}${errMsg}`);
      if (!IS_DEMO_MODE && isAnalyticsEnabled()) {
        const failedStatus = {
          lastSyncAt: dayDataRef.current?.syncStatus?.lastSyncAt ?? null,
          lastSyncStatus: 'error' as const,
          lastSyncError: errMsg,
          lastCounts: null,
        };
        void activeApi
          .getMiStatus()
          .then((status) => {
            if (apiRef.current !== activeApi) return;
            return trackSyncFailure(failedStatus, status.region);
          })
          .catch(() => {
            if (apiRef.current !== activeApi) return;
            return trackSyncFailure(failedStatus, null);
          });
      }
    } finally {
      if (apiRef.current === activeApi) {
        setSyncing(false);
      }
    }
  }

  async function handlePullRefresh() {
    if (!apiRef.current) return;
    if (!isStandaloneMobile()) {
      notifyMealsMutated();
    }
    if (dayDataRef.current?.miConnected) {
      await handleSyncNow();
      return;
    }
    const curSelected = selectedDateRef.current;
    const curToday = todayDateRef.current;
    invalidateCaches();
    await Promise.all([
      loadDashboard(curSelected && curSelected !== curToday ? curSelected : undefined, {
        bypassCache: true,
      }),
      loadTrends(trendDaysRef.current, { bypassCache: true }),
    ]);
  }

  function handleUnlocked(
    nextSession: SavedSession,
    meta?: { hasPasswordAuth?: boolean; multiUser?: boolean },
  ) {
    saveSession(nextSession);
    setUnlockError(null);
    if (meta?.hasPasswordAuth !== undefined) {
      setHasPasswordAuth(meta.hasPasswordAuth);
    }
    if (meta?.multiUser !== undefined) {
      setMultiUser(meta.multiUser);
    }
    setCurrentUser(nextSession.user ?? null);
    setSession(nextSession);
  }

  async function handleSwitchUser(userId: string) {
    const activeApi = api;
    if (
      !activeApi ||
      !session ||
      session.authRequired ||
      switchingUserRef.current ||
      apiRef.current !== activeApi
    ) {
      return;
    }
    if (userId === currentUser?.id) {
      setSwitcherOpen(false);
      return;
    }
    switchingUserRef.current = true;
    setSwitcherOpen(false);
    try {
      const switched = await activeApi.switchUser(userId);
      if (apiRef.current !== activeApi) return;
      metaReqIdRef.current++;
      apiRef.current?.revokeCachedMealPhotos();
      cancelAllAiChats();
      resetAiChatForApi(apiRef.current);
      setAiModalOpen(false);
      setAiStateEntry(null);
      setAiStateErrorEntry(null);
      dashboard.resetDashboardState();
      resetMealsRef.current();
      const nextSession: SavedSession = {
        token: switched.token,
        authRequired: false,
        user: switched.user,
      };
      saveSession(nextSession);
      setSyncing(false);
      setActionError(null);
      setCurrentUser(switched.user);
      setSession(nextSession);
    } catch (err) {
      if (apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        handleSessionExpired();
        return;
      }
      setActionError(
        err instanceof Error ? err.message : copy[langRef.current].serverUnreachableError,
      );
    } finally {
      switchingUserRef.current = false;
    }
  }

  function handleSessionTokenChanged(
    newToken: string,
    updatedUser?: AuthUser,
    sourceApi?: PulseApiClient,
  ) {
    if (!session) return;
    if (sourceApi && apiRef.current !== sourceApi) return;
    const nextSession: SavedSession = {
      token: newToken,
      authRequired: true,
      user: updatedUser ?? currentUser,
    };
    saveSession(nextSession);
    setHasPasswordAuth(true);
    if (updatedUser) setCurrentUser(updatedUser);
    setSession(nextSession);
  }

  const handleAiStateChanged = useCallback(
    (next: AiStateResponse, sourceApi?: PulseApiClient, mutationSeq?: number) => {
      const activeApi = apiRef.current;
      if (!activeApi) return;
      if (sourceApi && activeApi !== sourceApi) return;
      if (!commitAiStateVersion(activeApi, mutationSeq)) return;
      setAiStateEntry({ api: activeApi, state: next });
      setAiStateErrorEntry(null);
      if (!next.enabled) setAiModalOpen(false);
    },
    [],
  );

  const handleRetryAiState = useCallback(() => {
    setAiStateRetryNonce((n) => n + 1);
  }, []);

  const handleAiExpandHandled = useCallback(() => {
    setAiSettingsExpandNonce(0);
  }, []);

  const handleCloseAiModal = useCallback(() => {
    setAiModalOpen(false);
  }, []);

  const handleOpenSettingsFromAi = useCallback(() => {
    setAiModalOpen(false);
    setAiSettingsExpandNonce(0);
    setTab('settings');
    window.scrollTo({ top: 0 });
  }, []);

  const handleOpenAiSettings = useCallback(() => {
    setAiModalOpen(false);
    setAiSettingsExpandNonce((n) => n + 1);
    setTab('settings');
  }, []);

  const buildEnvVersion =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_APP_VERSION
      ? String(import.meta.env.VITE_APP_VERSION).trim()
      : '';
  const isNightlyDemo = IS_DEMO_MODE && isNightlyVersion(buildEnvVersion);
  const activeCopy = useMemo(() => copy[lang], [lang, localeTick]);

  if (booting) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-zinc-100 text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">
        <div className="flex h-11 w-11 animate-pulse items-center justify-center rounded-2xl bg-emerald-500/15 ring-1 ring-emerald-500/30 dark:ring-emerald-400/30">
          <Activity className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
        </div>
        <span className="text-xs font-medium tracking-wide">MiBand Pulse</span>
      </div>
    );
  }

  if (!session || !api) {
    if (!UnlockScreen) return null;
    return (
      <LocaleContext.Provider value={activeCopy}>
        <Suspense
          fallback={
            <div className="flex min-h-screen items-center justify-center bg-zinc-100 text-sm text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">
              MiBand Pulse...
            </div>
          }
        >
          <UnlockScreen
            lang={lang}
            theme={theme}
            hasPasswordAuth={hasPasswordAuth}
            multiUser={multiUser}
            initialError={unlockError}
            onUnlocked={handleUnlocked}
            onChangeLang={handleSetLang}
            onToggleTheme={handleToggleTheme}
          />
        </Suspense>
      </LocaleContext.Provider>
    );
  }

  const aiState = api && aiStateEntry && aiStateEntry.api === api ? aiStateEntry.state : null;
  const aiStateError =
    api && aiStateErrorEntry && aiStateErrorEntry.api === api
      ? aiStateErrorEntry.message
      : null;
  const aiActiveProfile =
    aiState?.profiles.find((p) => p.id === aiState.activeProfileId) ?? null;
  const aiActiveReady = Boolean(
    !IS_DEMO_MODE &&
      !samplePreview &&
      aiState?.enabled &&
      aiActiveProfile &&
      isAiProfileReady(aiActiveProfile),
  );
  const aiVisionTarget =
    aiActiveReady && aiState
      ? resolveActiveVisionTarget(aiState.profiles, aiState.activeProfileId)
      : null;

  const t = activeCopy;

  return (
    <LocaleContext.Provider value={activeCopy}>
      <div className="min-h-screen">
      <AppHeader
        lang={lang}
        theme={theme}
        tab={tab}
        effectiveSyncing={effectiveSyncing}
        isNightlyDemo={isNightlyDemo}
        buildEnvVersion={buildEnvVersion}
        authRequired={session.authRequired}
        multiUser={multiUser}
        currentUser={currentUser}
        familyUsers={familyUsers}
        switcherOpen={switcherOpen}
        onSetSwitcherOpen={setSwitcherOpen}
        onSelectTab={handleSelectTab}
        onSwitchUser={(id) => void handleSwitchUser(id)}
        onToggleTheme={handleToggleTheme}
        onChangeLang={handleSetLang}
        aiEnabled={aiActiveReady}
        onOpenAi={() => setAiModalOpen(true)}
      />

      <div className="safe-header-spacer">
        <div className="safe-x mx-auto max-w-6xl pt-3 md:px-6 md:pt-4 lg:px-8">
          <StatusBanners
            lang={lang}
            deferredInstallPrompt={deferredInstallPrompt}
            onClearInstallPrompt={clearInstallPrompt}
            actionError={actionError}
            onDismissActionError={() => setActionError(null)}
            mobileSyncState={mobileSyncState}
            syncing={syncing}
            daySyncing={Boolean(dayData?.syncing)}
            updateCheck={updateCheck}
            updateBannerDismissed={updateBannerDismissed}
            onDismissUpdateBanner={handleDismissUpdateBanner}
            samplePreview={samplePreview}
            onExitSamplePreview={handleExitSamplePreview}
          />

          <PullToRefresh
            enabled={tab === 'today' || tab === 'trends' || tab === 'activity'}
            refreshing={isAnySyncing}
            pullLabel={t.pullToRefresh}
            releaseLabel={t.releaseToRefresh}
            refreshingLabel={t.refreshingData}
            onRefresh={handlePullRefresh}
          >
            <main className="safe-main-bottom">
              {tab === 'today' && (
                <TodayView
                  key={`${currentUser?.id ?? 'default'}:${samplePreview ? 'sample' : 'live'}`}
                  lang={lang}
                  api={api}
                  data={dayData}
                  loading={loading}
                  initialPending={dashboardInitialPending}
                  syncing={effectiveSyncing}
                  selectedDate={selectedDate || dayData?.date || todayDate}
                  todayDate={todayDate}
                  dayZones={dayZones}
                  mealDates={mealDates}
                  meals={meals}
                  mealsSummary={mealsSummary}
                  mealsLoading={mealsLoading}
                  mealsError={mealsError}
                  mealsRevision={mealsRevision}
                  onMealMonthChange={ensureMealMonth}
                  onMealsMutated={notifyMealsMutated}
                  onUnauthorized={handleSessionExpired}
                  aiVisionModel={aiVisionTarget?.model ?? null}
                  isToday={!selectedDate || selectedDate === todayDate}
                  onShiftDate={handleShiftDate}
                  onSelectDate={handleSelectDate}
                  onGoToday={handleGoToday}
                  onSyncNow={handleSyncNow}
                  onGoSettings={() => handleSelectTab('settings')}
                  onEnterSamplePreview={
                    standalone && !IS_DEMO_MODE && !samplePreview
                      ? handleEnterSamplePreview
                      : undefined
                  }
                />
              )}
              {tab === 'trends' && (
                <ErrorBoundary key="trends">
                  <Suspense
                    fallback={
                      <div className="space-y-4">
                        <div className="h-36 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                        <div className="h-56 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                      </div>
                    }
                  >
                    <TrendsView
                      lang={lang}
                      trends={trends}
                      days={trendDays}
                      loading={trendsLoading}
                      onChangeDays={setTrendDays}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
              {tab === 'activity' && (
                <ErrorBoundary key="activity">
                  <Suspense
                    fallback={
                      <div className="space-y-4">
                        <div className="h-36 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                        <div className="h-56 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                      </div>
                    }
                  >
                    <ActivityView
                      lang={lang}
                      trends={trends}
                      days={trendDays}
                      loading={trendsLoading}
                      onChangeDays={setTrendDays}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
              {tab === 'settings' && (
                <ErrorBoundary key="settings">
                  <Suspense
                    fallback={
                      <div className="space-y-4">
                        <div className="h-44 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                        <div className="h-44 animate-pulse rounded-2xl bg-zinc-200/70 dark:bg-zinc-900/70" />
                      </div>
                    }
                  >
                    <SettingsView
                      key={`${currentUser?.id ?? 'default'}:${samplePreview ? 'sample' : 'live'}`}
                      lang={lang}
                      authRequired={session.authRequired}
                      api={api}
                      currentUser={currentUser}
                      mealsRevision={mealsRevision}
                      onMealsCleared={() => notifyMealsMutated(undefined, true)}
                      aiState={aiState}
                      aiStateLoading={
                        aiStateLoading ||
                        Boolean(!IS_DEMO_MODE && !samplePreview && !aiState && !aiStateError)
                      }
                      aiStateError={aiStateError}
                      onRetryAiState={handleRetryAiState}
                      aiExpandNonce={aiSettingsExpandNonce}
                      onAiExpandHandled={handleAiExpandHandled}
                      onAiStateChanged={handleAiStateChanged}
                      onMiDisconnected={() => resetAiChatForApi(api)}
                      onLocalCacheCleared={() => resetAiChatForApi(api)}
                      updateCheck={updateCheck}
                      onUpdateChecked={handleUpdateChecked}
                      onLock={handleLock}
                      onUnauthorized={handleSessionExpired}
                      onDataChanged={() => {
                        invalidateCaches();
                        void loadDashboard(undefined, { bypassCache: true });
                        void loadTrends(trendDays, { bypassCache: true });
                        void refreshFamilyMeta(true);
                      }}
                      onMiConnected={() => {
                        invalidateCaches();
                        resetAiChatForApi(api);
                        const adapter = getLocalApiAdapter();
                        if (adapter?.getSyncState) {
                          setMobileSyncState(adapter.getSyncState());
                        }
                        void loadDashboard(undefined, { bypassCache: true });
                        void loadTrends(trendDays, { bypassCache: true });
                        void refreshFamilyMeta(true);
                        window.setTimeout(sendHeartbeat, 400);
                        setTab('today');
                        window.scrollTo({ top: 0 });
                      }}
                      onChangeLang={handleSetLang}
                      onUserUpdated={(u) => setCurrentUser(u)}
                      onSessionTokenChanged={handleSessionTokenChanged}
                      onUsersChanged={() => {
                        void refreshFamilyMeta(true);
                      }}
                    />
                  </Suspense>
                </ErrorBoundary>
              )}
            </main>
          </PullToRefresh>
        </div>
      </div>

      {!keyboardOpen && (
        <MobileBottomNav lang={lang} tab={tab} onSelectTab={handleSelectTab} />
      )}

      {aiModalOpen && !IS_DEMO_MODE && !samplePreview && (
        <ErrorBoundary
          key="ai-modal"
          overlay
          onClose={handleCloseAiModal}
          closeLabel={t.aiModalCloseLabel}
        >
          <Suspense
            fallback={
              <OverlayDialogFrame
                onClose={handleCloseAiModal}
                ariaLabel={t.aiTitle}
                panelClassName="flex items-center gap-3 rounded-2xl border border-zinc-200/80 bg-white px-4 py-3 text-zinc-700 shadow-xl dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200"
              >
                <Loader2 className="h-4 w-4 animate-spin text-emerald-600 dark:text-emerald-400" />
                <span className="text-xs font-medium">{t.aiTitle}</span>
                <button
                  type="button"
                  onClick={handleCloseAiModal}
                  aria-label={t.aiModalCloseLabel}
                  className="ml-1 flex h-6 w-6 items-center justify-center rounded-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </OverlayDialogFrame>
            }
          >
            <AiAssistantModal
              open={aiModalOpen}
              api={api}
              lang={lang}
              aiState={aiState}
              dayData={dayData}
              trends={trends}
              dataLoading={loading || trendsLoading}
              todayDate={todayDate}
              onClose={handleCloseAiModal}
              onOpenSettings={handleOpenSettingsFromAi}
              onOpenAiSettings={handleOpenAiSettings}
              onAiStateChanged={handleAiStateChanged}
              onUnauthorized={handleSessionExpired}
            />
          </Suspense>
        </ErrorBoundary>
      )}
      </div>
    </LocaleContext.Provider>
  );
}
