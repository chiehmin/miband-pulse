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

    const isZh =
      typeof navigator !== 'undefined' && navigator.language.toLowerCase().startsWith('zh');

    return (
      <div className="min-h-screen bg-zinc-100 text-zinc-900 dark:bg-[#09090b] dark:text-zinc-100 flex items-center justify-center p-6">
        <div className="w-full max-w-md rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-[#111214] p-6 shadow-sm space-y-4 text-center">
          <h1 className="text-lg font-semibold">
            {isZh ? '畫面發生未預期的錯誤' : 'Something went wrong'}
          </h1>
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            {isZh
              ? '應用程式暫時無法顯示此畫面，請重新載入再試一次。'
              : 'The app encountered an unexpected error while rendering this view.'}
          </p>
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
            {isZh ? '重新載入' : 'Reload App'}
          </button>
        </div>
      </div>
    );
  }
}
