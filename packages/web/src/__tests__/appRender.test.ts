import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { copy, formatMinutes } from '../lib/i18n';

describe('App render smoke check', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { search: '' },
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      },
    });
  });

  afterEach(() => {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    }
    if (prevStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    }
  });

  it('renders App root without React hook or runtime initialization errors', () => {
    const html = renderToString(createElement(App));
    expect(html).toContain('MiBand Pulse');

    // Enforce React Rules of Hooks in App(): no top-level hook calls after the `if (booting)` early return.
    const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const earlyReturnIdx = appSource.indexOf('if (booting)');
    expect(earlyReturnIdx).toBeGreaterThan(0);
    const tail = appSource.slice(earlyReturnIdx);
    expect(tail).not.toMatch(/\buse(State|Effect|Ref|Memo|Callback)\s*\(/);
  });

  it('keeps zh-TW and en i18n keys in parity and formats minutes without 60m rollover', () => {
    const zhKeys = Object.keys(copy['zh-TW']).sort();
    const enKeys = Object.keys(copy.en).sort();
    expect(zhKeys).toEqual(enKeys);

    expect(formatMinutes(419.6)).toBe('7h 0m');
    expect(formatMinutes(59.6)).toBe('1h 0m');
    expect(formatMinutes(0)).toBe('0m');
    expect(formatMinutes(458)).toBe('7h 38m');
  });
});
