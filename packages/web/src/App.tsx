import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, BarChart3, Settings } from 'lucide-react';
import { ApiAuthError, pingServer, PulseApiClient } from './lib/api';
import {
  clearConnection,
  loadConnection,
  loadSavedLang,
  saveConnection,
  SavedConnection,
  saveLang,
} from './lib/connection';
import { copy, Lang } from './lib/i18n';
import { DailyOverview, TrendsResponse } from './lib/types';
import { ConnectScreen } from './components/ConnectScreen';
import { SettingsView } from './components/SettingsView';
import { TodayView } from './components/TodayView';
import { TrendsView } from './components/TrendsView';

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
  const [booting, setBooting] = useState(true);
  const [connection, setConnection] = useState<SavedConnection | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [suggestedUrl, setSuggestedUrl] = useState('');

  const [tab, setTab] = useState<Tab>(resolveInitialTab);
  const [todayDate, setTodayDate] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [dayData, setDayData] = useState<DailyOverview | null>(null);
  const [trends, setTrends] = useState<TrendsResponse | null>(null);
  const [trendDays, setTrendDays] = useState(30);
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const api = useMemo(() => (connection ? new PulseApiClient(connection) : null), [connection]);

  const handleSetLang = useCallback((next: Lang) => {
    setLang(next);
    saveLang(next);
  }, []);

  // Boot: check saved remote/local connection, else probe same-origin backend
  useEffect(() => {
    let active = true;
    (async () => {
      const saved = loadConnection();
      if (saved) {
        try {
          const ping = await pingServer(saved.serverUrl, saved.token);
          if (!active) return;
          if (!ping.authRequired || ping.authenticated) {
            setConnection(saved);
            setBooting(false);
            return;
          }
          setSuggestedUrl(saved.serverUrl);
          setConnectError('Session expired. Please sign in again.');
          setBooting(false);
          return;
        } catch {
          if (!active) return;
          setSuggestedUrl(saved.serverUrl);
          setConnectError('Could not reach saved server. Check URL or network.');
          setBooting(false);
          return;
        }
      }

      // Probe same-origin backend (All-in-One Docker / local Node mode)
      try {
        const ping = await pingServer('', '');
        if (!active) return;
        if (!ping.authRequired) {
          const conn: SavedConnection = { serverUrl: '', token: '', authRequired: false };
          saveConnection(conn);
          setConnection(conn);
        } else {
          setSuggestedUrl(window.location.origin);
        }
      } catch {
        // Hosted static PWA (e.g. GitHub Pages) — show ConnectScreen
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
          setConnectError('Session expired. Please sign in again.');
          setSuggestedUrl(connection?.serverUrl ?? '');
          setConnection(null);
        }
      } finally {
        setLoading(false);
      }
    },
    [api, connection?.serverUrl],
  );

  const loadTrends = useCallback(
    async (daysCount: number) => {
      if (!api) return;
      try {
        const data = await api.getTrends(daysCount);
        setTrends(data);
      } catch (err) {
        if (err instanceof ApiAuthError) {
          setConnection(null);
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

  function handleConnected(conn: SavedConnection) {
    saveConnection(conn);
    setConnectError(null);
    setConnection(conn);
  }

  function handleDisconnectServer() {
    clearConnection();
    setSuggestedUrl(connection?.serverUrl ?? '');
    setConnection(null);
    setDayData(null);
    setTrends(null);
    setTab('today');
  }

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-950 text-sm text-zinc-400">
        MiBand Pulse...
      </div>
    );
  }

  if (!connection || !api) {
    return (
      <ConnectScreen
        lang={lang}
        initialUrl={suggestedUrl}
        initialError={connectError}
        onConnected={handleConnected}
        onToggleLang={() => handleSetLang(lang === 'zh-TW' ? 'en' : 'zh-TW')}
      />
    );
  }

  const t = copy[lang];

  return (
    <div className="mx-auto min-h-screen max-w-lg px-4 pt-5">
      {/* Header */}
      <header className="mb-4 flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-500/15 ring-1 ring-emerald-400/30">
            <Activity className="h-4 w-4 text-emerald-400" />
          </div>
          <span className="text-base font-bold tracking-tight text-zinc-50">{t.appName}</span>
        </div>
        <button
          type="button"
          onClick={() => handleSetLang(lang === 'zh-TW' ? 'en' : 'zh-TW')}
          className="rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-zinc-800"
        >
          {lang === 'zh-TW' ? 'EN' : '繁中'}
        </button>
      </header>

      {/* Main Content */}
      <main>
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
            connection={connection}
            api={api}
            onDisconnectServer={handleDisconnectServer}
            onDataChanged={() => {
              void loadDashboard();
              void loadTrends(trendDays);
            }}
            onChangeLang={handleSetLang}
          />
        )}
      </main>

      {/* Bottom Tab Bar */}
      <nav className="safe-bottom fixed inset-x-0 bottom-0 z-20 border-t border-white/10 bg-zinc-950/90 backdrop-blur-lg">
        <div className="mx-auto grid max-w-lg grid-cols-3 px-2 pt-2">
          {[
            { id: 'today' as const, label: t.tabToday, icon: Activity },
            { id: 'trends' as const, label: t.tabTrends, icon: BarChart3 },
            { id: 'settings' as const, label: t.tabSettings, icon: Settings },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex flex-col items-center gap-1 py-1 text-[11px] font-medium transition ${
                  active ? 'text-emerald-400' : 'text-zinc-500 hover:text-zinc-300'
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
