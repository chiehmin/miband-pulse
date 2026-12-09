import { TrendPoint } from '../lib/types';

interface HrChartProps {
  series: Array<{ ts: number; bpm: number }>;
}

export function HeartRateLineChart({ series }: HrChartProps) {
  if (series.length < 2) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">
        —
      </div>
    );
  }

  const W = 720;
  const H = 165;
  const padX = 28;
  const padY = 16;

  const minTs = series[0].ts;
  const maxTs = Math.max(minTs + 60, series[series.length - 1].ts);
  const bpms = series.map((p) => p.bpm);
  const minBpm = Math.max(35, Math.min(...bpms) - 8);
  const maxBpm = Math.min(220, Math.max(...bpms) + 8);
  const spanBpm = Math.max(20, maxBpm - minBpm);

  const toX = (ts: number) => padX + ((ts - minTs) / (maxTs - minTs)) * (W - padX * 2);
  const toY = (bpm: number) => H - padY - ((bpm - minBpm) / spanBpm) * (H - padY * 2);

  const pathD = series
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${toX(p.ts).toFixed(1)} ${toY(p.bpm).toFixed(1)}`)
    .join(' ');
  const areaD = `${pathD} L ${toX(series[series.length - 1].ts).toFixed(1)} ${H - padY} L ${toX(series[0].ts).toFixed(1)} ${H - padY} Z`;

  const formatTime = (ts: number) =>
    new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });

  return (
    <svg viewBox={`0 0 ${W} ${H + 14}`} className="max-h-56 w-full overflow-visible md:max-h-64">
      <defs>
        <linearGradient id="hrArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#22d3ee" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[minBpm, Math.round((minBpm + maxBpm) / 2), maxBpm].map((tick) => (
        <g key={tick}>
          <line
            x1={padX}
            y1={toY(tick)}
            x2={W - padX}
            y2={toY(tick)}
            stroke="rgba(255,255,255,0.06)"
            strokeDasharray="3 4"
          />
          <text x={2} y={toY(tick) + 3} fill="#71717a" fontSize="10">
            {tick}
          </text>
        </g>
      ))}
      <path d={areaD} fill="url(#hrArea)" />
      <path d={pathD} fill="none" stroke="#22d3ee" strokeWidth="2" strokeLinejoin="round" />
      <text x={padX} y={H + 10} fill="#71717a" fontSize="10">
        {formatTime(minTs)}
      </text>
      <text x={W - padX} y={H + 10} fill="#71717a" fontSize="10" textAnchor="end">
        {formatTime(maxTs)}
      </text>
    </svg>
  );
}

interface BaselineLineChartProps {
  points: Array<{ date: string; value: number | null }>;
  mean: number | null;
  std: number | null;
  color: string;
  unit: string;
}

export function BaselineLineChart({
  points,
  mean,
  std,
  color,
  unit,
}: BaselineLineChartProps) {
  const valid = points.filter((p) => p.value != null);
  if (valid.length === 0) {
    return (
      <div className="flex h-36 items-center justify-center text-xs text-zinc-500">
        —
      </div>
    );
  }

  const W = 560;
  const H = 155;
  const padX = 32;
  const padY = 16;

  const vals = valid.map((p) => p.value as number);
  if (mean != null && std != null) {
    vals.push(mean - std, mean + std);
  }
  const minV = Math.floor(Math.min(...vals) - 4);
  const maxV = Math.ceil(Math.max(...vals) + 4);
  const spanV = Math.max(10, maxV - minV);

  const toX = (idx: number) =>
    points.length <= 1 ? W / 2 : padX + (idx / (points.length - 1)) * (W - padX * 2);
  const toY = (v: number) => H - padY - ((v - minV) / spanV) * (H - padY * 2);

  let d = '';
  points.forEach((p, idx) => {
    if (p.value == null) return;
    const cmd = d === '' || points[idx - 1]?.value == null ? 'M' : 'L';
    d += `${cmd} ${toX(idx).toFixed(1)} ${toY(p.value).toFixed(1)} `;
  });

  return (
    <svg viewBox={`0 0 ${W} ${H + 16}`} className="max-h-56 w-full overflow-visible md:max-h-64">
      {mean != null && std != null && (
        <rect
          x={padX}
          y={toY(mean + std)}
          width={W - padX * 2}
          height={Math.max(2, toY(mean - std) - toY(mean + std))}
          fill={color}
          opacity="0.11"
          rx="4"
        />
      )}
      {mean != null && (
        <line
          x1={padX}
          y1={toY(mean)}
          x2={W - padX}
          y2={toY(mean)}
          stroke={color}
          strokeOpacity="0.45"
          strokeDasharray="4 4"
        />
      )}
      {[minV, Math.round((minV + maxV) / 2), maxV].map((tick) => (
        <text key={tick} x={2} y={toY(tick) + 3} fill="#71717a" fontSize="10">
          {tick}
        </text>
      ))}
      <path d={d} fill="none" stroke={color} strokeWidth="2.2" strokeLinejoin="round" />
      {points.map((p, idx) =>
        p.value != null ? (
          <circle key={p.date} cx={toX(idx)} cy={toY(p.value)} r="3" fill={color}>
            <title>
              {p.date}: {p.value} {unit}
            </title>
          </circle>
        ) : null,
      )}
      <text x={padX} y={H + 12} fill="#71717a" fontSize="10">
        {points[0]?.date.slice(5)}
      </text>
      <text x={W - padX} y={H + 12} fill="#71717a" fontSize="10" textAnchor="end">
        {points[points.length - 1]?.date.slice(5)}
      </text>
    </svg>
  );
}

export function RecoveryStrainChart({ points }: { points: TrendPoint[] }) {
  if (points.length === 0) return null;
  const W = 720;
  const H = 165;
  const padX = 28;
  const padY = 14;
  const barW = Math.max(4, Math.min(18, (W - padX * 2) / points.length - 3));
  const toX = (idx: number) =>
    points.length <= 1 ? W / 2 : padX + (idx / (points.length - 1)) * (W - padX * 2);
  const toY = (pct: number) => H - padY - (Math.max(0, Math.min(100, pct)) / 100) * (H - padY * 2);

  let strainPath = '';
  points.forEach((p, idx) => {
    strainPath += `${idx === 0 ? 'M' : 'L'} ${toX(idx).toFixed(1)} ${toY(p.strainPct).toFixed(1)} `;
  });

  const zoneFill = (zone: TrendPoint['recoveryZone']) =>
    zone === 'green'
      ? '#34d399'
      : zone === 'yellow'
        ? '#fbbf24'
        : zone === 'red'
          ? '#fb7185'
          : '#52525b';

  return (
    <svg viewBox={`0 0 ${W} ${H + 16}`} className="max-h-56 w-full overflow-visible md:max-h-64">
      {[0, 50, 100].map((tick) => (
        <g key={tick}>
          <line
            x1={padX}
            y1={toY(tick)}
            x2={W - padX}
            y2={toY(tick)}
            stroke="rgba(255,255,255,0.06)"
            strokeDasharray="3 4"
          />
          <text x={2} y={toY(tick) + 3} fill="#71717a" fontSize="10">
            {tick}
          </text>
        </g>
      ))}
      {points.map((p, idx) => {
        if (p.recoveryScore == null) return null;
        const y = toY(p.recoveryScore);
        return (
          <rect
            key={p.date}
            x={toX(idx) - barW / 2}
            y={y}
            width={barW}
            height={Math.max(2, H - padY - y)}
            rx="3"
            fill={zoneFill(p.recoveryZone)}
            opacity="0.55"
          >
            <title>
              {p.date} · Recovery {p.recoveryScore}% · Strain {p.strainPct}%
            </title>
          </rect>
        );
      })}
      <path d={strainPath} fill="none" stroke="#22d3ee" strokeWidth="2.2" strokeLinejoin="round" />
      <text x={padX} y={H + 12} fill="#71717a" fontSize="10">
        {points[0]?.date.slice(5)}
      </text>
      <text x={W - padX} y={H + 12} fill="#71717a" fontSize="10" textAnchor="end">
        {points[points.length - 1]?.date.slice(5)}
      </text>
    </svg>
  );
}
