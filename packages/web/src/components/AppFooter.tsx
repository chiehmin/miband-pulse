export const DONATE_URL = 'https://www.paypal.com/ncp/payment/9DTDTDPS7HE38';
export const SHOW_DONATE = import.meta.env.VITE_HIDE_DONATE !== 'true';

interface AppFooterProps {
  className?: string;
}

export function AppFooter({ className = '' }: AppFooterProps) {
  return (
    <footer
      className={`text-center text-[11px] leading-relaxed text-zinc-500 ${className}`.trim()}
    >
      <div>
        © 2026{' '}
        <a
          href="https://cmwang.dev"
          target="_blank"
          rel="noopener noreferrer"
          className="text-zinc-700 underline-offset-2 transition hover:text-emerald-600 hover:underline dark:text-zinc-400 dark:hover:text-emerald-400"
        >
          cmwang.dev
        </a>
        {' · '}
        <a
          href="https://github.com/chiehmin/miband-pulse"
          target="_blank"
          rel="noopener noreferrer"
          className="text-zinc-700 underline-offset-2 transition hover:text-emerald-600 hover:underline dark:text-zinc-400 dark:hover:text-emerald-400"
        >
          GitHub
        </a>
        {SHOW_DONATE && (
          <>
            {' · '}
            <a
              href={DONATE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="text-amber-700 underline-offset-2 transition hover:text-amber-600 hover:underline dark:text-amber-400/90 dark:hover:text-amber-300"
            >
              Buy Me a Coffee
            </a>
          </>
        )}
      </div>
      <div className="mt-0.5 text-[10px] text-zinc-400 dark:text-zinc-600">
        MiBand Pulse ·{' '}
        <a
          href="https://creativecommons.org/licenses/by-nc-sa/4.0/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-zinc-500 underline-offset-2 transition hover:text-zinc-800 hover:underline dark:hover:text-zinc-300"
        >
          CC BY-NC-SA 4.0
        </a>
      </div>
    </footer>
  );
}
