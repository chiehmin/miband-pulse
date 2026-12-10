import { useState } from 'react';
import { Activity, KeyRound, Lock, Moon, ShieldCheck, Sun, User } from 'lucide-react';
import { loginToServer, pingServer } from '../lib/api';
import { SavedSession } from '../lib/connection';
import { copy, Lang } from '../lib/i18n';
import { Theme } from '../lib/theme';
import { AppFooter } from './AppFooter';

interface UnlockScreenProps {
  lang: Lang;
  theme: Theme;
  hasPasswordAuth?: boolean;
  multiUser?: boolean;
  initialError?: string | null;
  onUnlocked: (session: SavedSession) => void;
  onToggleLang: () => void;
  onToggleTheme: () => void;
}

export function UnlockScreen({
  lang,
  theme,
  hasPasswordAuth = true,
  multiUser = false,
  initialError = null,
  onUnlocked,
  onToggleLang,
  onToggleTheme,
}: UnlockScreenProps) {
  const t = copy[lang];
  const [authMode, setAuthMode] = useState<'password' | 'token'>(
    hasPasswordAuth ? 'password' : 'token',
  );
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const probe = await pingServer(authMode === 'token' ? accessToken.trim() : '');
      if (!probe.authRequired) {
        onUnlocked({ token: '', authRequired: false, user: probe.user });
        return;
      }

      if (authMode === 'token') {
        if (!accessToken.trim()) {
          throw new Error('Please enter your Access Token.');
        }
        if (!probe.authenticated) {
          throw new Error('Access Token was rejected by the server.');
        }
        onUnlocked({ token: accessToken.trim(), authRequired: true, user: probe.user });
        return;
      }

      if (!password) {
        throw new Error('Please enter the server password.');
      }
      const login = await loginToServer({
        username: username.trim() || undefined,
        password,
      });
      onUnlocked({ token: login.token, authRequired: true, user: login.user });
    } catch (err) {
      setError((err as Error).message || 'Could not unlock server.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="safe-x safe-top safe-bottom mx-auto flex min-h-screen max-w-md flex-col justify-center pb-10">
      <div className="mb-8 flex items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-500/20 to-cyan-500/20 ring-1 ring-emerald-500/30 dark:from-emerald-400/20 dark:to-cyan-400/20 dark:ring-emerald-400/30">
            <Activity className="h-6 w-6 text-emerald-600 dark:text-emerald-400" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50">
              {t.appName}
            </h1>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">{t.tagline}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={t.toggleTheme}
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-white text-zinc-600 shadow-xs hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800"
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4 text-amber-400" />
            ) : (
              <Moon className="h-4 w-4 text-indigo-600" />
            )}
          </button>
          <button
            type="button"
            onClick={onToggleLang}
            className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 shadow-xs hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:shadow-none dark:hover:bg-zinc-800"
          >
            {lang === 'zh-TW' ? 'EN' : '繁中'}
          </button>
        </div>
      </div>

      <div className="rounded-3xl border border-zinc-200/90 bg-white p-6 shadow-xl dark:border-white/10 dark:bg-zinc-900/70 dark:shadow-2xl dark:backdrop-blur">
        <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-100">{t.unlockTitle}</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
          {t.unlockSubtitle}
        </p>

        <form onSubmit={handleUnlock} className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-zinc-100 p-1 ring-1 ring-zinc-200 dark:bg-zinc-950 dark:ring-white/8">
            <button
              type="button"
              onClick={() => setAuthMode('password')}
              className={`rounded-lg py-1.5 text-xs font-medium transition ${
                authMode === 'password'
                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50 dark:shadow-none'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              {t.authModePassword}
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('token')}
              className={`rounded-lg py-1.5 text-xs font-medium transition ${
                authMode === 'token'
                  ? 'bg-white text-zinc-900 shadow-xs dark:bg-zinc-800 dark:text-zinc-50 dark:shadow-none'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
              }`}
            >
              {t.authModeToken}
            </button>
          </div>

          {authMode === 'password' ? (
            <div className="space-y-3">
              <div>
                <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  <User className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  {t.usernameLabel}
                </label>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t.usernamePlaceholder}
                  autoCapitalize="none"
                  autoCorrect="off"
                  autoComplete="username"
                  autoFocus={multiUser}
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                />
              </div>
              <div>
                <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  <Lock className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                  {t.passwordLabel}
                </label>
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t.passwordPlaceholder}
                  autoComplete="current-password"
                  autoFocus={!multiUser}
                  className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
                />
              </div>
            </div>
          ) : (
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                <KeyRound className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                {t.tokenLabel}
              </label>
              <input
                type="password"
                value={accessToken}
                onChange={(e) => setAccessToken(e.target.value)}
                placeholder={t.tokenPlaceholder}
                autoCapitalize="none"
                autoCorrect="off"
                autoFocus
                className="w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400"
          >
            <ShieldCheck className="h-4 w-4" />
            {loading ? t.unlocking : t.unlockBtn}
          </button>
        </form>
      </div>

      <AppFooter className="mt-8" />
    </div>
  );
}
