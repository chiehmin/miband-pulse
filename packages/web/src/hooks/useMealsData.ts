import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiAuthError, type PulseApiClient } from '../lib/api';
import type { DailyNutritionSummary, MealLogRecord, MealsDayResponse } from '../lib/types';

const MAX_CACHED_DAYS = 30;

const EMPTY_SUMMARY: DailyNutritionSummary = {
  mealCount: 0,
  calories: 0,
  proteinG: 0,
  carbsG: 0,
  fatG: 0,
  hasCalories: false,
  hasMacros: false,
};

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function monthKey(year: number, monthIndex0: number): string {
  return `${year}-${pad2(monthIndex0 + 1)}`;
}

function monthBounds(year: number, monthIndex0: number): { from: string; to: string } {
  const lastDay = new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
  const ym = monthKey(year, monthIndex0);
  return { from: `${ym}-01`, to: `${ym}-${pad2(lastDay)}` };
}

const EMPTY_MEAL_DATES: Record<string, number> = {};

interface UseMealsDataOptions {
  api: PulseApiClient | null;
  activeDate: string;
  onSessionExpired: () => void;
}

interface LoadedMealsDay {
  api: PulseApiClient;
  date: string;
  meals: MealLogRecord[];
  summary: DailyNutritionSummary;
  error: string | null;
}

export function useMealsData({ api, activeDate, onSessionExpired }: UseMealsDataOptions) {
  const [loaded, setLoaded] = useState<LoadedMealsDay | null>(null);
  const [fetching, setFetching] = useState(false);
  const [mealDatesState, setMealDatesState] = useState<{
    api: PulseApiClient | null;
    counts: Record<string, number>;
  }>({ api: null, counts: EMPTY_MEAL_DATES });
  const [mealsRevision, setMealsRevision] = useState(0);

  const apiRef = useRef<PulseApiClient | null>(api);
  apiRef.current = api;
  const activeDateRef = useRef(activeDate);
  activeDateRef.current = activeDate;
  const onSessionExpiredRef = useRef(onSessionExpired);
  onSessionExpiredRef.current = onSessionExpired;

  const dayCacheRef = useRef<Map<string, MealsDayResponse>>(new Map());
  const loadedMonthsRef = useRef<Set<string>>(new Set());
  const monthReqIdRef = useRef<Map<string, number>>(new Map());
  const monthControllersRef = useRef<Map<string, AbortController>>(new Map());
  const monthSeqRef = useRef(0);
  const dayReqIdRef = useRef(0);
  const dayAbortRef = useRef<AbortController | null>(null);

  const putDayCache = useCallback((date: string, res: MealsDayResponse) => {
    const cache = dayCacheRef.current;
    cache.delete(date);
    cache.set(date, res);
    if (cache.size > MAX_CACHED_DAYS) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }, []);

  const abortAllMonthRequests = useCallback(() => {
    monthSeqRef.current += 1;
    monthReqIdRef.current.clear();
    for (const ctrl of monthControllersRef.current.values()) {
      ctrl.abort();
    }
    monthControllersRef.current.clear();
  }, []);

  const abortMonthRequest = useCallback((key: string) => {
    monthSeqRef.current += 1;
    monthReqIdRef.current.delete(key);
    const ctrl = monthControllersRef.current.get(key);
    if (ctrl) {
      ctrl.abort();
      monthControllersRef.current.delete(key);
    }
  }, []);

  const resetMealsState = useCallback(() => {
    dayReqIdRef.current += 1;
    dayAbortRef.current?.abort();
    dayAbortRef.current = null;
    dayCacheRef.current.clear();
    loadedMonthsRef.current.clear();
    abortAllMonthRequests();
    setLoaded(null);
    setFetching(false);
    setMealDatesState({ api: null, counts: EMPTY_MEAL_DATES });
  }, [abortAllMonthRequests]);

  const loadDay = useCallback(
    async (date: string, options?: { bypassCache?: boolean }) => {
      const activeApi = apiRef.current;
      dayReqIdRef.current += 1;
      const reqId = dayReqIdRef.current;
      dayAbortRef.current?.abort();
      dayAbortRef.current = null;

      if (!activeApi || !date) {
        setLoaded(null);
        setFetching(false);
        return;
      }

      const cached = !options?.bypassCache ? dayCacheRef.current.get(date) : undefined;
      if (cached) {
        putDayCache(date, cached);
        setLoaded({ api: activeApi, date, meals: cached.meals, summary: cached.summary, error: null });
        setFetching(false);
        return;
      }

      setLoaded(null);
      setFetching(true);

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      dayAbortRef.current = controller;

      try {
        const res = await activeApi.getMealsByDate(date, controller?.signal);
        if (reqId !== dayReqIdRef.current || apiRef.current !== activeApi) return;
        putDayCache(date, res);
        setLoaded({ api: activeApi, date, meals: res.meals, summary: res.summary, error: null });
      } catch (err) {
        if (
          reqId !== dayReqIdRef.current ||
          apiRef.current !== activeApi ||
          Boolean(controller?.signal.aborted)
        ) {
          return;
        }
        if (err instanceof ApiAuthError) {
          onSessionExpiredRef.current();
          return;
        }
        setLoaded({
          api: activeApi,
          date,
          meals: [],
          summary: EMPTY_SUMMARY,
          error: err instanceof Error ? err.message : String(err),
        });
      } finally {
        if (reqId === dayReqIdRef.current && apiRef.current === activeApi) {
          setFetching(false);
        }
      }
    },
    [putDayCache],
  );

  const ensureMealMonth = useCallback(
    async (year: number, monthIndex0: number, options?: { force?: boolean }) => {
      const activeApi = apiRef.current;
      if (!activeApi) return;
      const key = monthKey(year, monthIndex0);
      if (!options?.force && loadedMonthsRef.current.has(key)) return;

      abortMonthRequest(key);
      const reqId = ++monthSeqRef.current;
      monthReqIdRef.current.set(key, reqId);
      loadedMonthsRef.current.add(key);

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      if (controller) monthControllersRef.current.set(key, controller);
      const { from, to } = monthBounds(year, monthIndex0);

      try {
        const res = await activeApi.getMealDates(from, to, controller?.signal);
        if (apiRef.current !== activeApi || monthReqIdRef.current.get(key) !== reqId) return;
        setMealDatesState((prev) => {
          const next = prev.api === activeApi ? { ...prev.counts } : {};
          const prefix = `${key}-`;
          for (const k of Object.keys(next)) {
            if (k.startsWith(prefix)) delete next[k];
          }
          for (const [d, cnt] of Object.entries(res.counts)) {
            if (cnt > 0) next[d] = cnt;
          }
          return { api: activeApi, counts: next };
        });
      } catch (err) {
        if (apiRef.current !== activeApi || monthReqIdRef.current.get(key) !== reqId) return;
        loadedMonthsRef.current.delete(key);
        if (Boolean(controller?.signal.aborted)) return;
        if (err instanceof ApiAuthError) {
          onSessionExpiredRef.current();
        }
      } finally {
        if (controller && monthControllersRef.current.get(key) === controller) {
          monthControllersRef.current.delete(key);
        }
      }
    },
    [abortMonthRequest],
  );

  useEffect(() => {
    resetMealsState();
    return () => {
      dayReqIdRef.current += 1;
      dayAbortRef.current?.abort();
      abortAllMonthRequests();
    };
  }, [api, resetMealsState, abortAllMonthRequests]);

  useEffect(() => {
    if (!api) return;
    if (!activeDate) {
      dayReqIdRef.current += 1;
      dayAbortRef.current?.abort();
      setLoaded(null);
      setFetching(false);
      return;
    }
    void loadDay(activeDate);
    const m = /^(\d{4})-(\d{2})/.exec(activeDate);
    if (m) {
      void ensureMealMonth(Number(m[1]), Number(m[2]) - 1);
    }
  }, [api, activeDate, ensureMealMonth, loadDay]);

  const notifyMealsMutated = useCallback(
    (affectedDates?: readonly string[], clearAll = false) => {
      const activeApi = apiRef.current;
      const invalidateAll = clearAll || !affectedDates || affectedDates.length === 0;
      if (invalidateAll) {
        dayReqIdRef.current += 1;
        dayAbortRef.current?.abort();
        dayAbortRef.current = null;
        dayCacheRef.current.clear();
        loadedMonthsRef.current.clear();
        abortAllMonthRequests();
        setMealDatesState({ api: activeApi, counts: EMPTY_MEAL_DATES });
      } else {
        setMealDatesState((prev) => {
          if (prev.api !== activeApi) return { api: activeApi, counts: EMPTY_MEAL_DATES };
          const next = { ...prev.counts };
          for (const d of affectedDates) delete next[d];
          return { api: activeApi, counts: next };
        });
        for (const d of affectedDates) {
          dayCacheRef.current.delete(d);
          const m = /^(\d{4})-(\d{2})/.exec(d);
          if (m) {
            const key = `${m[1]}-${m[2]}`;
            loadedMonthsRef.current.delete(key);
            abortMonthRequest(key);
          }
        }
      }
      setMealsRevision((r) => r + 1);

      const cur = activeDateRef.current;
      if (clearAll) {
        if (activeApi && cur) {
          setLoaded({ api: activeApi, date: cur, meals: [], summary: EMPTY_SUMMARY, error: null });
        } else {
          setLoaded(null);
        }
        setFetching(false);
        return;
      }
      if (cur && activeApi) {
        void loadDay(cur, { bypassCache: true });
        const m = /^(\d{4})-(\d{2})/.exec(cur);
        if (m) {
          void ensureMealMonth(Number(m[1]), Number(m[2]) - 1, { force: true });
        }
      }
    },
    [abortAllMonthRequests, abortMonthRequest, ensureMealMonth, loadDay],
  );

  // Derive current-day values synchronously from `(api, activeDate)` so neither a cold-boot
  // transition nor an uncached day/account switch ever commits a 1-frame empty/stale flash.
  const isCurrent = Boolean(api && activeDate && loaded?.api === api && loaded.date === activeDate);
  const meals = isCurrent && loaded ? loaded.meals : [];
  const summary = isCurrent && loaded ? loaded.summary : EMPTY_SUMMARY;
  const error = isCurrent && loaded ? loaded.error : null;
  const loading = fetching || Boolean(api && activeDate && !isCurrent);
  const mealDates = api && mealDatesState.api === api ? mealDatesState.counts : EMPTY_MEAL_DATES;

  return {
    meals,
    summary,
    loading,
    error,
    mealDates,
    mealsRevision,
    ensureMealMonth,
    notifyMealsMutated,
    resetMealsState,
  };
}
