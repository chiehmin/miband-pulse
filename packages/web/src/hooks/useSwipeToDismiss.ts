import { type RefObject, useEffect, useRef } from 'react';

export interface UseSwipeToDismissOptions {
  /** Whether swipe-down dismissal is currently allowed (e.g. open && !busy && dismissEnabled). */
  enabled: boolean;
  /** The dialog/sheet panel element to translate during the drag. */
  panelRef: RefObject<HTMLElement | null>;
  /** Optional backdrop element whose opacity fades proportionally while dragging. */
  backdropRef?: RefObject<HTMLElement | null>;
  /**
   * Optional drag handle / header element. Touches starting inside `handleRef` always
   * arm swipe-down regardless of inner scroll position (except excluded form controls).
   */
  handleRef?: RefObject<HTMLElement | null>;
  /** Callback invoked once the swipe crosses the dismiss threshold. */
  onDismiss: () => void;
}

const DEADZONE_PX = 10;
const MAX_COMMIT_PX = 120;
const COMMIT_RATIO = 0.25;
const FLICK_MIN_DY_PX = 48;
const FLICK_MIN_VELOCITY = 0.55; // px / ms
const VELOCITY_STALE_MS = 120;
const SNAP_BACK_MS = 220;
const DISMISS_ANIM_MS = 180;

const EXCLUDED_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [data-no-swipe-dismiss="true"]';

/**
 * Pure threshold check deciding whether a completed downward drag should dismiss the sheet.
 */
export function shouldCommitSwipeDismiss(
  dy: number,
  velocityPxPerMs: number,
  panelHeight: number,
): boolean {
  if (!Number.isFinite(dy) || dy <= 0) return false;
  const safeHeight = Number.isFinite(panelHeight) && panelHeight > 0 ? panelHeight : 480;
  const distanceThreshold = Math.min(MAX_COMMIT_PX, Math.max(72, safeHeight * COMMIT_RATIO));
  if (dy >= distanceThreshold) return true;
  return (
    Number.isFinite(velocityPxPerMs) &&
    dy >= FLICK_MIN_DY_PX &&
    velocityPxPerMs >= FLICK_MIN_VELOCITY
  );
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function targetToElement(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target;
  if (target instanceof Node) return target.parentElement;
  return null;
}

function isExcludedTarget(target: EventTarget | null): boolean {
  const el = targetToElement(target);
  return Boolean(el && el.closest(EXCLUDED_SELECTOR));
}

function hasScrolledVerticalAncestor(target: EventTarget | null, boundary: HTMLElement): boolean {
  let node: Element | null = targetToElement(target);
  while (node && node !== boundary) {
    if (node.scrollTop > 1) {
      const overflowY = window.getComputedStyle(node).overflowY;
      if (overflowY === 'auto' || overflowY === 'scroll') {
        return true;
      }
    }
    node = node.parentElement;
  }
  return boundary.scrollTop > 1;
}

function clearInlineStyles(panel: HTMLElement | null, backdrop: HTMLElement | null): void {
  if (panel) {
    panel.style.transform = '';
    panel.style.transition = '';
    panel.style.willChange = '';
    panel.style.pointerEvents = '';
  }
  if (backdrop) {
    backdrop.style.opacity = '';
    backdrop.style.transition = '';
  }
}

/**
 * Touch-only swipe-down-to-dismiss hook for mobile sheets/modals.
 * Mutates `transform` and backdrop `opacity` directly on the DOM (zero React re-renders
 * per `touchmove` frame), leaves desktop mouse/drag interactions untouched, respects inner
 * scrollable regions, and cleans up inline styles after snap-back or dismiss.
 */
export function useSwipeToDismiss({
  enabled,
  panelRef,
  backdropRef,
  handleRef,
  onDismiss,
}: UseSwipeToDismissOptions): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    const panel = panelRef.current;
    const backdrop = backdropRef?.current ?? null;
    if (!enabled || !panel || typeof window === 'undefined') {
      clearInlineStyles(panel, backdrop);
      return;
    }

    let armed = false;
    let swiping = false;
    let dismissing = false;
    let startX = 0;
    let startY = 0;
    let lastY = 0;
    let lastT = 0;
    let prevY = 0;
    let prevT = 0;
    let panelHeight = 480;
    let settleTimer: number | null = null;
    let restoreTimer: number | null = null;

    const clearTimers = () => {
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (restoreTimer !== null) {
        window.clearTimeout(restoreTimer);
        restoreTimer = null;
      }
    };

    const snapBack = () => {
      const wasSwiping = swiping;
      armed = false;
      swiping = false;
      if (!wasSwiping) return;
      clearTimers();
      if (prefersReducedMotion()) {
        clearInlineStyles(panel, backdropRef?.current ?? null);
        return;
      }
      const bd = backdropRef?.current ?? null;
      panel.style.transition = `transform ${SNAP_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
      panel.style.transform = 'translate3d(0, 0, 0)';
      if (bd) {
        bd.style.transition = `opacity ${SNAP_BACK_MS}ms ease`;
        bd.style.opacity = '1';
      }
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        clearInlineStyles(panel, backdropRef?.current ?? null);
      }, SNAP_BACK_MS + 16);
    };

    const onTouchStart = (e: TouchEvent) => {
      if (dismissing) return;
      if (e.touches.length !== 1) {
        snapBack();
        return;
      }
      if (isExcludedTarget(e.target)) return;
      const el = targetToElement(e.target);
      const handle = handleRef?.current ?? null;
      const inHandle = Boolean(handle && el && handle.contains(el));
      if (!inHandle && hasScrolledVerticalAncestor(e.target, panel)) {
        return;
      }
      const touch = e.touches[0];
      const now = performance.now();
      armed = true;
      swiping = false;
      startX = touch.clientX;
      startY = touch.clientY;
      lastY = touch.clientY;
      prevY = touch.clientY;
      lastT = now;
      prevT = now;
      panelHeight = panel.getBoundingClientRect().height || window.innerHeight || 480;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!armed || dismissing) return;
      if (e.touches.length !== 1) {
        snapBack();
        return;
      }
      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!swiping) {
        if (!e.cancelable) {
          armed = false;
          return;
        }
        if (Math.abs(dy) < DEADZONE_PX && Math.abs(dx) < DEADZONE_PX) {
          return;
        }
        if (dy <= 0 || Math.abs(dx) > Math.abs(dy) * 0.9) {
          armed = false;
          return;
        }
        clearTimers();
        swiping = true;
        panel.style.willChange = 'transform';
        panel.style.transition = 'none';
        const bd = backdropRef?.current ?? null;
        if (bd) bd.style.transition = 'none';
      }

      if (e.cancelable) e.preventDefault();
      const clampedDy = Math.max(0, dy);
      panel.style.transform = `translate3d(0, ${clampedDy}px, 0)`;
      const bd = backdropRef?.current ?? null;
      if (bd) {
        const progress = clampedDy / Math.max(300, panelHeight);
        bd.style.opacity = String(Math.max(0.2, 1 - progress));
      }

      const now = performance.now();
      if (now - lastT >= 12) {
        prevY = lastY;
        prevT = lastT;
        lastY = touch.clientY;
        lastT = now;
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      if (!armed || dismissing) {
        armed = false;
        return;
      }
      if (!swiping) {
        armed = false;
        return;
      }
      const touch = e.changedTouches[0];
      const endY = touch ? touch.clientY : lastY;
      const now = performance.now();
      const dy = Math.max(0, endY - startY);
      const stale = now - lastT > VELOCITY_STALE_MS;
      const dt = Math.max(1, (now > lastT ? now : lastT) - prevT);
      const velocity = stale ? 0 : (endY - prevY) / dt;

      if (!shouldCommitSwipeDismiss(dy, velocity, panelHeight)) {
        snapBack();
        return;
      }

      armed = false;
      swiping = false;
      dismissing = true;
      clearTimers();

      if (prefersReducedMotion()) {
        clearInlineStyles(panel, backdropRef?.current ?? null);
        dismissing = false;
        onDismissRef.current();
        return;
      }

      const bd = backdropRef?.current ?? null;
      panel.style.pointerEvents = 'none';
      panel.style.transition = `transform ${DISMISS_ANIM_MS}ms cubic-bezier(0.32, 0.72, 0, 1)`;
      panel.style.transform = 'translate3d(0, 100%, 0)';
      if (bd) {
        bd.style.transition = `opacity ${DISMISS_ANIM_MS}ms ease`;
        bd.style.opacity = '0';
      }

      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        try {
          onDismissRef.current();
        } finally {
          // Keep dismissing = true until restoreTimer finishes so an intervening touch
          // cannot cancel the restore if onDismiss declined to unmount the sheet.
          restoreTimer = window.setTimeout(() => {
            restoreTimer = null;
            dismissing = false;
            if (panel.isConnected) {
              clearInlineStyles(panel, backdropRef?.current ?? null);
            }
          }, 200);
        }
      }, DISMISS_ANIM_MS);
    };

    panel.addEventListener('touchstart', onTouchStart, { passive: true });
    panel.addEventListener('touchmove', onTouchMove, { passive: false });
    panel.addEventListener('touchend', onTouchEnd, { passive: true });
    panel.addEventListener('touchcancel', snapBack, { passive: true });

    return () => {
      clearTimers();
      panel.removeEventListener('touchstart', onTouchStart);
      panel.removeEventListener('touchmove', onTouchMove);
      panel.removeEventListener('touchend', onTouchEnd);
      panel.removeEventListener('touchcancel', snapBack);
      clearInlineStyles(panel, backdropRef?.current ?? null);
    };
  }, [enabled, panelRef, backdropRef, handleRef]);
}
