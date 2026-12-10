import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  BarChart3,
  Check,
  ChevronDown,
  Moon,
  Settings,
  Sun,
  User,
} from 'lucide-react';
import { ApiAuthError, pingServer, PulseApiClient } from './lib/api';
import { IS_DEMO_MODE } from './lib/demoData';
import { getLocalApiAdapter, isStandaloneMobile } from './lib/localAdapter';
import {
  clearSession,
  loadSavedLang,
  loadSession,
  SavedSession,
  saveLang,
  saveSession,
} from './lib/connection';
import { copy, Lang } from './lib/i18n';
import { applyTheme, resolveInitialTheme, subscribeSystemTheme, Theme } from './lib/theme';
import { AuthUser, DailyOverview, FamilyMemberSummary, RecoveryResult, TrendsResponse } from './lib/types';
import { SettingsView } from './components/SettingsView';
import { InstallBanner } from './components/InstallBanner';
import { TodayView } from './components/TodayView';
import { TrendsView } from './components/TrendsView';
import { UnlockScreen } from './components/UnlockScreen';

type Tab = 'today' | 'trends' | 'settings';

function shiftIsoDate(isoDate: string, delta: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return dt.toISOString().slice(0, 10);
}

function resolveInitialTab(): Tab {
  const param = new URLSearchParams(window.location.search).get('tab');
  return param === 'today' || param === 'trends' || param === 'settings' ? param : 'today';
}

function resolveInitialLang(): Lang {
  const param = new URLSearchParams(window.location.search).get('lang');
  if (param === 'en' || param === 'zh-TW') return param;
  return loadSavedLang();
}

export function App() {
  const [lang, setLang] = useState<Lang>(resolveInitialLang);
  const [theme, setTheme] = useState<Theme>(resolveInitialTheme);
  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<SavedSession | null>(null);
  const [hasPasswordAuth, setHasPasswordAuth] = useState(true);
  const [multiUser, setMultiUser] = useState(false);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [familyUsers, setFamilyUsers] = useState<FamilyMemberSummary[]>([]);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>(resolveInitialTab);
  const [todayDate, setTodayDate] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [dayData, setDayData] = useState<DailyOverview | null>(null);
  const [trends, setTrends] = useState<TrendsResponse | null>(null);
  const [trendDays, setTrendDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const switcherRef = useRef<HTMLDivElement>(null);

  const api = useMemo(() => (session ? new PulseApiClient(session.token) : null), [session]);

  const handleSetLang = useCallback((next: Lang) => {
    setLang(next);
    saveLang(next);
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => {
      const next: Theme = prev === 'dark' ? 'light' : 'dark';
      applyTheme(next, true);
      return next;
    });
  }, []);

  useEffect(() => {
    applyTheme(theme, false);
    return subscribeSystemTheme(setTheme);
  }, []);

  useEffect(() => {
    if (!switcherOpen) return;
    function onDocClick(e: MouseEvent) {
      if (switcherRef.current && !switcherRef.current.contains(e.target as Node)) {
        setSwitcherOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [switcherOpen]);

  // Boot: probe same-origin backend and verify saved token if auth is enabled
  useEffect(() => {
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
          setUnlockError('Session expired. Please sign in again.');
        }
      } catch {
        if (!active) return;
        setUnlockError('Could not reach backend server. Check that MiBand Pulse is running.');
      } finally {
        if (active) setBooting(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const loadDashboard = useCallback(
    async (dateOverride?: string) => {
      if (!api) return;
      setLoading(true);
      try {
        const data = dateOverride ? await api.getDay(dateOverride) : await api.getToday();
        setDayData(data);
        if (!dateOverride) {
          setTodayDate(data.date);
          setSelectedDate(data.date);
        }
      } catch (err) {
        if (err instanceof ApiAuthError) {
          clearSession();
          setUnlockError('Session expired. Please sign in again.');
          setSession(null);
          setCurrentUser(null);
        }
      } finally {
        setLoading(false);
      }
    },
    [api],
  );

  const loadTrends = useCallback(
    async (daysCount: number) => {
      if (!api) return;
      try {
        const data = await api.getTrends(daysCount);
        setTrends(data);
      } catch (err) {
        if (err instanceof ApiAuthError) {
          clearSession();
          setUnlockError('Session expired. Please sign in again.');
          setSession(null);
          setCurrentUser(null);
        }
      }
    },
    [api],
  );

  const refreshFamilyMeta = useCallback(async () => {
    if (!api || !session || isStandaloneMobile()) return;
    try {
      const acc = await api.getAccount();
      setCurrentUser(acc.user);
      if (acc.user.role === 'admin' || !session.authRequired) {
        const list = await api.listUsers();
        setFamilyUsers(list.users);
        setMultiUser(list.users.length > 1);
      } else {
        setFamilyUsers([]);
      }
    } catch {
      // ignore meta errors (dashboard handlers deal with 401)
    }
  }, [api, session]);

  useEffect(() => {
    if (!api) return;
    void loadDashboard();
    void loadTrends(trendDays);
    void refreshFamilyMeta();
  }, [api, loadDashboard, loadTrends, refreshFamilyMeta, trendDays]);

  // Refresh dashboard when standalone mobile background/foreground auto-sync completes
  useEffect(() => {
    const adapter = getLocalApiAdapter();
    if (!adapter?.subscribeDataUpdated || !api) return;
    return adapter.subscribeDataUpdated(() => {
      void loadDashboard(selectedDate && selectedDate !== todayDate ? selectedDate : undefined);
      void loadTrends(trendDays);
    });
  }, [api, loadDashboard, loadTrends, selectedDate, todayDate, trendDays]);

  // Handle native hardware back button (Android): return to Today tab before exiting
  useEffect(() => {
    function onNativeBack(e: Event) {
      if (tab !== 'today') {
        e.preventDefault();
        setTab('today');
      }
    }
    window.addEventListener('miband-pulse:back', onNativeBack);
    return () => window.removeEventListener('miband-pulse:back', onNativeBack);
  }, [tab]);

  async function handleSyncNow() {
    if (!api) return;
    setSyncing(true);
    try {
      await api.syncNow(7);
      await Promise.all([
        loadDashboard(selectedDate && selectedDate !== todayDate ? selectedDate : undefined),
        loadTrends(trendDays),
      ]);
    } catch {
      // Errors surfaced in Settings sync status
    } finally {
      setSyncing(false);
    }
  }

  function handleSelectDate(isoDate: string) {
    if (!isoDate || (todayDate && isoDate > todayDate)) return;
    setSelectedDate(isoDate);
    void loadDashboard(isoDate === todayDate ? undefined : isoDate);
  }

  function handleShiftDate(delta: number) {
    const base = selectedDate || todayDate;
    if (!base) return;
    handleSelectDate(shiftIsoDate(base, delta));
  }

  function handleGoToday() {
    if (!todayDate) return;
    handleSelectDate(todayDate);
  }

  const dayZones = useMemo(() => {
    const map: Record<string, RecoveryResult['zone']> = {};
    for (const pt of trends?.points ?? []) {
      map[pt.date] = pt.recoveryZone;
    }
    return map;
  }, [trends]);

  function handleUnlocked(nextSession: SavedSession) {
    saveSession(nextSession);
    setUnlockError(null);
    setCurrentUser(nextSession.user ?? null);
    setSession(nextSession);
  }

  function handleLock() {
    clearSession();
    setSession(null);
    setCurrentUser(null);
    setFamilyUsers([]);
    setDayData(null);
    setTrends(null);
    setTab('today');
  }

  async function handleSwitchUser(userId: string) {
    if (!api || !session || session.authRequired) return;
    setSwitcherOpen(false);
    try {
      const switched = await api.switchUser(userId);
      const nextSession: SavedSession = {
        token: switched.token,
        authRequired: false,
        user: switched.user,
      };
      saveSession(nextSession);
      setDayData(null);
      setTrends(null);
      setSelectedDate('');
      setTodayDate('');
      setCurrentUser(switched.user);
      setSession(nextSession);
    } catch {
      // ignore
    }
  }

  function handleSessionTokenChanged(newToken: string, updatedUser?: AuthUser) {
    if (!session) return;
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

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-100 text-sm text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">
        MiBand Pulse...
      </div>
    );
  }

  if (!session || !api) {
    return (
      <UnlockScreen
        lang={lang}
        theme={theme}
        hasPasswordAuth={hasPasswordAuth}
        multiUser={multiUser}
        initialError={unlockError}
        onUnlocked={handleUnlocked}
        onToggleLang={() => handleSetLang(lang === 'zh-TW' ? 'en' : 'zh-TW')}
        onToggleTheme={handleToggleTheme}
      />
    );
  }

  const t = copy[lang];

  const navItems = [
    { id: 'today' as const, label: t.tabToday, icon: Activity },
    { id: 'trends' as const, label: t.tabTrends, icon: BarChart3 },
    { id: 'settings' as const, label: t.tabSettings, icon: Settings },
  ];

  const showUserBadge =
    currentUser !== null && (multiUser || currentUser.id !== 'default');

  return (
    <div className="safe-x safe-top mx-auto min-h-screen max-w-6xl md:px-6 lg:px-8">
      <div
        aria-hidden="true"
        className="safe-status-bar pointer-events-none fixed inset-x-0 top-0 z-30 bg-zinc-100/85 backdrop-blur-md dark:bg-zinc-950/85"
      />
      {/* Header */}
      <header className="mb-5 flex items-center justify-between gap-2 md:grid md:grid-cols-[1fr_auto_1fr]">
        <div className="flex min-w-0 items-center gap-2 justify-self-start">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 ring-1 ring-emerald-500/30 dark:ring-emerald-400/30">
            <Activity className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <span className="whitespace-nowrap text-base font-bold tracking-tight text-zinc-900 dark:text-zinc-50 md:text-lg">
            {t.appName}
          </span>
          {IS_DEMO_MODE && (
            <a
              href="../"
              title="MiBand Pulse"
              className="shrink-0 rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-700 hover:bg-amber-500/20 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
            >
              Demo
            </a>
          )}
        </div>

        {/* Tablet & Desktop segmented navigation (strictly centered) */}
        <nav
          aria-label="Primary"
          className="hidden items-center gap-1 justify-self-center rounded-2xl border border-zinc-200 bg-white/90 p-1 shadow-xs dark:border-white/10 dark:bg-zinc-900/80 dark:shadow-none md:flex"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-medium transition ${
                  active
                    ? 'bg-emerald-500/15 text-emerald-700 ring-1 ring-emerald-500/30 dark:text-emerald-400 dark:ring-emerald-400/25'
                    : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-white/5 dark:hover:text-zinc-100'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 justify-self-end">
          {showUserBadge && (
            <div ref={switcherRef} className="relative">
              <button
                type="button"
                onClick={() => {
                  if (!session.authRequired && familyUsers.length > 1) {
                    setSwitcherOpen((v) => !v);
                  } else {
                    setTab('settings');
                  }
                }}
                aria-label={t.switchMemberLabel}
                className="flex h-7 items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2 text-[11px] font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-200 dark:shadow-none dark:hover:bg-zinc-800"
              >
                <User className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                <span className="max-w-[84px] truncate">{currentUser.displayName}</span>
                {!session.authRequired && familyUsers.length > 1 && (
                  <ChevronDown className="h-3 w-3 text-zinc-400" />
                )}
              </button>

              {switcherOpen && !session.authRequired && familyUsers.length > 1 && (
                <div className="absolute right-0 top-9 z-40 w-44 rounded-xl border border-zinc-200 bg-white p-1 shadow-xl dark:border-white/10 dark:bg-zinc-900">
                  {familyUsers.map((member) => {
                    const active = member.id === currentUser.id;
                    return (
                      <button
                        key={member.id}
                        type="button"
                        onClick={() => void handleSwitchUser(member.id)}
                        className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                          active
                            ? 'bg-emerald-500/15 font-medium text-emerald-700 dark:text-emerald-400'
                            : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'
                        }`}
                      >
                        <span className="truncate">{member.displayName}</span>
                        {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={handleToggleTheme}
            aria-label={t.toggleTheme}
            title={t.toggleTheme}
            className="flex h-7 w-7 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 shadow-xs hover:bg-zinc-100 hover:text-zinc-900 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800 dark:hover:text-zinc-50"
          >
            {theme === 'dark' ? (
              <Sun className="h-3.5 w-3.5 text-amber-400" />
            ) : (
              <Moon className="h-3.5 w-3.5 text-indigo-600" />
            )}
          </button>
          <button
            type="button"
            onClick={() => handleSetLang(lang === 'zh-TW' ? 'en' : 'zh-TW')}
            className="h-7 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800"
          >
            {lang === 'zh-TW' ? 'EN' : '繁中'}
          </button>
        </div>
      </header>

      {!IS_DEMO_MODE && !isStandaloneMobile() && <InstallBanner lang={lang} />}

      {/* Main Content */}
      <main className="pb-24 md:pb-10">
        {tab === 'today' && (
          <TodayView
            lang={lang}
            data={dayData}
            loading={loading}
            syncing={syncing}
            selectedDate={selectedDate || dayData?.date || todayDate}
            todayDate={todayDate}
            dayZones={dayZones}
            isToday={!selectedDate || selectedDate === todayDate}
            onShiftDate={handleShiftDate}
            onSelectDate={handleSelectDate}
            onGoToday={handleGoToday}
            onSyncNow={handleSyncNow}
            onGoSettings={() => setTab('settings')}
          />
        )}
        {tab === 'trends' && (
          <TrendsView
            lang={lang}
            trends={trends}
            days={trendDays}
            onChangeDays={(d) => {
              setTrendDays(d);
              void loadTrends(d);
            }}
          />
        )}
        {tab === 'settings' && (
          <SettingsView
            lang={lang}
            authRequired={session.authRequired}
            api={api}
            currentUser={currentUser}
            onLock={handleLock}
            onDataChanged={() => {
              void loadDashboard();
              void loadTrends(trendDays);
              void refreshFamilyMeta();
            }}
            onChangeLang={handleSetLang}
            onUserUpdated={(u) => setCurrentUser(u)}
            onSessionTokenChanged={handleSessionTokenChanged}
            onUsersChanged={() => {
              void refreshFamilyMeta();
            }}
          />
        )}
      </main>

      {/* Mobile Bottom Tab Bar */}
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-zinc-200/90 bg-white/90 backdrop-blur-lg dark:border-white/10 dark:bg-zinc-950/90 md:hidden">
        <div className="mx-auto grid max-w-lg grid-cols-3 px-2 pt-2">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex flex-col items-center gap-1 py-1 text-[11px] font-medium transition ${
                  active
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-300'
                }`}
              >
                <Icon className="h-5 w-5" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
