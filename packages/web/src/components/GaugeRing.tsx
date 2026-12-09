interface GaugeRingProps {
  value: number | null;
  max?: number;
  label: string;
  sublabel?: string;
  color: string;
  size?: number;
}

export function GaugeRing({
  value,
  max = 100,
  label,
  sublabel,
  color,
  size = 108,
}: GaugeRingProps) {
  const stroke = 8;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const pct = value == null ? 0 : Math.max(0, Math.min(1, value / max));
  const offset = circumference * (1 - pct);

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="relative flex items-center justify-center" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90">
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.08)"
            strokeWidth={stroke}
          />
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={offset}
            style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)' }}
          />
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-2xl font-bold tracking-tight text-zinc-50">
            {value == null ? '—' : `${Math.round(value)}%`}
          </span>
          {sublabel && <span className="text-[11px] font-medium text-zinc-400">{sublabel}</span>}
        </div>
      </div>
      <span className="text-xs font-medium tracking-wide text-zinc-300">{label}</span>
    </div>
  );
}
