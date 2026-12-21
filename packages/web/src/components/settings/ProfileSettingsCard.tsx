import { WEATHER_CITIES, type WeatherCity, type WeatherCityRegion } from '@miband-pulse/core';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, RefreshCw, Sliders } from 'lucide-react';
import { ApiAuthError, type PulseApiClient } from '../../lib/api';
import { IS_DEMO_MODE } from '../../lib/demoMode';
import { copy, isSupportedLang, type Lang, SUPPORTED_LANGUAGES } from '../../lib/i18n';
import type { UserProfileSettings } from '../../lib/types';

interface ProfileSettingsCardProps {
  lang: Lang;
  api: PulseApiClient;
  initialLoading: boolean;
  initialProfile: UserProfileSettings | null;
  onChangeLang: (lang: Lang) => void;
  onDataChanged: () => void;
  onUnauthorized?: () => void;
}

export function ProfileSettingsCard({
  lang,
  api,
  initialLoading,
  initialProfile,
  onChangeLang,
  onDataChanged,
  onUnauthorized,
}: ProfileSettingsCardProps) {
  const t = copy[lang];
  const [profile, setProfile] = useState<UserProfileSettings | null>(initialProfile);
  const [ageDraft, setAgeDraft] = useState(() =>
    initialProfile ? String(initialProfile.age) : '',
  );
  const [syncIntervalDraft, setSyncIntervalDraft] = useState(() =>
    initialProfile ? String(initialProfile.syncIntervalMinutes) : '',
  );
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const mountedRef = useRef(true);
  const apiRef = useRef(api);
  apiRef.current = api;
  const dirtyRef = useRef(false);
  const hydratedRef = useRef(initialProfile !== null);
  const savedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
    };
  }, []);

  useEffect(() => {
    dirtyRef.current = false;
    hydratedRef.current = false;
    setProfileSaving(false);
    setProfileError(null);
    setSavedNotice(false);
  }, [api]);

  useEffect(() => {
    if (initialProfile === null) {
      hydratedRef.current = false;
      dirtyRef.current = false;
      setProfile(null);
      return;
    }
    if (!dirtyRef.current || !hydratedRef.current) {
      hydratedRef.current = true;
      setProfile({ ...initialProfile, language: lang });
      setAgeDraft(String(initialProfile.age));
      setSyncIntervalDraft(String(initialProfile.syncIntervalMinutes));
    }
  }, [initialProfile]);

  useEffect(() => {
    setProfile((prev) => (prev ? { ...prev, language: lang } : prev));
  }, [lang]);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    const activeApi = api;
    if (!profile || profileSaving) return;
    setProfileError(null);
    setProfileSaving(true);
    const parsedAge = Math.min(110, Math.max(10, Math.round(Number(ageDraft) || profile.age || 30)));
    const parsedInterval = Math.min(
      1440,
      Math.max(0, Math.round(syncIntervalDraft.trim() === '' ? 0 : Number(syncIntervalDraft) || 0)),
    );
    const nextProfile: UserProfileSettings = {
      ...profile,
      age: parsedAge,
      syncIntervalMinutes: parsedInterval,
      language: lang,
    };
    try {
      const res = await activeApi.updateSettings(nextProfile);
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      dirtyRef.current = false;
      hydratedRef.current = true;
      setProfile({ ...res.profile, language: lang });
      setAgeDraft(String(res.profile.age));
      setSyncIntervalDraft(String(res.profile.syncIntervalMinutes));
      setSavedNotice(true);
      if (savedTimerRef.current !== null) window.clearTimeout(savedTimerRef.current);
      savedTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setSavedNotice(false);
      }, 2000);
      onDataChanged();
    } catch (err) {
      if (!mountedRef.current || apiRef.current !== activeApi) return;
      if (err instanceof ApiAuthError) {
        onUnauthorized?.();
      } else {
        setProfileError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (mountedRef.current && apiRef.current === activeApi) setProfileSaving(false);
    }
  }

  if (!profile) {
    return initialLoading ? (
      <div className="h-80 animate-pulse rounded-2xl border border-zinc-200/90 bg-white p-5 dark:border-white/8 dark:bg-zinc-900/70" />
    ) : null;
  }

  return (
    <form
      onSubmit={handleSaveProfile}
      className="flex flex-col gap-3 rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5"
    >
      <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
        <Sliders className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-400" />
        {t.profileSection}
      </h3>

      {profileError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-700 dark:text-rose-300">
          {profileError}
        </div>
      )}

      <div className="grid grid-cols-2 items-end gap-3">
        <div>
          <label
            htmlFor="profile-age"
            className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
          >
            {t.age}
          </label>
          <input
            id="profile-age"
            type="number"
            min={10}
            max={110}
            value={ageDraft}
            onChange={(e) => {
              dirtyRef.current = true;
              const val = e.target.value;
              setAgeDraft(val);
              const n = Number(val);
              if (val.trim() !== '' && Number.isFinite(n)) {
                setProfile({ ...profile, age: n });
              }
            }}
            onBlur={() => {
              const fallbackAge = Number.isFinite(profile.age) ? profile.age : 30;
              const clamped = Math.min(
                110,
                Math.max(10, Math.round(Number(ageDraft) || fallbackAge)),
              );
              setAgeDraft(String(clamped));
              setProfile({ ...profile, age: clamped });
            }}
            className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
          />
        </div>
        <div>
          <label
            htmlFor="profile-sex"
            className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
          >
            {t.sex}
          </label>
          <div className="relative">
            <select
              id="profile-sex"
              value={profile.sex}
              onChange={(e) => {
                dirtyRef.current = true;
                setProfile({
                  ...profile,
                  sex: e.target.value as UserProfileSettings['sex'],
                });
              }}
              className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
            >
              <option value="male">{t.male}</option>
              <option value="female">{t.female}</option>
              <option value="other">{t.other}</option>
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 items-end gap-3">
        <div>
          <label
            htmlFor="profile-height"
            className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
          >
            {t.heightCmLabel}
          </label>
          <input
            id="profile-height"
            type="number"
            min={100}
            max={250}
            step="any"
            value={profile.heightCm ?? ''}
            onChange={(e) => {
              dirtyRef.current = true;
              setProfile({
                ...profile,
                heightCm: e.target.value ? Number(e.target.value) : null,
              });
            }}
            placeholder="175 cm"
            className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
          />
        </div>
        <div>
          <label
            htmlFor="profile-weight"
            className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
          >
            {t.weightKgLabel}
          </label>
          <input
            id="profile-weight"
            type="number"
            min={30}
            max={250}
            step="0.1"
            value={profile.weightKg ?? ''}
            onChange={(e) => {
              dirtyRef.current = true;
              setProfile({
                ...profile,
                weightKg: e.target.value ? Number(e.target.value) : null,
              });
            }}
            placeholder="70 kg"
            className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
          />
        </div>
      </div>

      <div>
        <label
          htmlFor="profile-max-hr"
          className="mb-1 block text-xs text-zinc-600 dark:text-zinc-400"
        >
          {t.customMaxHr}
        </label>
        <input
          id="profile-max-hr"
          type="number"
          min={120}
          max={230}
          value={profile.customMaxHr ?? ''}
          onChange={(e) => {
            dirtyRef.current = true;
            setProfile({
              ...profile,
              customMaxHr: e.target.value ? Number(e.target.value) : null,
            });
          }}
          placeholder={`${Math.round(208 - 0.7 * profile.age)} bpm`}
          className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-600 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
        />
      </div>

      <div className={`grid items-end gap-3 ${IS_DEMO_MODE ? 'grid-cols-1' : 'grid-cols-2'}`}>
        <div>
          <label
            htmlFor="profile-sleep-need"
            className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
          >
            {t.baseSleepNeed}
          </label>
          <div className="relative">
            <select
              id="profile-sleep-need"
              value={profile.baseSleepNeedMin}
              onChange={(e) => {
                dirtyRef.current = true;
                setProfile({ ...profile, baseSleepNeedMin: Number(e.target.value) || 450 });
              }}
              className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
            >
              {Array.from({ length: 19 }, (_, idx) => 330 + idx * 15).map((min) => (
                <option key={min} value={min}>
                  {Math.floor(min / 60)}h {String(min % 60).padStart(2, '0')}m
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          </div>
        </div>
        {!IS_DEMO_MODE && (
          <div>
            <label
              htmlFor="profile-sync-interval"
              className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
            >
              {t.syncInterval}
            </label>
            <input
              id="profile-sync-interval"
              type="number"
              min={0}
              max={1440}
              value={syncIntervalDraft}
              onChange={(e) => {
                dirtyRef.current = true;
                const val = e.target.value;
                setSyncIntervalDraft(val);
                const n = Number(val);
                if (val.trim() !== '' && Number.isFinite(n)) {
                  setProfile({ ...profile, syncIntervalMinutes: n });
                }
              }}
              onBlur={() => {
                const clamped = Math.min(
                  1440,
                  Math.max(
                    0,
                    Math.round(
                      syncIntervalDraft.trim() === '' ? 0 : Number(syncIntervalDraft) || 0,
                    ),
                  ),
                );
                setSyncIntervalDraft(String(clamped));
                setProfile({ ...profile, syncIntervalMinutes: clamped });
              }}
              className="h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
            />
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 items-end gap-3">
        <div>
          <label
            htmlFor="profile-step-goal"
            className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
          >
            {t.stepGoalLabel}
          </label>
          <div className="relative">
            <select
              id="profile-step-goal"
              value={profile.stepGoal ?? 8000}
              onChange={(e) => {
                dirtyRef.current = true;
                setProfile({ ...profile, stepGoal: Number(e.target.value) || 8000 });
              }}
              className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
            >
              {Array.from({ length: 35 }, (_, idx) => 3000 + idx * 500).map((n) => (
                <option key={n} value={n}>
                  {n.toLocaleString()} {t.stepsUnit}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          </div>
        </div>
        <div>
          <label
            htmlFor="profile-language"
            className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
          >
            {t.language}
          </label>
          <div className="relative">
            <select
              id="profile-language"
              value={lang}
              onChange={(e) => {
                const next = e.target.value;
                if (isSupportedLang(next)) {
                  onChangeLang(next);
                  setProfile({ ...profile, language: next });
                }
              }}
              className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
            >
              {SUPPORTED_LANGUAGES.map((opt) => (
                <option key={opt.code} value={opt.code}>
                  {opt.nativeLabel}
                </option>
              ))}
            </select>
            <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
          </div>
        </div>
      </div>

      <div>
        <label
          htmlFor="profile-stress-source"
          className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
        >
          {t.stressSourceLabel}
        </label>
        <div className="relative">
          <select
            id="profile-stress-source"
            value={profile.stressSource ?? 'autonomic'}
            onChange={(e) => {
              dirtyRef.current = true;
              const next = e.target.value === 'device' ? 'device' : 'autonomic';
              setProfile({ ...profile, stressSource: next });
            }}
            className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
          >
            <option value="autonomic">{t.stressSourceAutonomic}</option>
            <option value="device">{t.stressSourceDevice}</option>
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
        </div>
        <p className="mt-1 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
          {t.stressSourceHint}
        </p>
      </div>

      <div>
        <label
          htmlFor="profile-weather-city"
          className="mb-1 block text-xs leading-snug text-zinc-600 dark:text-zinc-400"
        >
          {t.weatherCityLabel}
        </label>
        <div className="relative">
          <select
            id="profile-weather-city"
            value={profile.weatherCityId ?? ''}
            onChange={(e) => {
              dirtyRef.current = true;
              const nextCity = e.target.value || null;
              setProfile({
                ...profile,
                weatherCityId: nextCity,
                weatherHeatAdjust: profile.weatherHeatAdjust ?? true,
              });
            }}
            className="h-10 w-full appearance-none rounded-xl border border-zinc-200 bg-zinc-50 pl-3 pr-10 text-sm text-zinc-900 focus:border-emerald-500 focus:bg-white focus:outline-none dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100 dark:focus:border-emerald-400/60 dark:focus:bg-zinc-950"
          >
            <option value="">{t.weatherCityOff}</option>
            {(
              [
                ['TW', t.weatherRegionTw],
                ['CN', t.weatherRegionCn],
                ['ASIA', t.weatherRegionAsia],
                ['WORLD', t.weatherRegionWorld],
              ] as Array<[WeatherCityRegion, string]>
            ).map(([regionCode, regionLabel]) => {
              const cities = WEATHER_CITIES.filter((c: WeatherCity) => c.region === regionCode);
              return (
                <optgroup key={regionCode} label={regionLabel}>
                  {cities.map((c: WeatherCity) => (
                    <option key={c.id} value={c.id}>
                      {lang === 'zh-TW' ? c.nameZhTw : lang === 'zh-CN' ? c.nameZhCn : c.nameEn}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400" />
        </div>
        <p className="mt-1 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
          {t.weatherCityPrivacyHint}
        </p>
        {profile.weatherCityId && (
          <label
            htmlFor="profile-weather-heat-adjust"
            className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300"
          >
            <input
              id="profile-weather-heat-adjust"
              type="checkbox"
              checked={profile.weatherHeatAdjust !== false}
              onChange={(e) => {
                dirtyRef.current = true;
                setProfile({ ...profile, weatherHeatAdjust: e.target.checked });
              }}
              className="h-3.5 w-3.5 rounded border-zinc-300 text-emerald-600 focus:ring-emerald-500 dark:border-white/20 dark:bg-zinc-950"
            />
            <span>{t.weatherHeatAdjustLabel}</span>
          </label>
        )}
      </div>

      <button
        type="submit"
        disabled={profileSaving}
        className="mt-auto flex w-full items-center justify-center gap-1.5 rounded-xl bg-zinc-900 py-2.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
      >
        {profileSaving ? (
          <>
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
            {t.saving}
          </>
        ) : savedNotice ? (
          <>
            <Check className="h-4 w-4 text-emerald-400 dark:text-emerald-600" />
            {t.saved}
          </>
        ) : (
          t.saveProfile
        )}
      </button>
    </form>
  );
}
