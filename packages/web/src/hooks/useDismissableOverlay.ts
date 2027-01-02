import { type RefObject, useEffect, useRef } from 'react';

export interface UseDismissableOverlayOptions {
  /** Whether the overlay is currently open. */
  open: boolean;
  /** Callback invoked when the overlay should dismiss. */
  onDismiss: () => void;
  /** Refs considered "inside" the overlay (outside pointer events trigger dismiss). */
  refs: ReadonlyArray<RefObject<HTMLElement | null>>;
  /** Stop Escape key propagation to outer/sibling listeners. */
  stopEscapePropagation?: boolean;
  /** Stop immediate propagation on Android/Capacitor `miband-pulse:back` events. */
  stopBackImmediatePropagation?: boolean;
  /** Optional scroll dismissal handler (e.g. for floating tooltips). */
  dismissOnOutsideScroll?: boolean;
  /** Ref whose internal scrolling should NOT dismiss when `dismissOnOutsideScroll` is true. */
  scrollableRef?: RefObject<HTMLElement | null>;
}

// Shared LIFO stack so stacked popovers/modals always dismiss strictly top-most first
// on Escape, outside pointerdown, or Android hardware back (`miband-pulse:back`).
const activeOverlayStack: symbol[] = [];

/**
 * Shared dismiss hook for popovers, dropdowns, tooltips, and dialogs:
 * handles outside pointerdown, Escape key, and Capacitor hardware back (`miband-pulse:back`).
 */
export function useDismissableOverlay({
  open,
  onDismiss,
  refs,
  stopEscapePropagation = false,
  stopBackImmediatePropagation = true,
  dismissOnOutsideScroll = false,
  scrollableRef,
}: UseDismissableOverlayOptions): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const refsRef = useRef(refs);
  refsRef.current = refs;

  useEffect(() => {
    if (!open) return;

    const overlayId = Symbol('overlay');
    activeOverlayStack.push(overlayId);
    const isTopmost = () => activeOverlayStack[activeOverlayStack.length - 1] === overlayId;

    const handlePointerDown = (e: PointerEvent) => {
      if (!isTopmost()) return;
      const target = e.target as Node | null;
      if (!target) return;
      for (const ref of refsRef.current) {
        if (ref.current?.contains(target)) return;
      }
      onDismissRef.current();
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' && isTopmost()) {
        if (stopEscapePropagation) {
          e.stopPropagation();
          e.stopImmediatePropagation();
        }
        onDismissRef.current();
      }
    };

    const handleNativeBack = (e: Event) => {
      if (!isTopmost()) return;
      e.preventDefault();
      if (stopBackImmediatePropagation) {
        e.stopImmediatePropagation();
      }
      onDismissRef.current();
    };

    const handleScroll = (e: Event) => {
      if (!isTopmost()) return;
      if (
        scrollableRef?.current &&
        e.target instanceof Node &&
        scrollableRef.current.contains(e.target)
      ) {
        return;
      }
      onDismissRef.current();
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('miband-pulse:back', handleNativeBack, true);
    if (dismissOnOutsideScroll) {
      window.addEventListener('scroll', handleScroll, true);
    }

    return () => {
      const idx = activeOverlayStack.lastIndexOf(overlayId);
      if (idx >= 0) activeOverlayStack.splice(idx, 1);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('miband-pulse:back', handleNativeBack, true);
      if (dismissOnOutsideScroll) {
        window.removeEventListener('scroll', handleScroll, true);
      }
    };
  }, [open, stopEscapePropagation, stopBackImmediatePropagation, dismissOnOutsideScroll, scrollableRef]);
}
