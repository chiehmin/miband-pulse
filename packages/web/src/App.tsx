import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, BarChart3, Moon, Settings, Sun } from 'lucide-react';
import { ApiAuthError, pingServer, PulseApiClient } from './lib/api';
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
import { DailyOverview, TrendsResponse } from './lib/types';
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
  const [unlockError, setUnlockError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>(resolveInitialTab);
  const [todayDate, setTodayDate] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [dayData, setDayData] = useState<DailyOverview | null>(null);
  const [trends, setTrends] = useState<TrendsResponse | null>(null);
  const [trendDays, setTrendDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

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

  // Boot: probe same-origin backend and verify saved token if auth is enabled
  useEffect(() => {
    let active = true;
    (async () => {
      const saved = loadSession();
      try {
        const ping = await pingServer(saved?.token ?? '');
        if (!active) return;
        setHasPasswordAuth(ping.hasPasswordAuth);
        if (!ping.authRequired) {
          const openSession: SavedSession = { token: '', authRequired: false };
          saveSession(openSession);
          setSession(openSession);
        } else if (ping.authenticated && saved) {
          setSession({ token: saved.token, authRequired: true });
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
        }
      }
    },
    [api],
  );

  useEffect(() => {
    if (!api) return;
    void loadDashboard();
    void loadTrends(trendDays);
  }, [api, loadDashboard, loadTrends, trendDays]);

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

  function handleShiftDate(delta: number) {
    const base = selectedDate || todayDate;
    if (!base) return;
    const next = shiftIsoDate(base, delta);
    if (todayDate && next > todayDate) return;
    setSelectedDate(next);
    void loadDashboard(next === todayDate ? undefined : next);
  }

  function handleUnlocked(nextSession: SavedSession) {
    saveSession(nextSession);
    setUnlockError(null);
    setSession(nextSession);
  }

  function handleLock() {
    clearSession();
    setSession(null);
    setDayData(null);
    setTrends(null);
    setTab('today');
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

  return (
    <div className="safe-x safe-top mx-auto min-h-screen max-w-6xl md:px-6 lg:px-8">
      <div
        aria-hidden="true"
        className="safe-status-bar pointer-events-none fixed inset-x-0 top-0 z-30 bg-zinc-100/85 backdrop-blur-md dark:bg-zinc-950/85"
      />
      {/* Header */}
      <header className="mb-5 flex items-center justify-between gap-3 md:grid md:grid-cols-[1fr_auto_1fr]">
        <div className="flex items-center gap-2.5 justify-self-start">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 ring-1 ring-emerald-500/30 dark:ring-emerald-400/30">
            <Activity className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <span className="text-base font-bold tracking-tight text-zinc-900 dark:text-zinc-50 md:text-lg">
            {t.appName}
          </span>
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

      <InstallBanner lang={lang} />

      {/* Main Content */}
      <main className="pb-24 md:pb-10">
        {tab === 'today' && (
          <TodayView
            lang={lang}
            data={dayData}
            loading={loading}
            syncing={syncing}
            isToday={!selectedDate || selectedDate === todayDate}
            onShiftDate={handleShiftDate}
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
            onLock={handleLock}
            onDataChanged={() => {
              void loadDashboard();
              void loadTrends(trendDays);
            }}
            onChangeLang={handleSetLang}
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
