import { memo } from 'react';
import { formatMinutes, type Lang, useCopy } from '../../lib/i18n';
import type { DailyOverview } from '../../lib/types';
import { InfoTip } from '../InfoTip';
import { Card } from '../ui';

interface RecoveryBreakdownCardProps {
  lang: Lang;
  data: DailyOverview;
}

export const RecoveryBreakdownCard = memo(function RecoveryBreakdownCard({
  lang,
  data,
}: RecoveryBreakdownCardProps) {
  const t = useCopy(lang);

  // Mirror packages/core/src/analytics/recovery.ts asymmetric warm-up weighting:
  // when one physiological baseline is established (>= 3d) and the other is still < 3d,
  // omit the unestablished placeholder from active weights so percentages match the gauge.
  const hrvEstablished =
    data.recovery.hrvComponent != null && (data.recovery.hrvBaseline?.count ?? 0) >= 3;
  const rhrEstablished =
    data.recovery.rhrComponent != null && (data.recovery.rhrBaseline?.count ?? 0) >= 3;
  const includeHrvWeight =
    data.recovery.hrvComponent != null && (hrvEstablished || !rhrEstablished);
  const includeRhrWeight =
    data.recovery.rhrComponent != null && (rhrEstablished || !hrvEstablished);

  const rawRows = [
    {
      key: 'hrv',
      label: t.hrvContrib,
      value: data.recovery.hrvComponent,
      includedInScore: includeHrvWeight,
      rawWeight: 0.45,
      color: 'bg-emerald-500 dark:bg-emerald-400',
      detail:
        data.hrvMs != null ? (
          <>
            <span className="font-medium text-zinc-700 dark:text-zinc-200">{data.hrvMs} ms</span>
            {data.recovery.hrvBaseline ? (
              <>
                {' '}
                vs {t.baselineShort} {data.recovery.hrvBaseline.mean} ms
                {data.recovery.hrvDeltaPct != null && (
                  <span
                    className={`ml-1 font-medium ${
                      data.recovery.hrvDeltaPct >= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    ({data.recovery.hrvDeltaPct >= 0 ? '+' : ''}
                    {data.recovery.hrvDeltaPct}%)
                  </span>
                )}
              </>
            ) : null}
          </>
        ) : null,
    },
    {
      key: 'rhr',
      label: t.rhrContrib,
      value: data.recovery.rhrComponent,
      includedInScore: includeRhrWeight,
      rawWeight: 0.3,
      color: 'bg-rose-500 dark:bg-rose-400',
      detail:
        data.restingHrBpm != null ? (
          <>
            <span className="font-medium text-zinc-700 dark:text-zinc-200">
              {data.restingHrBpm} bpm
            </span>
            {data.recovery.rhrBaseline ? (
              <>
                {' '}
                vs {t.baselineShort} {data.recovery.rhrBaseline.mean} bpm
                {data.recovery.rhrDeltaBpm != null && (
                  <span
                    className={`ml-1 font-medium ${
                      data.recovery.rhrDeltaBpm <= 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : 'text-amber-600 dark:text-amber-400'
                    }`}
                  >
                    ({data.recovery.rhrDeltaBpm > 0 ? '+' : ''}
                    {data.recovery.rhrDeltaBpm} bpm)
                  </span>
                )}
              </>
            ) : null}
          </>
        ) : null,
    },
    {
      key: 'sleep',
      label: t.sleepContrib,
      value: data.recovery.sleepComponent,
      includedInScore: data.recovery.sleepComponent != null,
      rawWeight: 0.25,
      color: 'bg-indigo-500 dark:bg-indigo-400',
      detail:
        data.sleep.durationMin > 0 ? (
          <>
            <span className="font-medium text-zinc-700 dark:text-zinc-200">
              {formatMinutes(data.sleep.durationMin)}
            </span>
            {' / '}
            {t.sleepNeedShort} {formatMinutes(data.sleep.sleepNeedMin)}
            {' · '}
            {t.deepRemLabel} {data.sleep.restorativePct}%
          </>
        ) : null,
    },
  ];
  const activeWeightSum = rawRows.reduce(
    (sum, r) => sum + (r.includedInScore ? r.rawWeight : 0),
    0,
  );

  return (
    <Card className="flex h-full flex-col justify-between">
      <div>
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold tracking-tight text-zinc-800 dark:text-zinc-200">
          <span>{t.recoveryBreakdown}</span>
          <InfoTip text={t.tipRecoveryBreakdown} align="left" />
        </h3>
        <div className="mt-3.5 space-y-3.5">
          {rawRows.map((row) => {
            const weightPct =
              row.includedInScore && activeWeightSum > 0
                ? Math.round((row.rawWeight / activeWeightSum) * 100)
                : null;
            return (
              <div key={row.key} className="space-y-1">
                <div className="flex items-baseline justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-baseline gap-1.5 text-zinc-700 dark:text-zinc-300">
                    <span className="truncate">{row.label}</span>
                    {weightPct != null && (
                      <span className="shrink-0 text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
                        {t.weightShort}
                        {weightPct}%
                      </span>
                    )}
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                    {row.value != null ? `${row.value}%` : '—'}
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                  <div
                    className={`h-full rounded-full ${row.color}`}
                    style={{ width: `${row.value ?? 0}%` }}
                  />
                </div>
                {row.detail && (
                  <div className="text-[11px] tabular-nums text-zinc-500 dark:text-zinc-400">
                    {row.detail}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {(data.recovery.spo2Penalty > 0 ||
        (data.recovery.score != null &&
          (data.recovery.notes.includes('no_hrv') ||
            data.recovery.notes.includes('jet_lag_protected')))) && (
        <div className="mt-3 space-y-1.5">
          {data.recovery.spo2Penalty > 0 && (
            <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
              {t.spo2PenaltyNote
                .replace('{val}', String(data.spo2Avg ?? '—'))
                .replace('{pts}', String(data.recovery.spo2Penalty))}
            </p>
          )}
          {data.recovery.score != null && data.recovery.notes.includes('no_hrv') && (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{t.noHrvNote}</p>
          )}
          {data.recovery.score != null && data.recovery.notes.includes('jet_lag_protected') && (
            <p className="text-[11px] font-medium text-sky-700 dark:text-sky-400">
              {t.jetLagRecoveryNote}
            </p>
          )}
        </div>
      )}
    </Card>
  );
});
