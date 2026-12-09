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
          rel="noreferrer"
          className="text-zinc-700 underline-offset-2 transition hover:text-emerald-600 hover:underline dark:text-zinc-400 dark:hover:text-emerald-400"
        >
          cmwang.dev
        </a>
        {' · '}
        <a
          href="https://github.com/chiehmin/miband-pulse"
          target="_blank"
          rel="noreferrer"
          className="text-zinc-700 underline-offset-2 transition hover:text-emerald-600 hover:underline dark:text-zinc-400 dark:hover:text-emerald-400"
        >
          GitHub
        </a>
      </div>
      <div className="mt-0.5 text-[10px] text-zinc-400 dark:text-zinc-600">
        MiBand Pulse ·{' '}
        <a
          href="https://creativecommons.org/licenses/by-nc-sa/4.0/"
          target="_blank"
          rel="noreferrer"
          className="text-zinc-500 underline-offset-2 transition hover:text-zinc-800 hover:underline dark:hover:text-zinc-300"
        >
          CC BY-NC-SA 4.0
        </a>
      </div>
    </footer>
  );
}
