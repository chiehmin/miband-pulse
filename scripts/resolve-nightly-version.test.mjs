import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resolveNightlyBaseVersion } from './resolve-nightly-version.mjs';

const scriptPath = join(dirname(fileURLToPath(import.meta.url)), 'resolve-nightly-version.mjs');

describe('resolveNightlyBaseVersion', () => {
  it('defaults to the next patch version when nightlyVersion is omitted or empty', () => {
    expect(resolveNightlyBaseVersion({ version: '0.2.8' })).toBe('0.2.9');
    expect(resolveNightlyBaseVersion({ version: '1.9.9', nightlyVersion: '' })).toBe('1.9.10');
    expect(resolveNightlyBaseVersion({ version: '0.2.8', nightlyVersion: null })).toBe('0.2.9');
  });

  it('uses nightlyVersion when strictly greater than version', () => {
    expect(resolveNightlyBaseVersion({ version: '0.2.8', nightlyVersion: '0.3.0' })).toBe('0.3.0');
    expect(resolveNightlyBaseVersion({ version: '0.2.8', nightlyVersion: '1.0.0' })).toBe('1.0.0');
  });

  it('ignores stale nightlyVersion equal to or older than version', () => {
    expect(resolveNightlyBaseVersion({ version: '0.3.0', nightlyVersion: '0.3.0' })).toBe('0.3.1');
    expect(resolveNightlyBaseVersion({ version: '0.3.1', nightlyVersion: '0.3.0' })).toBe('0.3.2');
    expect(resolveNightlyBaseVersion({ version: '1.0.0', nightlyVersion: '0.9.9' })).toBe('1.0.1');
  });

  it('rejects non-object payloads and invalid SemVer strings', () => {
    expect(() => resolveNightlyBaseVersion(null)).toThrow(/JSON object/);
    expect(() => resolveNightlyBaseVersion({ version: '0.2' })).toThrow(/MAJOR\.MINOR\.PATCH/);
    expect(() => resolveNightlyBaseVersion({ version: '0.2.8-nightly' })).toThrow(
      /MAJOR\.MINOR\.PATCH/,
    );
    expect(() => resolveNightlyBaseVersion({ version: '0.2.8', nightlyVersion: 'v0.3.0' })).toThrow(
      /MAJOR\.MINOR\.PATCH/,
    );
  });

  it('supports CLI --stdin mode', () => {
    const out = execFileSync(process.execPath, [scriptPath, '--stdin'], {
      input: JSON.stringify({ version: '0.2.8', nightlyVersion: '0.4.0' }),
      encoding: 'utf8',
    });
    expect(out).toBe('0.4.0\n');
  });
});
