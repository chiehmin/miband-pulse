import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { type Lang, useCopy } from '../../lib/i18n';
import type { CardioFitnessTrendPoint } from '../../lib/types';
import { InfoTip } from '../InfoTip';
import {
  findNearestIndex,
  pointerToSvgX,
  tooltipStyleForRatio,
  useChartWidth,
  useDismissOutside,
} from './chartUtils';

export type CardioTrendMetric = 'vo2' | 'efficiency';

interface CardioFitnessTrendChartProps {
  lang: Lang;
  points: CardioFitnessTrendPoint[];
  normMid?: number | null;
  defaultMetric?: CardioTrendMetric;
}

function formatPace(secPerKm: number): string {
  if (!Number.isFinite(secPerKm) || secPerKm <= 0) return '—';
  const rounded = Math.round(secPerKm);
  const min = Math.floor(rounded / 60);
  const sec = rounded % 60;
  return `${min}'${String(sec).padStart(2, '0')}"/km`;
}

export const CardioFitnessTrendChart = memo(function CardioFitnessTrendChart({
  lang,
  points,
  normMid = null,
  defaultMetric = 'vo2',
}: CardioFitnessTrendChartProps) {
  const t = useCopy(lang);
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const containerRef = useRef<HTMLDivElement>(null);
  const suppressedTouchRef = useRef<{ x: number; y: number } | null>(null);
  const [metric, setMetric] = useState<CardioTrendMetric>(defaultMetric);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  const validPoints = useMemo(
    () =>
      points.filter(
        (p) =>
          Number.isFinite(p.startTime) &&
          Number.isFinite(p.estimatedVo2) &&
          Number.isFinite(p.smoothedVo2) &&
          Number.isFinite(p.aerobicEfficiency) &&
          p.aerobicEfficiency > 0,
      ),
    [points],
  );

  useEffect(() => {
    setActiveIdx(null);
  }, [validPoints, metric]);
  useDismissOutside(containerRef, activeIdx !== null, () => setActiveIdx(null));

  const hasEnoughPoints = validPoints.length >= 2;
  const W = useChartWidth(containerRef, hasEnoughPoints, 460);
  const H = 148;
  const padX = 40;
  const padR = 12;
  const padY = 16;

  const stats = useMemo(() => {
    if (validPoints.length < 2) return null;
    const first = validPoints[0];
    const last = validPoints[validPoints.length - 1];
    const vo2Delta = Math.round((last.smoothedVo2 - first.smoothedVo2) * 10) / 10;
    const avgEff =
      Math.round(
        (validPoints.reduce((acc, p) => acc + p.aerobicEfficiency, 0) / validPoints.length) * 100,
      ) / 100;
    const effDeltaPct =
      first.aerobicEfficiency > 0
        ? Math.round(
            ((last.aerobicEfficiency - first.aerobicEfficiency) / first.aerobicEfficiency) * 1000,
          ) / 10
        : 0;
    return { vo2Delta, avgEff, effDeltaPct };
  }, [validPoints]);

  const geometry = useMemo(() => {
    if (validPoints.length < 2) return null;
    const minTs = validPoints[0].startTime;
    const maxTs = validPoints[validPoints.length - 1].startTime;
    const useTimeAxis = maxTs > minTs;
    const plotW = W - padX - padR;

    const toX = (idx: number) =>
      useTimeAxis
        ? padX + ((validPoints[idx].startTime - minTs) / (maxTs - minTs)) * plotW
        : padX + (idx / (validPoints.length - 1)) * plotW;

    const allIndices = validPoints.map((_, i) => i);

    if (metric === 'vo2') {
      const vals = validPoints.flatMap((p) => [p.estimatedVo2, p.smoothedVo2]);
      const rawMin = Math.min(...vals);
      const rawMax = Math.max(...vals);
      let minV = Math.max(15, Math.floor(rawMin - 1.5));
      let maxV = Math.ceil(rawMax + 1.5);
      if (maxV - minV < 6) {
        const mid = (rawMin + rawMax) / 2;
        minV = Math.max(15, Math.floor(mid - 3));
        maxV = minV + 6;
      }
      const spanV = Math.max(4, maxV - minV);
      const toY = (v: number) => {
        const clampedV = Math.max(minV, Math.min(maxV, v));
        return H - padY - ((clampedV - minV) / spanV) * (H - padY * 2);
      };

      const smoothPath = validPoints
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(p.smoothedVo2).toFixed(1)}`)
        .join(' ');
      const rawPath = validPoints
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(p.estimatedVo2).toFixed(1)}`)
        .join(' ');
      const areaPath = `${smoothPath} L ${toX(validPoints.length - 1).toFixed(1)} ${(H - padY).toFixed(1)} L ${toX(0).toFixed(1)} ${(H - padY).toFixed(1)} Z`;

      const midTick = Math.round(((minV + maxV) / 2) * 10) / 10;
      const refLine =
        normMid != null && Number.isFinite(normMid) && normMid >= minV && normMid <= maxV
          ? normMid
          : null;

      return {
        toX,
        toY,
        allIndices,
        primaryPath: smoothPath,
        secondaryPath: rawPath,
        areaPath,
        refLine,
        ticks: [minV, midTick, maxV],
        formatTick: (v: number) => (Number.isInteger(v) ? String(v) : v.toFixed(1)),
      };
    }

    // Aerobic efficiency (m/beat)
    const vals = validPoints.map((p) => p.aerobicEfficiency);
    const rawMin = Math.min(...vals);
    const rawMax = Math.max(...vals);
    const pad = Math.max(0.04, (rawMax - rawMin) * 0.22);
    let minV = Math.max(0.2, Math.floor((rawMin - pad) * 20) / 20);
    let maxV = Math.ceil((rawMax + pad) * 20) / 20;
    if (maxV - minV < 0.16) {
      const mid = (rawMin + rawMax) / 2;
      minV = Math.max(0.2, Math.floor((mid - 0.08) * 20) / 20);
      maxV = Math.round((minV + 0.16) * 100) / 100;
    }
    const spanV = Math.max(0.1, maxV - minV);
    const toY = (v: number) => {
      const clampedV = Math.max(minV, Math.min(maxV, v));
      return H - padY - ((clampedV - minV) / spanV) * (H - padY * 2);
    };

    const effPath = validPoints
      .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(p.aerobicEfficiency).toFixed(1)}`)
      .join(' ');
    const areaPath = `${effPath} L ${toX(validPoints.length - 1).toFixed(1)} ${(H - padY).toFixed(1)} L ${toX(0).toFixed(1)} ${(H - padY).toFixed(1)} Z`;

    const midTick = Math.round(((minV + maxV) / 2) * 100) / 100;
    const avgEff = stats?.avgEff ?? null;

    return {
      toX,
      toY,
      allIndices,
      primaryPath: effPath,
      secondaryPath: null as string | null,
      areaPath,
      refLine: avgEff != null && Number.isFinite(avgEff) ? avgEff : null,
      ticks: [minV, midTick, maxV],
      formatTick: (v: number) => v.toFixed(2),
    };
  }, [validPoints, metric, normMid, stats, W]);

  if (!geometry || !stats) return null;

  const { toX, toY, allIndices, primaryPath, secondaryPath, areaPath, refLine, ticks, formatTick } =
    geometry;
  const accentColor = metric === 'vo2' ? '#10b981' : '#06b6d4';
  const gradId = `cardio-trend-grad-${metric}-${uid}`;

  const activePoint = activeIdx != null ? validPoints[activeIdx] : null;
  const ax = activeIdx != null ? toX(activeIdx) : 0;
  const ay = activePoint
    ? toY(metric === 'vo2' ? activePoint.smoothedVo2 : activePoint.aerobicEfficiency)
    : 0;

  function handlePointer(e: ReactPointerEvent<SVGSVGElement>, isTap = false) {
    if (!isTap && suppressedTouchRef.current) {
      const dx = Math.abs(e.clientX - suppressedTouchRef.current.x);
      const dy = Math.abs(e.clientY - suppressedTouchRef.current.y);
      if (dx < 6 && dy < 6) return;
      suppressedTouchRef.current = null;
    }
    const x = pointerToSvgX(e, W);
    const nextIdx = findNearestIndex(x, allIndices, toX);
    if (isTap && e.pointerType !== 'mouse' && activeIdx === nextIdx) {
      suppressedTouchRef.current = { x: e.clientX, y: e.clientY };
      setActiveIdx(null);
      return;
    }
    suppressedTouchRef.current = null;
    setActiveIdx(nextIdx);
  }

  const deltaTone = (delta: number, threshold: number) =>
    delta >= threshold
      ? 'text-emerald-600 dark:text-emerald-400'
      : delta <= -threshold
        ? 'text-rose-600 dark:text-rose-400'
        : 'text-zinc-500 dark:text-zinc-400';

  return (
    <div className="mt-4 border-t border-zinc-200/80 pt-3.5 dark:border-white/8">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-200">
          <span className="truncate">{t.cardioTrendTitle}</span>
          <InfoTip text={t.tipCardioTrend} align="left" />
        </div>
        <div
          role="group"
          aria-label={t.cardioTrendTitle}
          className="flex shrink-0 gap-0.5 rounded-lg bg-zinc-100 p-0.5 dark:bg-zinc-950/80"
        >
          <button
            type="button"
            aria-pressed={metric === 'vo2'}
            onClick={() => setMetric('vo2')}
            className={`whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
              metric === 'vo2'
                ? 'bg-white text-emerald-700 shadow-xs dark:bg-zinc-800 dark:text-emerald-300 dark:shadow-none'
                : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
            }`}
          >
            {t.cardioTrendTabVo2}
          </button>
          <button
            type="button"
            aria-pressed={metric === 'efficiency'}
            onClick={() => setMetric('efficiency')}
            className={`whitespace-nowrap rounded-md px-2 py-0.5 text-[11px] font-medium transition ${
              metric === 'efficiency'
                ? 'bg-white text-cyan-700 shadow-xs dark:bg-zinc-800 dark:text-cyan-300 dark:shadow-none'
                : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200'
            }`}
          >
            {t.cardioTrendTabEfficiency}
          </button>
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
        {metric === 'vo2' ? (
          <>
            <div className="flex min-w-0 items-center gap-2.5 text-[10px] text-zinc-500 dark:text-zinc-400">
              <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                <span className="h-0.5 w-3 rounded-full bg-emerald-500 dark:bg-emerald-400" />
                {t.cardioTrendEwmaLabel}
              </span>
              <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                <span className="h-2 w-2 rounded-full bg-emerald-500/45 dark:bg-emerald-400/50" />
                {t.cardioTrendSessionLabel}
              </span>
            </div>
            <span className="shrink-0 whitespace-nowrap tabular-nums text-zinc-500 dark:text-zinc-400">
              {validPoints.length}{' '}
              {validPoints[0]?.method === 'walking_calibrated'
                ? t.cardioTrendWalksUnit
                : t.cardioTrendSessionsUnit}
              <span className="mx-1 text-zinc-300 dark:text-zinc-600">·</span>
              <span className={`font-semibold ${deltaTone(stats.vo2Delta, 0.2)}`}>
                {stats.vo2Delta > 0 ? `+${stats.vo2Delta.toFixed(1)}` : stats.vo2Delta.toFixed(1)}
              </span>
            </span>
          </>
        ) : (
          <>
            <div className="flex min-w-0 items-center gap-2.5 text-[10px] text-zinc-500 dark:text-zinc-400">
              <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                <span className="h-0.5 w-3 rounded-full bg-cyan-500 dark:bg-cyan-400" />
                m/beat
              </span>
              <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
                <span className="w-3 border-t border-dashed border-cyan-500/60" />
                {t.cardioTrendAvgLabel}
              </span>
            </div>
            <span className="shrink-0 whitespace-nowrap tabular-nums text-zinc-500 dark:text-zinc-400">
              {stats.avgEff.toFixed(2)} m/beat
              <span className="mx-1 text-zinc-300 dark:text-zinc-600">·</span>
              <span className={`font-semibold ${deltaTone(stats.effDeltaPct, 1.0)}`}>
                {stats.effDeltaPct > 0
                  ? `+${stats.effDeltaPct.toFixed(1)}%`
                  : `${stats.effDeltaPct.toFixed(1)}%`}
              </span>
            </span>
          </>
        )}
      </div>

      <div ref={containerRef} data-no-swipe="true" data-no-ptr="true" className="relative mt-2 pt-1">
        {activePoint && (
          <div
            className="pointer-events-none absolute -top-1 z-20 max-w-full rounded-lg border border-zinc-200/90 bg-white/95 px-2.5 py-1.5 text-[11px] leading-snug tabular-nums text-zinc-800 shadow-md backdrop-blur dark:border-white/15 dark:bg-zinc-900/95 dark:text-zinc-100"
            style={tooltipStyleForRatio(ax / W)}
          >
            <div className="flex items-center gap-1.5 whitespace-nowrap">
              <span className="font-medium text-zinc-500 dark:text-zinc-400">
                {activePoint.date.slice(5)}
              </span>
              <span className="text-zinc-300 dark:text-zinc-600">·</span>
              <span>{(activePoint.distanceM / 1000).toFixed(1)} km</span>
              <span className="text-zinc-300 dark:text-zinc-600">·</span>
              <span>{formatPace(activePoint.avgPaceSecPerKm)}</span>
              <span className="text-zinc-300 dark:text-zinc-600">·</span>
              <span>{activePoint.avgHr} bpm</span>
              {activePoint.weatherTempC != null && Number.isFinite(activePoint.weatherTempC) && (
                <>
                  <span className="text-zinc-300 dark:text-zinc-600">·</span>
                  <span
                    className={
                      activePoint.heatStressLevel === 'hot' ||
                      activePoint.heatStressLevel === 'extreme'
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-sky-600 dark:text-sky-400'
                    }
                  >
                    {Math.round(activePoint.weatherTempC)}°C
                  </span>
                </>
              )}
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap">
              {metric === 'vo2' ? (
                <>
                  <strong className="text-emerald-700 dark:text-emerald-400">
                    VO₂ {activePoint.estimatedVo2.toFixed(1)}
                  </strong>
                  <span className="text-zinc-400 dark:text-zinc-500">
                    ({t.cardioTrendEwmaLabel} {activePoint.smoothedVo2.toFixed(1)})
                  </span>
                  {activePoint.heatAdjusted && (
                    <span className="text-[10px] font-medium text-amber-600 dark:text-amber-400">
                      {t.weatherHeatAdjTag}
                    </span>
                  )}
                  <span className="text-zinc-300 dark:text-zinc-600">·</span>
                  <span className="text-cyan-700 dark:text-cyan-400">
                    {activePoint.aerobicEfficiency.toFixed(2)} m/beat
                  </span>
                </>
              ) : (
                <>
                  <strong className="text-cyan-700 dark:text-cyan-400">
                    {activePoint.aerobicEfficiency.toFixed(2)} m/beat
                  </strong>
                  <span className="text-zinc-300 dark:text-zinc-600">·</span>
                  <span className="text-emerald-700 dark:text-emerald-400">
                    VO₂ {activePoint.estimatedVo2.toFixed(1)}
                  </span>
                </>
              )}
            </div>
          </div>
        )}

        <svg
          viewBox={`0 0 ${W} ${H + 18}`}
          onPointerMove={(e) => handlePointer(e, false)}
          onPointerDown={(e) => handlePointer(e, true)}
          onPointerUp={() => {
            suppressedTouchRef.current = null;
          }}
          onPointerLeave={(e) => {
            if (e.pointerType === 'mouse') setActiveIdx(null);
          }}
          onPointerCancel={() => {
            suppressedTouchRef.current = null;
            setActiveIdx(null);
          }}
          className="block w-full cursor-crosshair touch-pan-y overflow-visible select-none"
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={accentColor} stopOpacity="0.22" />
              <stop offset="100%" stopColor={accentColor} stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {ticks.map((tick) => (
            <g key={`grid-${tick}`}>
              <line
                x1={padX}
                y1={toY(tick)}
                x2={W - padR}
                y2={toY(tick)}
                stroke="var(--chart-grid)"
                strokeDasharray="3 4"
              />
              <text x={2} y={toY(tick) + 4} fill="var(--chart-axis)" fontSize="11">
                {formatTick(tick)}
              </text>
            </g>
          ))}

          {refLine != null && (
            <line
              x1={padX}
              y1={toY(refLine)}
              x2={W - padR}
              y2={toY(refLine)}
              stroke={accentColor}
              strokeOpacity="0.45"
              strokeDasharray="4 4"
            />
          )}

          <path d={areaPath} fill={`url(#${gradId})`} />

          {secondaryPath && (
            <path
              d={secondaryPath}
              fill="none"
              stroke={accentColor}
              strokeOpacity="0.28"
              strokeWidth="1.25"
              strokeDasharray="2 3"
              strokeLinejoin="round"
            />
          )}

          <path
            d={primaryPath}
            fill="none"
            stroke={accentColor}
            strokeWidth="2.3"
            strokeLinejoin="round"
            strokeLinecap="round"
          />

          {metric === 'vo2' &&
            validPoints.map((p, idx) => (
              <circle
                key={`raw-${p.date}-${p.startTime}`}
                cx={toX(idx)}
                cy={toY(p.estimatedVo2)}
                r="3.2"
                fill={accentColor}
                fillOpacity={idx === activeIdx ? 0.9 : 0.42}
              />
            ))}

          {validPoints.map((p, idx) => (
            <circle
              key={`pt-${p.date}-${p.startTime}`}
              cx={toX(idx)}
              cy={toY(metric === 'vo2' ? p.smoothedVo2 : p.aerobicEfficiency)}
              r={metric === 'vo2' ? 2.6 : 3.2}
              fill={accentColor}
            />
          ))}

          {activePoint && (
            <g className="pointer-events-none">
              <line
                x1={ax}
                y1={padY}
                x2={ax}
                y2={H - padY}
                stroke={accentColor}
                strokeOpacity="0.4"
                strokeDasharray="3 3"
              />
              {metric === 'vo2' && (
                <circle
                  cx={ax}
                  cy={toY(activePoint.estimatedVo2)}
                  r="4.5"
                  fill="none"
                  stroke={accentColor}
                  strokeWidth="1.5"
                  strokeOpacity="0.75"
                />
              )}
              <circle cx={ax} cy={ay} r="8" fill={accentColor} fillOpacity="0.22" />
              <circle
                cx={ax}
                cy={ay}
                r="4.5"
                fill={accentColor}
                stroke="var(--app-bar-bg)"
                strokeWidth="2"
              />
            </g>
          )}

          <text x={padX} y={H + 14} fill="var(--chart-axis)" fontSize="11">
            {validPoints[0].date.slice(5)}
          </text>
          <text x={W - padR} y={H + 14} fill="var(--chart-axis)" fontSize="11" textAnchor="end">
            {validPoints[validPoints.length - 1].date.slice(5)}
          </text>
        </svg>
      </div>
    </div>
  );
});
