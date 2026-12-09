import { copy, Lang } from '../lib/i18n';
import { TrendsResponse } from '../lib/types';
import { BaselineLineChart, RecoveryStrainChart } from './Charts';

interface TrendsViewProps {
  lang: Lang;
  trends: TrendsResponse | null;
  days: number;
  onChangeDays: (days: number) => void;
}

export function TrendsView({ lang, trends, days, onChangeDays }: TrendsViewProps) {
  const t = copy[lang];

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold text-zinc-100">{t.trendsTitle}</h2>
        <div className="flex gap-1 rounded-xl bg-zinc-900 p-1 ring-1 ring-white/8">
          {[7, 30, 60].map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => onChangeDays(d)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                days === d
                  ? 'bg-zinc-800 text-zinc-50'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {d}D
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Recovery vs Strain (Hero full-width chart on desktop) */}
        <div className="rounded-2xl border border-white/8 bg-zinc-900/70 p-4 md:p-5 lg:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-zinc-300">{t.recoveryStrainTitle}</h3>
            <div className="flex items-center gap-3 text-[10px] text-zinc-400">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm bg-emerald-400/70" />
                {t.recovery}
              </span>
              <span className="flex items-center gap-1">
                <span className="h-0.5 w-3 bg-cyan-400" />
                {t.strain}
              </span>
            </div>
          </div>
          <div className="mt-3">
            <RecoveryStrainChart points={trends?.points ?? []} />
          </div>
        </div>

        {/* HRV Trend */}
        <div className="rounded-2xl border border-white/8 bg-zinc-900/70 p-4 md:p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-zinc-300">{t.hrvTrendTitle}</h3>
            {trends?.hrvBaselineMean != null && (
              <span className="shrink-0 text-[11px] font-medium text-emerald-400">
                μ {trends.hrvBaselineMean} ms
                {trends.hrvBaselineStd != null ? ` ± ${trends.hrvBaselineStd}` : ''}
              </span>
            )}
          </div>
          <div className="mt-3">
            <BaselineLineChart
              points={(trends?.points ?? []).map((p) => ({ date: p.date, value: p.hrvMs }))}
              mean={trends?.hrvBaselineMean ?? null}
              std={trends?.hrvBaselineStd ?? null}
              color="#34d399"
              unit="ms"
            />
          </div>
        </div>

        {/* RHR Trend */}
        <div className="rounded-2xl border border-white/8 bg-zinc-900/70 p-4 md:p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-zinc-300">{t.rhrTrendTitle}</h3>
            {trends?.rhrBaselineMean != null && (
              <span className="shrink-0 text-[11px] font-medium text-rose-400">
                μ {trends.rhrBaselineMean} bpm
                {trends.rhrBaselineStd != null ? ` ± ${trends.rhrBaselineStd}` : ''}
              </span>
            )}
          </div>
          <div className="mt-3">
            <BaselineLineChart
              points={(trends?.points ?? []).map((p) => ({ date: p.date, value: p.restingHrBpm }))}
              mean={trends?.rhrBaselineMean ?? null}
              std={trends?.rhrBaselineStd ?? null}
              color="#fb7185"
              unit="bpm"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
