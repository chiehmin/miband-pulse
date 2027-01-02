import { Component, ErrorInfo, ReactNode, useEffect, useMemo, useRef } from 'react';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap';
import { useDismissableOverlay } from '../hooks/useDismissableOverlay';
import { lockBodyScroll } from '../lib/bodyScrollLock';

export interface OverlayDialogFrameProps {
  children: ReactNode;
  onClose?: () => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  panelClassName: string;
}

/**
 * Lightweight centered modal backdrop/dialog shell shared by overlay error boundaries
 * and lazy-modal Suspense fallbacks so Escape, outside pointerdown, Android hardware
 * back (`miband-pulse:back`), focus trap/restore, and body scroll lock stay consistent.
 */
export function OverlayDialogFrame({
  children,
  onClose,
  ariaLabel,
  ariaLabelledBy,
  panelClassName,
}: OverlayDialogFrameProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const refs = useMemo(() => [panelRef], []);

  useDismissableOverlay({
    open: Boolean(onClose),
    onDismiss: () => onClose?.(),
    refs,
    stopEscapePropagation: true,
    stopBackImmediatePropagation: true,
  });

  useDialogFocusTrap(true, panelRef, true);

  useEffect(() => lockBodyScroll(), []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 text-zinc-900 backdrop-blur-[2px] dark:text-zinc-100 sm:p-6">
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        className={`outline-none ${panelClassName}`}
      >
        {children}
      </div>
    </div>
  );
}

interface ErrorBoundaryProps {
  children: ReactNode;
  overlay?: boolean;
  onClose?: () => void;
  closeLabel?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      message: error?.message || 'Unexpected rendering error.',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[MiBand Pulse] Uncaught render error:', error, info.componentStack);
  }

  private handleReload = (): void => {
    this.setState({ hasError: false, message: '' });
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  private handleClose = (): void => {
    this.setState({ hasError: false, message: '' });
    this.props.onClose?.();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    let savedLang: string | null = null;
    try {
      savedLang = typeof localStorage !== 'undefined' ? localStorage.getItem('miband_pulse_lang_v1') : null;
    } catch {
      savedLang = null;
    }
    const rawLang = (
      savedLang ||
      (typeof navigator !== 'undefined' ? navigator.language : 'en')
    )
      .toLowerCase()
      .replace(/_/g, '-');
    const isZhCn =
      rawLang === 'zh-cn' ||
      rawLang.startsWith('zh-cn-') ||
      rawLang === 'zh-sg' ||
      rawLang.startsWith('zh-sg-') ||
      rawLang === 'zh-hans' ||
      rawLang.startsWith('zh-hans-');
    const isZhTw = !isZhCn && rawLang.startsWith('zh');

    const title = isZhCn
      ? '页面发生未预期的错误'
      : isZhTw
        ? '畫面發生未預期的錯誤'
        : 'Something went wrong';
    const desc = isZhCn
      ? '应用暂时无法显示此页面，请重新加载再试一次。'
      : isZhTw
        ? '應用程式暫時無法顯示此畫面，請重新載入再試一次。'
        : 'The app encountered an unexpected error while rendering this view.';
    const reloadLabel = isZhCn ? '重新加载' : isZhTw ? '重新載入' : 'Reload App';
    const closeLabel =
      this.props.closeLabel || (isZhCn ? '关闭' : isZhTw ? '關閉' : 'Close');
    const isOverlay = Boolean(this.props.overlay);

    const cardContent = (
      <>
        <h1 id={isOverlay ? 'error-boundary-title' : undefined} className="text-lg font-semibold">
          {title}
        </h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">{desc}</p>
        {this.state.message && (
          <p className="text-xs font-mono text-rose-600 dark:text-rose-400 bg-rose-500/10 rounded-lg px-3 py-2 break-words">
            {this.state.message}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2.5">
          {this.props.onClose && (
            <button
              type="button"
              onClick={this.handleClose}
              className="inline-flex items-center justify-center rounded-xl border border-zinc-300 bg-white px-5 py-2.5 text-sm font-medium text-zinc-700 transition hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700"
            >
              {closeLabel}
            </button>
          )}
          <button
            type="button"
            onClick={this.handleReload}
            className="inline-flex items-center justify-center rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-5 py-2.5 transition"
          >
            {reloadLabel}
          </button>
        </div>
      </>
    );

    if (isOverlay) {
      return (
        <OverlayDialogFrame
          onClose={this.props.onClose ? this.handleClose : undefined}
          ariaLabelledBy="error-boundary-title"
          panelClassName="w-full max-w-md space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900"
        >
          {cardContent}
        </OverlayDialogFrame>
      );
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-100 p-6 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          {cardContent}
        </div>
      </div>
    );
  }
}
