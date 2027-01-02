/**
 * Ref-counted `document.body.style.overflow` scroll lock so overlapping or non-LIFO
 * modals (e.g. `AiAssistantModal`, `TodayView` meal modals, `TipJarCard`) never strand
 * the page with `overflow: hidden`.
 */
let activeLocks = 0;
let savedOverflow: string | null = null;

export function lockBodyScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  if (activeLocks === 0) {
    savedOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  activeLocks += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeLocks = Math.max(0, activeLocks - 1);
    if (activeLocks === 0 && typeof document !== 'undefined') {
      document.body.style.overflow = savedOverflow ?? '';
      savedOverflow = null;
    }
  };
}
