import { useEffect, useRef, useState } from 'react';
import { ArrowDown, RefreshCw } from 'lucide-react';

interface PullToRefreshProps {
  enabled: boolean;
  refreshing: boolean;
  pullLabel: string;
  releaseLabel: string;
  refreshingLabel: string;
  onRefresh: () => Promise<void>;
  children: React.ReactNode;
}

const TRIGGER_THRESHOLD = 62;
const MAX_PULL = 96;
const HOLDING_HEIGHT = 48;

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('input, textarea, select, [data-no-ptr="true"]'));
}

export function PullToRefresh({
  enabled,
  refreshing,
  pullLabel,
  releaseLabel,
  refreshingLabel,
  onRefresh,
  children,
}: PullToRefreshProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pullDistance, setPullDistance] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [localRefreshing, setLocalRefreshing] = useState(false);

  const stateRef = useRef({
    armed: false,
    pulling: false,
    startX: 0,
    startY: 0,
    pullDistance: 0,
    enabled,
    busy: false,
    onRefresh,
  });

  stateRef.current.enabled = enabled;
  stateRef.current.busy = refreshing || localRefreshing;
  stateRef.current.onRefresh = onRefresh;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    function onTouchStart(e: TouchEvent) {
      const s = stateRef.current;
      if (!s.enabled || s.busy || e.touches.length !== 1) return;
      if (window.scrollY > 2) return;
      if (isInteractiveTarget(e.target)) return;

      s.armed = true;
      s.pulling = false;
      s.startX = e.touches[0].clientX;
      s.startY = e.touches[0].clientY;
      s.pullDistance = 0;
    }

    function onTouchMove(e: TouchEvent) {
      const s = stateRef.current;
      if (!s.armed || e.touches.length !== 1) return;
      if (document.documentElement.dataset.gestureLock === 'swipe') {
        s.armed = false;
        return;
      }

      const dx = e.touches[0].clientX - s.startX;
      const dy = e.touches[0].clientY - s.startY;

      if (!s.pulling) {
        if (dy <= 0 || Math.abs(dx) * 1.15 > dy) {
          s.armed = false;
          return;
        }
        if (dy > 8 && window.scrollY <= 2) {
          s.pulling = true;
          document.documentElement.dataset.gestureLock = 'ptr';
          setIsDragging(true);
        } else {
          return;
        }
      }

      if (s.pulling) {
        if (dy <= 0) {
          s.pullDistance = 0;
          setPullDistance(0);
          return;
        }
        if (e.cancelable) {
          e.preventDefault();
        }
        // Gentle rubber-band resistance for native spring feel
        const damped = Math.min(MAX_PULL, Math.round(Math.pow(Math.max(0, dy - 8), 0.86) * 1.12));
        s.pullDistance = damped;
        setPullDistance(damped);
      }
    }

    function clearLock() {
      if (document.documentElement.dataset.gestureLock === 'ptr') {
        delete document.documentElement.dataset.gestureLock;
      }
    }

    function onTouchCancel() {
      const s = stateRef.current;
      if (!s.armed && !s.pulling) return;
      s.armed = false;
      s.pulling = false;
      s.pullDistance = 0;
      clearLock();
      setIsDragging(false);
      setPullDistance(0);
    }

    function onTouchEnd() {
      const s = stateRef.current;
      if (!s.armed && !s.pulling) return;
      const wasPulling = s.pulling;
      const finalDist = s.pullDistance;
      s.armed = false;
      s.pulling = false;
      s.pullDistance = 0;
      clearLock();
      setIsDragging(false);

      if (wasPulling && finalDist >= TRIGGER_THRESHOLD && !s.busy) {
        setLocalRefreshing(true);
        setPullDistance(HOLDING_HEIGHT);
        void Promise.resolve(s.onRefresh()).finally(() => {
          setLocalRefreshing(false);
          setPullDistance(0);
        });
      } else {
        setPullDistance(0);
      }
    }

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });

    return () => {
      clearLock();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
    };
  }, []);

  const isActiveRefresh = localRefreshing;
  const ready = pullDistance >= TRIGGER_THRESHOLD;
  const displayHeight = isActiveRefresh ? HOLDING_HEIGHT : pullDistance;
  const opacity = isActiveRefresh ? 1 : Math.min(1, pullDistance / 34);

  return (
    <div ref={containerRef} className="relative">
      <div
        aria-live="polite"
        style={{
          height: `${displayHeight}px`,
          opacity,
        }}
        className={`flex items-center justify-center overflow-hidden ${
          isDragging ? '' : 'transition-[height,opacity] duration-200 ease-out'
        }`}
      >
        <div
          className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-[11px] font-medium shadow-xs ${
            isActiveRefresh || ready
              ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:border-emerald-400/30 dark:bg-emerald-500/15 dark:text-emerald-300'
              : 'border-zinc-200/90 bg-white/90 text-zinc-600 dark:border-white/10 dark:bg-zinc-900/90 dark:text-zinc-300'
          }`}
        >
          {isActiveRefresh ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <ArrowDown
              className={`h-3.5 w-3.5 transition-transform duration-150 ${
                ready ? 'rotate-180' : ''
              }`}
            />
          )}
          <span>
            {isActiveRefresh ? refreshingLabel : ready ? releaseLabel : pullLabel}
          </span>
        </div>
      </div>
      {children}
    </div>
  );
}
