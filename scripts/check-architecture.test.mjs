import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  collectModuleSpecifiers,
  containsMetricTableDdl,
  findBrowserGlobalReferences,
  isForbiddenCoreMiclientSpecifier,
  isForbiddenMobileWebSpecifier,
  parseSourceFile,
  resolveRelativeTsModule,
  runArchitectureAudit,
} from './check-architecture.mjs';

describe('AST architecture checker (scripts/check-architecture.mjs)', () => {
  it('passes on the current monorepo with zero violations', () => {
    const res = runArchitectureAudit();
    expect(res.failures).toEqual([]);
    expect(res.coreModuleCount).toBeGreaterThanOrEqual(40);
  });

  it('collects static, dynamic, require, and type-import specifiers without swallowing across exports', () => {
    const sf = parseSourceFile(
      'sample.ts',
      `
      export function lazy() { return import('./cycle.js'); }
      export { helper } from './b.js';
      const re = /https?:\\/\\/'/g;
      type T = import('../miclient').MiCredentials;
      const w = require('@miband-pulse/web');
      // import './commented.js';
      `,
    );
    expect(collectModuleSpecifiers(sf)).toEqual([
      './cycle.js',
      './b.js',
      '../miclient',
      '@miband-pulse/web',
    ]);
  });

  it('tracks lexical scopes and catches direct, globalThis/self, bracket, casted, and destructured browser global accesses', () => {
    const unsafe = parseSourceFile(
      'unsafe.ts',
      `
      const a = \`\${window.location}\`;
      const b = cond ? document : null;
      const c = { localStorage };
      const d = globalThis.sessionStorage;
      const e = self.document;
      const f = (globalThis as any)['window'];
      const { localStorage: ls } = globalThis;
      let doc: unknown;
      ({ document: doc } = self);
      `,
    );
    expect(findBrowserGlobalReferences(unsafe)).toEqual([
      'window',
      'document',
      'localStorage',
      'sessionStorage',
      'document',
      'window',
      'localStorage',
      'document',
    ]);

    const safe = parseSourceFile(
      'safe.ts',
      `
      // window.location in a comment
      const url = 'https://example.com/window/document';
      const re = /'window'/;
      interface Opts { window: number; document?: string }
      export function fn(window: number, obj: { document: string }) {
        const cfg = { window: 14, localStorage: false };
        return obj.document + cfg.window + window;
      }
      export function localVar() {
        const document = { title: 'ok' };
        return document.title;
      }
      `,
    );
    expect(findBrowserGlobalReferences(safe)).toEqual([]);
  });

  it('normalizes relative boundary paths and detects quoted SQLite metric table DDL', () => {
    const from = path.resolve('packages/core/src/a.ts');
    const foo = path.resolve('packages/core/src/foo.ts');
    const bar = path.resolve('packages/core/src/bar/index.ts');
    const existing = new Set([foo, bar]);
    const exists = (p) => existing.has(p);
    expect(resolveRelativeTsModule(from, './foo', exists)).toBe(foo);
    expect(resolveRelativeTsModule(from, './bar', exists)).toBe(bar);

    expect(
      isForbiddenMobileWebSpecifier(
        '/repo/packages/mobile/src/native/bridge.ts',
        './../../../web/src/lib/api',
        '/repo/packages/web',
      ),
    ).toBe(true);
    expect(
      isForbiddenCoreMiclientSpecifier(
        '/repo/packages/core/src/analytics/sub/helper.ts',
        './../../miclient/auth.js',
        '/repo/packages/core/src/miclient',
      ),
    ).toBe(true);

    const ddlInComment = parseSourceFile('ok.ts', '// CREATE TABLE IF NOT EXISTS workouts (id INT)');
    expect(containsMetricTableDdl(ddlInComment)).toBe(false);

    const ddlV2Migration = parseSourceFile(
      'migration.ts',
      'const sql = `CREATE TABLE heart_rate_samples_v2 (ts INTEGER)`;',
    );
    expect(containsMetricTableDdl(ddlV2Migration)).toBe(false);

    const ddlInTemplate = parseSourceFile('bad.ts', 'const sql = `CREATE TABLE IF NOT EXISTS workouts (id INT)`;');
    expect(containsMetricTableDdl(ddlInTemplate)).toBe(true);

    const ddlQuoted = parseSourceFile('bad2.ts', 'const sql = `CREATE TABLE "workouts" (id INT)`;');
    expect(containsMetricTableDdl(ddlQuoted)).toBe(true);
  });
});
