// Resolves the base 3-part SemVer (MAJOR.MINOR.PATCH) shared by all Nightly channels
// (Android APK, Play Internal AAB, unsigned iOS IPA, TestFlight, GitHub Release,
// Docker image, and Nightly Web Demo).
//
// Reads `package.json`:
//   - If `nightlyVersion` is set and strictly greater than `version`, returns `nightlyVersion`
//     (e.g. `version: "0.2.8"` + `nightlyVersion: "0.3.0"` -> `"0.3.0"`).
//   - Otherwise returns the next patch version (`MAJOR.MINOR.(PATCH + 1)`), so once a release
//     catches up to `nightlyVersion` (e.g. `v0.3.0`), nightlies automatically advance to `0.3.1`
//     and never collide with the shipped App Store / release train.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const CORE_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function parseCoreSemver(value, label) {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a MAJOR.MINOR.PATCH string.`);
  }
  const trimmed = value.trim();
  const match = CORE_SEMVER_RE.exec(trimmed);
  if (!match) {
    throw new Error(`${label} '${value}' must match MAJOR.MINOR.PATCH.`);
  }
  return {
    raw: trimmed,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

function compareCoreSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function resolveNightlyBaseVersion(pkg) {
  if (!pkg || typeof pkg !== 'object') {
    throw new Error('package.json payload must be a JSON object.');
  }
  const base = parseCoreSemver(pkg.version, 'package.json version');
  if (pkg.nightlyVersion !== undefined && pkg.nightlyVersion !== null && pkg.nightlyVersion !== '') {
    const override = parseCoreSemver(pkg.nightlyVersion, 'package.json nightlyVersion');
    if (compareCoreSemver(override, base) > 0) {
      return override.raw;
    }
  }
  return `${base.major}.${base.minor}.${base.patch + 1}`;
}

const isMain =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const useStdin = process.argv.includes('--stdin');
  const raw = useStdin
    ? readFileSync(0, 'utf8')
    : readFileSync(join(root, 'package.json'), 'utf8');
  const pkg = JSON.parse(raw);
  process.stdout.write(`${resolveNightlyBaseVersion(pkg)}\n`);
}
