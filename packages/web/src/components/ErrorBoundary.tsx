import { Component, ErrorInfo, ReactNode } from 'react';

interface ErrorBoundaryProps {
  children: ReactNode;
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

    return (
      <div className="flex min-h-screen items-center justify-center bg-zinc-100 p-6 text-zinc-900 dark:bg-zinc-950 dark:text-zinc-100">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-zinc-200 bg-white p-6 text-center shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
          <h1 className="text-lg font-semibold">{title}</h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">{desc}</p>
          {this.state.message && (
            <p className="text-xs font-mono text-rose-600 dark:text-rose-400 bg-rose-500/10 rounded-lg px-3 py-2 break-words">
              {this.state.message}
            </p>
          )}
          <button
            type="button"
            onClick={this.handleReload}
            className="inline-flex items-center justify-center rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-medium px-5 py-2.5 transition"
          >
            {reloadLabel}
          </button>
        </div>
      </div>
    );
  }
}
