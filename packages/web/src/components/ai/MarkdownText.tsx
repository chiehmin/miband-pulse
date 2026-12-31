import type { ReactNode } from 'react';

interface MarkdownTextProps {
  text: string;
  className?: string;
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function isBlockStart(line: string): boolean {
  const trimmed = line.trim();
  return (
    !trimmed ||
    /^```/.test(trimmed) ||
    /^#{1,4}\s+/.test(trimmed) ||
    /^[-*+]\s+/.test(trimmed) ||
    /^\d+[.)]\s+/.test(trimmed) ||
    /^>\s?/.test(trimmed) ||
    /^-{3,}$/.test(trimmed) ||
    trimmed.startsWith('|')
  );
}

function renderInline(text: string): ReactNode[] {
  const pattern = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*|`[^`\n]+`|\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/g;
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    if (token.startsWith('**')) {
      nodes.push(
        <strong key={`strong-${key++}`} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith('*')) {
      nodes.push(
        <em key={`em-${key++}`} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    } else if (token.startsWith('`')) {
      nodes.push(
        <code
          key={`code-${key++}`}
          className="break-words rounded bg-zinc-200/70 px-1 py-0.5 font-mono text-[11px] text-zinc-800 ring-1 ring-zinc-300/60 dark:bg-zinc-800 dark:text-zinc-100 dark:ring-white/10"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      if (link) {
        nodes.push(
          <a
            key={`link-${key++}`}
            href={link[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-emerald-600 underline dark:text-emerald-400"
          >
            {link[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

export function MarkdownText({ text, className = '' }: MarkdownTextProps) {
  const lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (/^```/.test(trimmed)) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        code.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={`pre-${key++}`}
          className="overflow-x-auto rounded-xl border border-zinc-800 bg-zinc-900 p-3 text-[11px] leading-relaxed text-zinc-100 dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100"
        >
          <code>{code.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^-{3,}$/.test(trimmed)) {
      blocks.push(
        <hr key={`hr-${key++}`} className="border-zinc-200 dark:border-white/10" />,
      );
      i++;
      continue;
    }

    // Heading
    const heading = /^(#{1,4})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2]);
      const sizeClass =
        level === 1
          ? 'text-base font-semibold'
          : level === 2
            ? 'text-sm font-semibold'
            : 'text-[13px] font-semibold';
      blocks.push(
        <p key={`h-${key++}`} className={`${sizeClass} mt-1 text-zinc-900 dark:text-zinc-50`}>
          {content}
        </p>,
      );
      i++;
      continue;
    }

    // Markdown table
    if (trimmed.includes('|') && isTableSeparator(lines[i + 1] ?? '')) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={`table-${key++}`} className="overflow-x-auto">
          <table className="my-1 w-full border-collapse text-[11px]">
            <thead>
              <tr>
                {headers.map((header, idx) => (
                  <th
                    key={`th-${idx}`}
                    className="border-b border-zinc-200 px-2 py-1 text-left font-semibold text-zinc-700 dark:border-white/10 dark:text-zinc-200"
                  >
                    {renderInline(header)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIdx) => (
                <tr key={`tr-${rowIdx}`}>
                  {row.map((cell, idx) => (
                    <td
                      key={`td-${idx}`}
                      className="border-b border-zinc-100 px-2 py-1 align-top text-zinc-600 dark:border-white/10 dark:text-zinc-300"
                    >
                      {renderInline(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${key++}`} className="list-disc space-y-1 pl-4">
          {items.map((item, idx) => (
            <li key={`li-${idx}`}>{renderInline(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`ol-${key++}`} className="list-decimal space-y-1 pl-4">
          {items.map((item, idx) => (
            <li key={`li-${idx}`}>{renderInline(item)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoted: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoted.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote
          key={`quote-${key++}`}
          className="border-l-2 border-zinc-300 pl-3 text-zinc-500 dark:border-white/20 dark:text-zinc-300"
        >
          {renderInline(quoted.join(' '))}
        </blockquote>,
      );
      continue;
    }

    // Paragraph (preserve line breaks inside the paragraph)
    const paragraph: string[] = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) {
      paragraph.push(lines[i]);
      i++;
    }
    if (paragraph.length === 0) {
      i++;
      continue;
    }
    blocks.push(
      <p key={`p-${key++}`}>
        {paragraph.map((textLine, idx) => (
          <span key={`line-${idx}`}>
            {idx > 0 && <br />}
            {renderInline(textLine)}
          </span>
        ))}
      </p>,
    );
  }

  return (
    <div className={`space-y-1.5 leading-relaxed ${className}`}>{blocks}</div>
  );
}
