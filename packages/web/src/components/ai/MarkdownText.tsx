import { AI_MAX_CHAT_ANSWER_LENGTH } from '@miband-pulse/core';
import { memo, type ReactNode } from 'react';

const TABLE_SEP_CELL_RE = /^:?-{3,}:?$/;
const ORDERED_ITEM_RE = /^\d{1,4}[.)]\s+/;
const MAX_INLINE_DEPTH = 4;

function isHorizontalRule(trimmed: string): boolean {
  if (trimmed.length < 3) return false;
  const ch = trimmed[0];
  if (ch !== '-' && ch !== '*' && ch !== '_') return false;
  let count = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i];
    if (c === ch) count += 1;
    else if (c !== ' ' && c !== '\t') return false;
  }
  return count >= 3;
}

function splitTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  // Strip trailing unescaped pipe (count consecutive preceding backslashes).
  if (s.endsWith('|')) {
    let bs = 0;
    for (let k = s.length - 2; k >= 0 && s[k] === '\\'; k--) bs += 1;
    if (bs % 2 === 0) s = s.slice(0, -1);
  }
  const cells: string[] = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\' && i + 1 < s.length && s[i + 1] === '|') {
      cur += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparator(line: string, expectedCols?: number): boolean {
  if (!line.includes('|') || !line.includes('-')) return false;
  const cells = splitTableRow(line);
  if (cells.length < 2) return false;
  if (expectedCols !== undefined && cells.length !== expectedCols) return false;
  return cells.every((cell) => TABLE_SEP_CELL_RE.test(cell));
}

function isHeadingLine(trimmed: string): { level: number; text: string } | null {
  let level = 0;
  while (level < 6 && level < trimmed.length && trimmed[level] === '#') {
    level += 1;
  }
  if (level === 0 || level >= trimmed.length || trimmed[level] !== ' ') return null;
  return { level, text: trimmed.slice(level + 1).trim() };
}

function isBulletLine(trimmed: string): string | null {
  if (
    trimmed.length >= 2 &&
    (trimmed[0] === '-' || trimmed[0] === '*' || trimmed[0] === '+') &&
    trimmed[1] === ' '
  ) {
    return trimmed.slice(2);
  }
  return null;
}

function isOrderedLine(trimmed: string): string | null {
  const m = ORDERED_ITEM_RE.exec(trimmed);
  return m ? trimmed.slice(m[0].length) : null;
}

function isFenceLine(trimmed: string): string | null {
  if (trimmed.startsWith('```')) return '```';
  if (trimmed.startsWith('~~~')) return '~~~';
  return null;
}

function isBlockStarter(lines: readonly string[], idx: number): boolean {
  const trimmed = lines[idx].trim();
  if (!trimmed) return true;
  if (isFenceLine(trimmed)) return true;
  if (isHorizontalRule(trimmed)) return true;
  if (isHeadingLine(trimmed)) return true;
  if (trimmed.startsWith('> ') || trimmed === '>') return true;
  if (isBulletLine(trimmed) !== null) return true;
  if (isOrderedLine(trimmed) !== null) return true;
  if (
    idx + 1 < lines.length &&
    trimmed.includes('|') &&
    isTableSeparator(lines[idx + 1], splitTableRow(lines[idx]).length)
  ) {
    return true;
  }
  return false;
}

function safeHttpsHref(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('https://')) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Linear-time inline Markdown scanner supporting `` `code` ``, `**bold**`, `*italic*`,
 * and `[label](https://...)`. Tracks exhausted delimiter markers so adversarial strings
 * containing thousands of unmatched delimiters never degrade to quadratic complexity.
 */
function renderInline(text: string, keyPrefix: string, depth = 0): ReactNode[] {
  if (!text) return [];
  if (depth >= MAX_INLINE_DEPTH) return [text];

  const nodes: ReactNode[] = [];
  const len = text.length;
  let i = 0;
  let bufStart = 0;
  let partIdx = 0;
  let noBacktick = false;
  let noDoubleStar = false;
  // Monotonically cached next delimiter positions (-2 = uninitialized, -1 = none left)
  // so repeated unmatched `*` or `[` before a distant `]` never degrade to O(N^2).
  let nextSingleStar = -2;
  let nextBracketClose = -2;
  let nextParenClose = -2;
  let nextLinkSep = -2;
  let lastCheckedBracket = -1;
  let lastCheckedHref: string | null = null;

  const flushPlain = (end: number) => {
    if (end > bufStart) {
      nodes.push(text.slice(bufStart, end));
    }
  };

  while (i < len) {
    const ch = text[i];

    if (ch === '`' && !noBacktick) {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1) {
        flushPlain(i);
        nodes.push(
          <code
            key={`${keyPrefix}-c${partIdx++}`}
            className="rounded bg-zinc-200/80 px-1 py-0.5 font-mono text-[11.5px] text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100"
          >
            {text.slice(i + 1, close)}
          </code>,
        );
        i = close + 1;
        bufStart = i;
        continue;
      }
      if (close === -1) noBacktick = true;
    }

    if (ch === '*' && i + 1 < len && text[i + 1] === '*' && !noDoubleStar) {
      const close = text.indexOf('**', i + 2);
      if (close > i + 2) {
        flushPlain(i);
        nodes.push(
          <strong key={`${keyPrefix}-b${partIdx++}`} className="font-semibold">
            {renderInline(text.slice(i + 2, close), `${keyPrefix}-b${partIdx}`, depth + 1)}
          </strong>,
        );
        i = close + 2;
        bufStart = i;
        continue;
      }
      if (close === -1) noDoubleStar = true;
    }

    if (ch === '*' && i + 1 < len && text[i + 1] !== '*' && text[i + 1] !== ' ' && nextSingleStar !== -1) {
      if (nextSingleStar === -2 || nextSingleStar < i + 1) {
        nextSingleStar = text.indexOf('*', i + 1);
      }
      const close = nextSingleStar;
      if (close > i + 1 && text[close - 1] !== ' ') {
        flushPlain(i);
        nodes.push(
          <em key={`${keyPrefix}-i${partIdx++}`} className="italic">
            {renderInline(text.slice(i + 1, close), `${keyPrefix}-i${partIdx}`, depth + 1)}
          </em>,
        );
        i = close + 1;
        bufStart = i;
        continue;
      }
    }

    if (ch === '[' && nextBracketClose !== -1 && nextParenClose !== -1) {
      if (nextBracketClose === -2 || nextBracketClose < i + 1) {
        nextBracketClose = text.indexOf(']', i + 1);
      }
      const closeBracket = nextBracketClose;
      if (closeBracket > i + 1 && closeBracket + 1 < len && text[closeBracket + 1] === '(') {
        if (nextParenClose === -2 || nextParenClose < closeBracket + 2) {
          nextParenClose = text.indexOf(')', closeBracket + 2);
        }
        const closeParen = nextParenClose;
        if (closeParen > closeBracket + 2) {
          if (nextLinkSep === -2 || (nextLinkSep !== -1 && nextLinkSep < closeBracket + 2)) {
            nextLinkSep = text.indexOf('](', closeBracket + 2);
          }
          // Skip outer `[...](` when another `](` occurs before the shared `)` so URL
          // parsing inspects strictly disjoint spans (O(N) total) and rejects unencoded `](`.
          if (nextLinkSep === -1 || nextLinkSep > closeParen) {
            if (closeBracket !== lastCheckedBracket) {
              lastCheckedBracket = closeBracket;
              lastCheckedHref = safeHttpsHref(text.slice(closeBracket + 2, closeParen));
            }
            const href = lastCheckedHref;
            if (href) {
              const label = text.slice(i + 1, closeBracket);
              flushPlain(i);
              nodes.push(
                <a
                  key={`${keyPrefix}-a${partIdx++}`}
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-words text-emerald-700 underline decoration-emerald-500/50 underline-offset-2 hover:text-emerald-600 dark:text-emerald-400 dark:hover:text-emerald-300"
                >
                  {renderInline(label, `${keyPrefix}-a${partIdx}`, depth + 1)}
                </a>,
              );
              i = closeParen + 1;
              bufStart = i;
              continue;
            }
          }
        }
      }
    }

    i += 1;
  }

  flushPlain(len);
  return nodes;
}

interface MarkdownTextProps {
  text: string;
  className?: string;
}

/**
 * Pure React, linear-time Markdown renderer (zero `dangerouslySetInnerHTML`, zero
 * backtracking regular expressions, `https://`-only links).
 */
export const MarkdownText = memo(function MarkdownText({ text, className = '' }: MarkdownTextProps) {
  const clamped =
    text.length > AI_MAX_CHAT_ANSWER_LENGTH ? text.slice(0, AI_MAX_CHAT_ANSWER_LENGTH) : text;
  const lines = clamped.replace(/\r\n?/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    const fence = isFenceLine(trimmed);
    if (fence) {
      const startIdx = i;
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !lines[i].trim().startsWith(fence)) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre
          key={`pre-${startIdx}`}
          className="overflow-x-auto rounded-xl border border-zinc-200/80 bg-zinc-100/90 p-2.5 font-mono text-[11.5px] leading-relaxed text-zinc-900 dark:border-white/10 dark:bg-zinc-950 dark:text-zinc-100"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    if (isHorizontalRule(trimmed)) {
      blocks.push(<hr key={`hr-${i}`} className="border-zinc-200/90 dark:border-white/10" />);
      i += 1;
      continue;
    }

    const heading = isHeadingLine(trimmed);
    if (heading) {
      if (heading.level <= 2) {
        blocks.push(
          <h3
            key={`h-${i}`}
            className="pt-1 text-[13.5px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-50"
          >
            {renderInline(heading.text, `h-${i}`)}
          </h3>,
        );
      } else {
        blocks.push(
          <h4
            key={`h-${i}`}
            className="pt-0.5 text-[12.5px] font-semibold text-zinc-800 dark:text-zinc-100"
          >
            {renderInline(heading.text, `h-${i}`)}
          </h4>,
        );
      }
      i += 1;
      continue;
    }

    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1], splitTableRow(rawLine).length)
    ) {
      const startIdx = i;
      const headers = splitTableRow(rawLine);
      const colCount = headers.length;
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const rowTrimmed = lines[i].trim();
        if (!rowTrimmed || !rowTrimmed.includes('|') || isFenceLine(rowTrimmed)) break;
        const cells = splitTableRow(lines[i]);
        const normalized: string[] = [];
        for (let c = 0; c < colCount; c++) {
          normalized.push(cells[c] ?? '');
        }
        rows.push(normalized);
        i += 1;
      }
      blocks.push(
        <div
          key={`tbl-${startIdx}`}
          className="overflow-x-auto rounded-xl border border-zinc-200/80 dark:border-white/10"
        >
          <table className="w-full border-collapse text-left text-[12px]">
            <thead className="bg-zinc-100/90 dark:bg-zinc-800/80">
              <tr>
                {headers.map((cell, ci) => (
                  <th
                    key={ci}
                    scope="col"
                    className="border-b border-zinc-200/80 px-2.5 py-1.5 font-semibold text-zinc-800 dark:border-white/10 dark:text-zinc-100"
                  >
                    {renderInline(cell, `th-${startIdx}-${ci}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, ri) => (
                <tr key={ri} className="border-b border-zinc-200/60 last:border-b-0 dark:border-white/5">
                  {row.map((cell, ci) => (
                    <td
                      key={ci}
                      className="px-2.5 py-1.5 align-top text-zinc-700 dark:text-zinc-200"
                    >
                      {renderInline(cell, `td-${startIdx}-${ri}-${ci}`)}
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

    if (trimmed.startsWith('> ') || trimmed === '>') {
      const startIdx = i;
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qt = lines[i].trim();
        if (qt.startsWith('> ')) quoteLines.push(qt.slice(2));
        else if (qt === '>') quoteLines.push('');
        else break;
        i += 1;
      }
      blocks.push(
        <blockquote
          key={`bq-${startIdx}`}
          className="border-l-2 border-emerald-500/45 pl-3 text-zinc-600 dark:border-emerald-400/40 dark:text-zinc-300"
        >
          {renderInline(quoteLines.join(' '), `bq-${startIdx}`)}
        </blockquote>,
      );
      continue;
    }

    if (isBulletLine(trimmed) !== null) {
      const startIdx = i;
      const items: string[] = [];
      while (i < lines.length) {
        const item = isBulletLine(lines[i].trim());
        if (item === null) break;
        items.push(item);
        i += 1;
      }
      blocks.push(
        <ul key={`ul-${startIdx}`} className="list-disc space-y-1 pl-4">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ul-${startIdx}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    if (isOrderedLine(trimmed) !== null) {
      const startIdx = i;
      const items: string[] = [];
      while (i < lines.length) {
        const item = isOrderedLine(lines[i].trim());
        if (item === null) break;
        items.push(item);
        i += 1;
      }
      blocks.push(
        <ol key={`ol-${startIdx}`} className="list-decimal space-y-1 pl-4">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ol-${startIdx}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    const startIdx = i;
    const paraLines: string[] = [rawLine.trim()];
    i += 1;
    while (i < lines.length && !isBlockStarter(lines, i)) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    blocks.push(
      <p key={`p-${startIdx}`} className="leading-relaxed whitespace-pre-line">
        {renderInline(paraLines.join('\n'), `p-${startIdx}`)}
      </p>,
    );
  }

  return (
    <div className={`space-y-2 text-[13px] leading-relaxed [overflow-wrap:anywhere] ${className}`.trim()}>
      {blocks}
    </div>
  );
});
