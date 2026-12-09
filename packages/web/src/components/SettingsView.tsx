import { useEffect, useState } from 'react';
import {
  Check,
  ExternalLink,
  LogOut,
  RefreshCw,
  Server,
  Shield,
  Sliders,
  Smartphone,
} from 'lucide-react';
import { PulseApiClient } from '../lib/api';
import { SavedConnection } from '../lib/connection';
import { copy, Lang } from '../lib/i18n';
import { MiStatusResponse, UserProfileSettings } from '../lib/types';

interface SettingsViewProps {
  lang: Lang;
  connection: SavedConnection;
  api: PulseApiClient;
  onDisconnectServer: () => void;
  onDataChanged: () => void;
  onChangeLang: (lang: Lang) => void;
}

export function SettingsView({
  lang,
  connection,
  api,
  onDisconnectServer,
  onDataChanged,
  onChangeLang,
}: SettingsViewProps) {
  const t = copy[lang];
  const [miStatus, setMiStatus] = useState<MiStatusResponse | null>(null);
  const [profile, setProfile] = useState<UserProfileSettings | null>(null);
  const [miTab, setMiTab] = useState<'browser' | 'password'>('password');
  const [callbackUrl, setCallbackUrl] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [captchaCode, setCaptchaCode] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [challenge, setChallenge] = useState<{
    type: 'otp' | 'captcha';
    challengeId: string;
    message: string;
    maskedTarget?: string;
    notificationUrl?: string;
    captchaImageBase64?: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  async function refresh() {
    try {
      const [status, settings] = await Promise.all([api.getMiStatus(), api.getSettings()]);
      setMiStatus(status);
      setProfile(settings.profile);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  useEffect(() => {
    void refresh();
  }, [api]);

  async function handleCallbackLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      await api.loginMiCallback(callbackUrl);
      setCallbackUrl('');
      setMessage('Connected! Running 60-day initial sync in background.');
      await refresh();
      onDataChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handlePasswordLogin(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setBusy(true);
    try {
      if (challenge?.type === 'otp') {
        await api.verifyMiOtp(challenge.challengeId, otpCode);
        setPassword('');
        setOtpCode('');
        setChallenge(null);
        setMessage('Connected! Running 60-day initial sync in background.');
        await refresh();
        onDataChanged();
        return;
      }

      const res = await api.loginMiPassword(
        challenge?.type === 'captcha'
          ? { challengeId: challenge.challengeId, captchaCode }
          : { email, password },
      );
      if (res.challenge) {
        setChallenge(res.challenge);
        setCaptchaCode('');
        setOtpCode('');
        return;
      }
      setPassword('');
      setOtpCode('');
      setChallenge(null);
      setMessage('Connected! Running 60-day initial sync in background.');
      await refresh();
      onDataChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleResendOtp() {
    if (!challenge || challenge.type !== 'otp') return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.resendMiOtp(challenge.challengeId);
      setMessage(
        res.maskedTarget
          ? `Verification code re-sent to ${res.maskedTarget}.`
          : 'Verification code re-sent to your Mi email.',
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnectMi() {
    setError(null);
    setBusy(true);
    try {
      await api.logoutMi();
      await refresh();
      onDataChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSync(days: number) {
    setError(null);
    setMessage(null);
    setSyncBusy(true);
    try {
      const res = await api.syncNow(days);
      const r = res.result;
      setMessage(
        `Synced: ${r.heartRate ?? 0} HR, ${r.sleep ?? 0} sleep (${r.hrvSessionsFound ?? 0} w/ HRV), ${r.restingHr ?? 0} RHR, ${r.spo2 ?? 0} SpO₂`,
      );
      await refresh();
      onDataChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSyncBusy(false);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setError(null);
    try {
      const res = await api.updateSettings(profile);
      setProfile(res.profile);
      onChangeLang(res.profile.language);
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 2000);
      onDataChanged();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const displayServer = connection.serverUrl || window.location.origin;
  const exportUrl = `${displayServer.replace(/\/+$/, '')}/api/export/hrv?days=7`;

  return (
    <div className="space-y-4 pb-24">
      {/* Remote Server Card */}
      <div className="rounded-2xl border border-white/8 bg-zinc-900/70 p-4">
        <div className="flex items-center justify-between">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            <Server className="h-3.5 w-3.5 text-cyan-400" />
            {t.serverSection}
          </h3>
          <span className="flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-400">
            <Shield className="h-3 w-3" />
            {connection.authRequired ? t.authActive : t.authOpen}
          </span>
        </div>
        <div className="mt-2.5 text-xs text-zinc-400">{t.connectedTo}</div>
        <div className="mt-0.5 break-all font-mono text-xs text-zinc-100">{displayServer}</div>
        <button
          type="button"
          onClick={onDisconnectServer}
          className="mt-3 flex items-center gap-1.5 rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-xs font-medium text-zinc-300 hover:border-rose-500/40 hover:text-rose-300"
        >
          <LogOut className="h-3.5 w-3.5" />
          {t.switchServer}
        </button>
      </div>

      {/* Mi Fitness Account Card */}
      <div className="rounded-2xl border border-white/8 bg-zinc-900/70 p-4">
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
            {t.miAccountSection}
          </h3>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              miStatus?.connected
                ? 'bg-emerald-500/15 text-emerald-400'
                : 'bg-zinc-800 text-zinc-400'
            }`}
          >
            {miStatus?.connected ? t.miConnected : t.miDisconnected}
          </span>
        </div>

        {error && (
          <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}
        {message && (
          <div className="mt-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {message}
          </div>
        )}

        {miStatus?.connected ? (
          <div className="mt-3 space-y-3">
            <div className="rounded-xl bg-zinc-950/80 p-3 text-xs text-zinc-300">
              <div>
                User ID: <span className="font-mono text-zinc-100">{miStatus.userId}</span>
              </div>
              <div className="mt-1">
                Region: <span className="font-mono text-zinc-100">{miStatus.healthHost}</span>
              </div>
              {miStatus.syncStatus.lastSyncAt && (
                <div className="mt-1 text-zinc-400">
                  Last sync:{' '}
                  {new Date(miStatus.syncStatus.lastSyncAt * 1000).toLocaleString()}
                </div>
              )}
              {miStatus.syncStatus.lastSyncError && (
                <div className="mt-1 text-rose-400">{miStatus.syncStatus.lastSyncError}</div>
              )}
            </div>

            <div className="grid grid-cols-3 gap-2">
              {[
                { days: 7, label: t.syncRange7 },
                { days: 30, label: t.syncRange30 },
                { days: 60, label: t.syncRange60 },
              ].map((opt) => (
                <button
                  key={opt.days}
                  type="button"
                  disabled={syncBusy}
                  onClick={() => handleSync(opt.days)}
                  className="flex items-center justify-center gap-1 rounded-xl bg-zinc-800 py-2 text-xs font-medium text-zinc-100 hover:bg-zinc-700 disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${syncBusy ? 'animate-spin' : ''}`} />
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              disabled={busy}
              onClick={handleDisconnectMi}
              className="w-full rounded-xl border border-rose-500/30 bg-rose-500/10 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
            >
              {t.disconnectMi}
            </button>
          </div>
        ) : (
          <div className="mt-3 space-y-3">
            <div className="grid grid-cols-2 gap-1 rounded-xl bg-zinc-950 p-1 ring-1 ring-white/8">
              <button
                type="button"
                onClick={() => setMiTab('browser')}
                className={`rounded-lg py-1.5 text-xs font-medium ${
                  miTab === 'browser' ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400'
                }`}
              >
                {t.miMethodBrowser}
              </button>
              <button
                type="button"
                onClick={() => setMiTab('password')}
                className={`rounded-lg py-1.5 text-xs font-medium ${
                  miTab === 'password' ? 'bg-zinc-800 text-zinc-50' : 'text-zinc-400'
                }`}
              >
                {t.miMethodPassword}
              </button>
            </div>

            {miTab === 'browser' ? (
              <form onSubmit={handleCallbackLogin} className="space-y-3">
                <p className="text-xs leading-relaxed text-zinc-400">{t.miBrowserHint}</p>
                {miStatus?.browserLoginUrl && (
                  <a
                    href={miStatus.browserLoginUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-cyan-400/30 bg-cyan-500/10 py-2.5 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/20"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    {t.openMiLogin}
                  </a>
                )}
                <textarea
                  rows={3}
                  value={callbackUrl}
                  onChange={(e) => setCallbackUrl(e.target.value)}
                  placeholder={t.callbackPlaceholder}
                  className="w-full rounded-xl border border-white/10 bg-zinc-950 p-3 font-mono text-xs text-zinc-100 placeholder:text-zinc-600 focus:border-emerald-400/60 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busy || !callbackUrl.trim()}
                  className="w-full rounded-xl bg-emerald-500 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {t.submitCallback}
                </button>
              </form>
            ) : (
              <form onSubmit={handlePasswordLogin} className="space-y-3">
                <div>
                  <label className="mb-1 block text-xs text-zinc-400">{t.emailLabel}</label>
                  <input
                    type="text"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoCapitalize="none"
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-400/60 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs text-zinc-400">{t.miPasswordLabel}</label>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 focus:border-emerald-400/60 focus:outline-none"
                  />
                </div>

                {challenge?.type === 'captcha' && challenge.captchaImageBase64 && (
                  <div className="space-y-2 rounded-xl border border-amber-400/30 bg-zinc-950 p-3">
                    <img
                      src={challenge.captchaImageBase64}
                      alt="Captcha"
                      className="h-12 rounded bg-white p-1"
                    />
                    <input
                      type="text"
                      value={captchaCode}
                      onChange={(e) => setCaptchaCode(e.target.value)}
                      placeholder={t.captchaLabel}
                      className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3 py-1.5 text-sm text-zinc-100"
                    />
                  </div>
                )}

                {challenge?.type === 'otp' && (
                  <div className="space-y-2.5 rounded-xl border border-amber-400/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <p>{challenge.message}</p>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value)}
                      placeholder="Enter 6-digit Email OTP code"
                      className="w-full rounded-lg border border-white/10 bg-zinc-900 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-emerald-400/60 focus:outline-none"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={handleResendOtp}
                          className="rounded-lg border border-amber-300/30 px-2.5 py-1 text-[11px] font-medium text-amber-200 hover:bg-amber-400/10 disabled:opacity-50"
                        >
                          Resend OTP
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setChallenge(null);
                            setOtpCode('');
                            setError(null);
                          }}
                          className="rounded-lg border border-white/15 px-2.5 py-1 text-[11px] font-medium text-zinc-300 hover:bg-white/5 disabled:opacity-50"
                        >
                          Cancel
                        </button>
                      </div>
                      {challenge.notificationUrl && (
                        <a
                          href={challenge.notificationUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-semibold underline"
                        >
                          Verify on Xiaomi <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={busy || (challenge?.type === 'otp' && !otpCode.trim())}
                  className="w-full rounded-xl bg-emerald-500 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {challenge?.type === 'otp' ? 'Verify OTP & Sign In' : t.signInMi}
                </button>
              </form>
            )}
          </div>
        )}
      </div>

      {/* Physiology Profile */}
      {profile && (
        <form
          onSubmit={handleSaveProfile}
          className="space-y-3 rounded-2xl border border-white/8 bg-zinc-900/70 p-4"
        >
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
            <Sliders className="h-3.5 w-3.5 text-indigo-400" />
            {t.profileSection}
          </h3>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">{t.age}</label>
              <input
                type="number"
                min={10}
                max={110}
                value={profile.age}
                onChange={(e) => setProfile({ ...profile, age: Number(e.target.value) || 30 })}
                className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">{t.sex}</label>
              <select
                value={profile.sex}
                onChange={(e) =>
                  setProfile({
                    ...profile,
                    sex: e.target.value as UserProfileSettings['sex'],
                  })
                }
                className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
              >
                <option value="male">{t.male}</option>
                <option value="female">{t.female}</option>
                <option value="other">{t.other}</option>
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-400">{t.customMaxHr}</label>
            <input
              type="number"
              min={120}
              max={230}
              value={profile.customMaxHr ?? ''}
              onChange={(e) =>
                setProfile({
                  ...profile,
                  customMaxHr: e.target.value ? Number(e.target.value) : null,
                })
              }
              placeholder={`${Math.round(208 - 0.7 * profile.age)} bpm`}
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-600"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="mb-1 block text-xs text-zinc-400">{t.baseSleepNeed}</label>
              <input
                type="number"
                min={240}
                max={720}
                step={15}
                value={profile.baseSleepNeedMin}
                onChange={(e) =>
                  setProfile({ ...profile, baseSleepNeedMin: Number(e.target.value) || 450 })
                }
                className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-zinc-400">{t.syncInterval}</label>
              <input
                type="number"
                min={0}
                max={1440}
                value={profile.syncIntervalMinutes}
                onChange={(e) =>
                  setProfile({ ...profile, syncIntervalMinutes: Number(e.target.value) || 0 })
                }
                className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs text-zinc-400">{t.language}</label>
            <select
              value={profile.language}
              onChange={(e) =>
                setProfile({ ...profile, language: e.target.value as Lang })
              }
              className="w-full rounded-xl border border-white/10 bg-zinc-950 px-3 py-2 text-sm text-zinc-100"
            >
              <option value="zh-TW">繁體中文</option>
              <option value="en">English</option>
            </select>
          </div>

          <button
            type="submit"
            className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-zinc-100 py-2.5 text-xs font-semibold text-zinc-950 hover:bg-white"
          >
            {savedNotice ? (
              <>
                <Check className="h-4 w-4 text-emerald-600" />
                {t.saved}
              </>
            ) : (
              t.saveProfile
            )}
          </button>
        </form>
      )}

      {/* Optional iOS Shortcuts export */}
      <div className="rounded-2xl border border-white/8 bg-zinc-900/70 p-4">
        <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-zinc-400">
          <Smartphone className="h-3.5 w-3.5 text-emerald-400" />
          {t.shortcutsSection}
        </h3>
        <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">{t.shortcutsHint}</p>
        <div className="mt-2 break-all rounded-xl bg-zinc-950 px-3 py-2 font-mono text-[11px] text-emerald-300">
          GET {exportUrl}
        </div>
      </div>
    </div>
  );
}
