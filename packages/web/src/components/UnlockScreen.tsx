import { useState } from 'react';
import { Activity, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { loginToServer, pingServer } from '../lib/api';
import { SavedSession } from '../lib/connection';
import { copy, Lang } from '../lib/i18n';
import { AppFooter } from './AppFooter';

interface UnlockScreenProps {
  lang: Lang;
  hasPasswordAuth?: boolean;
  initialError?: string | null;
  onUnlocked: (session: SavedSession) => void;
  onToggleLang: () => void;
}

export function UnlockScreen({
  lang,
  hasPasswordAuth = true,
  initialError = null,
  onUnlocked,
  onToggleLang,
}: UnlockScreenProps) {
  const t = copy[lang];
  const [authMode, setAuthMode] = useState<'password' | 'token'>(
    hasPasswordAuth ? 'password' : 'token',
  );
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
        onUnlocked({ token: '', authRequired: false });
        return;
      }

      if (authMode === 'token') {
        if (!accessToken.trim()) {
          throw new Error('Please enter your Access Token.');
        }
        if (!probe.authenticated) {
          throw new Error('Access Token was rejected by the server.');
        }
        onUnlocked({ token: accessToken.trim(), authRequired: true });
        return;
      }

      if (!password) {
        throw new Error('Please enter the server password.');
      }
      const login = await loginToServer({ password });
      onUnlocked({ token: login.token, authRequired: true });
    } catch (err) {
      setError((err as Error).message || 'Could not unlock server.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="safe-x safe-top safe-bottom mx-auto flex min-h-screen max-w-md flex-col justify-center pb-10">
      <div className="mb-8 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400/20 to-cyan-400/20 ring-1 ring-emerald-400/30">
            <Activity className="h-6 w-6 text-emerald-400" />
          </div>
          <div>
            <h1 className="text-xl font-bold tracking-tight text-zinc-50">{t.appName}</h1>
            <p className="text-xs text-zinc-400">{t.tagline}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onToggleLang}
          className="rounded-lg border border-white/10 bg-zinc-900 px-2.5 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
        >
          {lang === 'zh-TW' ? 'EN' : '繁中'}
        </button>
      </div>

      <div className="rounded-3xl border border-white/10 bg-zinc-900/70 p-6 shadow-2xl backdrop-blur">
        <h2 className="text-lg font-semibold text-zinc-100">{t.unlockTitle}</h2>
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">{t.unlockSubtitle}</p>

        <form onSubmit={handleUnlock} className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-zinc-950 p-1 ring-1 ring-white/8">
            <button
              type="button"
              onClick={() => setAuthMode('password')}
              className={`rounded-lg py-1.5 text-xs font-medium transition ${
                authMode === 'password'
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {t.authModePassword}
            </button>
            <button
              type="button"
              onClick={() => setAuthMode('token')}
              className={`rounded-lg py-1.5 text-xs font-medium transition ${
                authMode === 'token'
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {t.authModeToken}
            </button>
          </div>

          {authMode === 'password' ? (
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                <Lock className="h-3.5 w-3.5 text-emerald-400" />
                {t.passwordLabel}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t.passwordPlaceholder}
                autoFocus
                className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-400/60 focus:outline-none"
              />
            </div>
          ) : (
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-zinc-300">
                <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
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
                className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3.5 py-2.5 text-sm text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-400/60 focus:outline-none"
              />
            </div>
          )}

          {error && (
            <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-300">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 py-3 text-sm font-semibold text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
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
