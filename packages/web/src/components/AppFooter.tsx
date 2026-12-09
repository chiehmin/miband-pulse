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
          className="text-zinc-400 underline-offset-2 transition hover:text-emerald-400 hover:underline"
        >
          cmwang.dev
        </a>
        {' · '}
        <a
          href="https://github.com/chiehmin/miband-pulse"
          target="_blank"
          rel="noreferrer"
          className="text-zinc-400 underline-offset-2 transition hover:text-emerald-400 hover:underline"
        >
          GitHub
        </a>
      </div>
      <div className="mt-0.5 text-[10px] text-zinc-600">
        MiBand Pulse ·{' '}
        <a
          href="https://creativecommons.org/licenses/by-nc-sa/4.0/"
          target="_blank"
          rel="noreferrer"
          className="text-zinc-500 underline-offset-2 transition hover:text-zinc-300 hover:underline"
        >
          CC BY-NC-SA 4.0
        </a>
      </div>
    </footer>
  );
}
