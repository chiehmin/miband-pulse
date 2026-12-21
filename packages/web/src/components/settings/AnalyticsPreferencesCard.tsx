import { roundCoarseCoord } from '@miband-pulse/core';
import { Check, ChevronDown, MapPin, RefreshCw, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { trackFeatureFlagChanged } from '../../lib/analytics';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { IS_DEMO_MODE } from '../../lib/demoMode';
import { copy, type Lang } from '../../lib/i18n';
import type { UserProfileSettings } from '../../lib/types';
import { InfoTip } from '../InfoTip';

interface AnalyticsPreferencesCardProps {
  lang: Lang;
  api: PulseApiClient;
  initialLoading: boolean;
  profile: UserProfileSettings | null;
  onProfileSaved: (profile: UserProfileSettings) => void;
  onDataChanged: () => void;
  onUnauthorized?: () => void;
}

function requestCoarseBrowserPosition(): Promise<{
  lat: number;
  lon: number;
  tzOffsetMin: number;
}> {
  if (IS_DEMO_MODE) {
    return Promise.resolve({ lat: 25.0, lon: 121.6, tzOffsetMin: 480 });
  }
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    return Promise.reject(new Error('UNSUPPORTED'));
  }
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: roundCoarseCoord(pos.coords.latitude),
          lon: roundCoarseCoord(pos.coords.longitude),
          tzOffsetMin: -new Date().getTimezoneOffset(),
        });
      },
      (err) => {
        reject(new Error(err.code === err.PERMISSION_DENIED ? 'DENIED' : 'FAILED'));
      },
      {
        enableHighAccuracy: false,
        timeout: 10000,
        maximumAge: 600000,
      },
    );
  });
}

export function AnalyticsPreferencesCard({
  lang,
  api,
  initialLoading,
  profile,
  onProfileSaved,
  onDataChanged,
  onUnauthorized,
}: AnalyticsPreferencesCardProps) {
  const t = copy[lang];
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const apiRef = useRef(api);
  apiRef.current = api;
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setSaving(false);
    setLocating(false);
    setSavedNotice(false);
    setError(null);
  }, [api]);

  async function savePatch(
    patch: Partial<UserProfileSettings>,
    telemetry?: { feature: 'weather_heat_adjust' | 'stress_source'; value: string | boolean },
  ) {
    const activeApi = api;
    if (!profile || saving) return;
    setError(null);
    setSaving(true);
    const nextProfile: UserProfileSettings = {
      ...profile,
      ...patch,
      language: lang,
    };
    onProfileSaved(nextProfile);
    try {
      const res = await activeApi.updateSettings(nextProfile);
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      onProfileSaved({ ...res.profile, language: lang });
      if (telemetry) {
        void trackFeatureFlagChanged(telemetry.feature, telemetry.value);
      }
      setSavedNotice(true);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setSavedNotice(false);
      }, 2000);
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      onProfileSaved(profile);
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
      } else {
        setError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) setSaving(false);
    }
  }

  async function handleEnableOrRefreshWeather(isRefresh = false) {
    if (!profile || saving || locating) return;
    setError(null);
    setLocating(true);
    try {
      const loc = await requestCoarseBrowserPosition();
      if (!mountedRef.current) return;
      setLocating(false);
      await savePatch(
        {
          weatherHeatAdjust: true,
          weatherLat: loc.lat,
          weatherLon: loc.lon,
          weatherTzOffsetMin: loc.tzOffsetMin,
        },
        isRefresh ? undefined : { feature: 'weather_heat_adjust', value: true },
      );
    } catch (err) {
      if (!mountedRef.current) return;
      setLocating(false);
      const code = err instanceof Error ? err.message : 'FAILED';
      setError(
        code === 'UNSUPPORTED' ? t.weatherLocationUnsupported : t.weatherLocationDenied,
      );
    }
  }

  function handleToggleWeather() {
    if (!profile || saving || locating) return;
    const isEnabled = Boolean(
      profile.weatherHeatAdjust && profile.weatherLat != null && profile.weatherLon != null,
    );
    if (isEnabled) {
      void savePatch(
        {
          weatherHeatAdjust: false,
          weatherLat: null,
          weatherLon: null,
          weatherTzOffsetMin: null,
        },
        { feature: 'weather_heat_adjust', value: false },
      );
    } else {
      void handleEnableOrRefreshWeather(false);
    }
  }

  if (!profile) {
    return initialLoading ? (
      <div className="h-32 animate-pulse rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-white/8 dark:bg-zinc-900/70 md:col-span-2" />
    ) : null;
  }

  const weatherEnabled = Boolean(
    profile.weatherHeatAdjust && profile.weatherLat != null && profile.weatherLon != null,
  );
  const busy = saving || locating;

  return (
    <div className="rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:col-span-2 md:p-5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          <span>{t.analyticsPrefsTitle}</span>
        </h3>
        {busy ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
            <RefreshCw className="h-3 w-3 animate-spin" />
            {locating ? t.weatherLocating : t.saving}
          </span>
        ) : savedNotice ? (
          <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
            <Check className="h-3.5 w-3.5" />
            {t.saved}
          </span>
        ) : null}
      </div>

      {error && (
        <div className="mt-3 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {error}
        </div>
      )}

      <div className="mt-3.5 grid grid-cols-1 gap-4 md:grid-cols-2">
        {/* Daytime Stress Engine */}
        <div className="flex flex-col">
          <div className="mb-1.5 flex items-center gap-1.5">
            <label
              htmlFor="profile-stress-source"
              className="text-xs font-medium leading-snug text-zinc-700 dark:text-zinc-300"
            >
              {t.stressSourceLabel}
            </label>
            <InfoTip text={t.stressSourceHint} align="left" />
          </div>
          <div className="relative">
            <select
              id="profile-stress-source"
              disabled={busy}
              value={profile.stressSource ?? 'autonomic'}
              onChange={(e) => {
                const next = e.target.value === 'device' ? 'device' : 'autonomic';
                void savePatch(
                  { stressSource: next },
                  { feature: 'stress_source', value: next },
                );
              }}
              className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none disabled:opacity-60 dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
            >
              <option value="autonomic">{t.stressSourceAutonomic}</option>
              <option value="device">{t.stressSourceDevice}</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          </div>
        </div>

        {/* Opt-In Coarse-Location Heat & Humidity Compensation */}
        <div className="flex flex-col">
          <div className="mb-1.5 flex items-center gap-1.5">
            <span className="text-xs font-medium leading-snug text-zinc-700 dark:text-zinc-300">
              {t.weatherHeatAdjustTitle}
            </span>
            <InfoTip text={t.weatherLocationPrivacyHint} align="left" />
          </div>
          <div className="flex h-10 items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 dark:border-white/10 dark:bg-zinc-950">
            <div className="flex min-w-0 items-center gap-1.5 text-sm">
              <MapPin
                className={`h-3.5 w-3.5 shrink-0 ${
                  weatherEnabled
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-zinc-400 dark:text-zinc-500'
                }`}
              />
              {weatherEnabled ? (
                <span className="truncate tabular-nums text-zinc-800 dark:text-zinc-200">
                  {t.weatherLocationEnabled}{' '}
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">
                    {`(~${profile.weatherLat!.toFixed(1)}°, ${profile.weatherLon!.toFixed(1)}°)`}
                  </span>
                </span>
              ) : (
                <span className="truncate text-zinc-500 dark:text-zinc-400">
                  {t.weatherLocationOff}
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {weatherEnabled && (
                <button
                  type="button"
                  disabled={busy}
                  title={t.weatherRefreshLocation}
                  aria-label={t.weatherRefreshLocation}
                  onClick={() => void handleEnableOrRefreshWeather(true)}
                  className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-zinc-700 disabled:opacity-50 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${locating ? 'animate-spin' : ''}`} />
                </button>
              )}
              <button
                id="profile-weather-heat-adjust"
                type="button"
                role="switch"
                aria-checked={weatherEnabled}
                aria-label={t.weatherHeatAdjustTitle}
                disabled={busy}
                onClick={handleToggleWeather}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/60 disabled:opacity-60 ${
                  weatherEnabled
                    ? 'bg-emerald-500 dark:bg-emerald-500'
                    : 'bg-zinc-300 dark:bg-zinc-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform ${
                    weatherEnabled ? 'translate-x-[18px]' : 'translate-x-[3px]'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
