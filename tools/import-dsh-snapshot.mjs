#!/usr/bin/env node
/**
 * Merge a portable DSH snapshot (tools/pack-dsh-snapshot.mjs) into a local
 * mirror directory that the dashboard reads as one extra source.
 *
 * Safety rules:
 *   - only paths under sessions/ and storages/session_projcache/ are accepted;
 *     absolute paths, "..", backslashes and symlinks are rejected;
 *   - an existing file is kept when it is newer than the snapshot entry;
 *   - the same archive is imported only once (tracked by its SHA-256 in
 *     <home>/.dsh-snapshot-imports.json); --force re-applies it;
 *   - nothing is ever deleted, and --dry-run writes nothing at all.
 *
 * Usage:
 *   node tools/import-dsh-snapshot.mjs --in vm.dshsnap --home ./vm-mirror
 *   node tools/import-dsh-snapshot.mjs --in vm.dshsnap --home ./vm-mirror --dry-run
 *
 * The mirror is a copy, not a second database: point the dashboard at the
 * backend home plus this mirror, and never add the origin home a second time.
 */
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';

const FORMAT = 'dsh-cost-snapshot';
const FORMAT_VERSION = 1;
const ALLOWED_ROOTS = ['sessions/', 'storages/session_projcache/'];
const MANIFEST = '.dsh-snapshot-imports.json';
const MAX_RECORDS = 500_000;

const HELP = `dsh-cost snapshot import — merge a portable snapshot into a mirror

Usage
  node tools/import-dsh-snapshot.mjs --in <file.dshsnap> --home <mirror-dir> [options]

Options
  --in <file>       snapshot produced by tools/pack-dsh-snapshot.mjs
  --home <dir>      mirror directory to write (required; created if missing)
  --dry-run         validate and report, write no files and no manifest
  --force           overwrite newer local files and re-import a known archive
  --max-bytes <n>   refuse more than n decompressed bytes (default 4294967296)
  -h, --help        show this help

The mirror is only a copy of the remote machine's logs. Do not import the
local machine's own DSH home and do not add the same home twice: the
dashboard merges sources by path, not by session id.
`;

class SnapshotError extends Error {}

function parseArgs(argv) {
  const options = { in: '', home: '', dryRun: false, force: false, maxBytes: 4 * 1024 * 1024 * 1024 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { options.help = true; continue; }
    const next = () => { const value = argv[i + 1]; if (value === undefined) throw new Error(`${arg} needs a value`); i += 1; return value; };
    if (arg === '--in') options.in = next();
    else if (arg === '--home') options.home = next();
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--force') options.force = true;
    else if (arg === '--max-bytes') options.maxBytes = Number(next());
    else throw new Error(`unknown option ${arg}`);
  }
  if (options.help) return options;
  if (!options.in) throw new Error('--in is required');
  if (!options.home) throw new Error('--home is required (use a dedicated mirror directory)');
  if (!Number.isFinite(options.maxBytes) || options.maxBytes <= 0) throw new Error('--max-bytes must be a positive number');
  return options;
}

function sha256File(path) {
  const hash = createHash('sha256');
  return new Promise((resolvePromise, reject) => {
    const input = createReadStream(path);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

function readManifest(home) {
  const path = join(home, MANIFEST);
  if (!existsSync(path)) return { path, data: { format: 'dsh-cost-snapshot-imports', version: 1, archives: [] } };
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.archives)) throw new Error('bad shape');
    return { path, data: parsed };
  } catch (error) {
    throw new SnapshotError(`cannot read ${path}: ${error.message}`);
  }
}

function writeManifest(manifest) {
  const temporary = manifest.path + '.tmp-' + process.pid;
  writeFileSync(temporary, JSON.stringify(manifest.data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  renameSync(temporary, manifest.path);
}

/** Reject paths that could escape the mirror or address another tree. */
export function validateSnapshotPath(value) {
  if (typeof value !== 'string' || value === '') return 'path must be a non-empty string';
  if (value.includes('\\')) return 'backslash in path';
  if (value.startsWith('/') || /^[A-Za-z]:/.test(value)) return 'absolute path';
  if (value.endsWith('/')) return 'directory path';
  const parts = value.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'empty, dot or dot-dot segment';
  if (!ALLOWED_ROOTS.some((root) => value.startsWith(root))) return 'path outside sessions/ and storages/session_projcache/';
  return null;
}

/** Walk every existing parent of <home>/<rel>, refusing symlinked components. */
function assertNoSymlinkParents(home, rel) {
  const parts = rel.split(sep).filter(Boolean);
  let current = home;
  for (let i = 0; i < parts.length - 1; i += 1) {
    current = join(current, parts[i]);
    if (!existsSync(current)) return;
    if (lstatSync(current).isSymbolicLink()) throw new SnapshotError('symlinked directory in mirror: ' + current);
    if (!lstatSync(current).isDirectory()) throw new SnapshotError('not a directory in mirror: ' + current);
  }
}

function base64LooksValid(text) {
  if (typeof text !== 'string' || text.length % 4 !== 0) return false;
  return /^[A-Za-z0-9+/]*={0,2}$/.test(text);
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`import-dsh-snapshot: ${error.message}\n\n${HELP}`);
    return 2;
  }
  if (options.help) { process.stdout.write(HELP); return 0; }

  const source = resolve(options.in);
  if (!existsSync(source)) throw new SnapshotError(`snapshot not found: ${source}`);
  const home = resolve(options.home);
  const archiveSha256 = await sha256File(source);
  const manifest = readManifest(home);

  const known = manifest.data.archives.find((entry) => entry.sha256 === archiveSha256);
  if (known && !options.force && !options.dryRun) {
    process.stdout.write(JSON.stringify({ ok: true, skipped: 'already-imported', archiveSha256, importedAt: known.importedAt, home }, null, 2) + '\n');
    return 0;
  }

  if (!options.dryRun) mkdirSync(home, { recursive: true });
  const stats = { added: 0, updated: 0, keptNewer: 0, identical: 0, rejected: 0, bytes: 0 };
  const rejectedReasons = new Map();
  const input = createReadStream(source);
  const gunzip = createGunzip();
  input.pipe(gunzip);
  const lines = createInterface({ input: gunzip, crlfDelay: Infinity });

  let lineNumber = 0;
  let header = null;
  let decompressed = 0;
  let limitHit = false;

  try {
    for await (const line of lines) {
      if (line.trim() === '') continue;
      lineNumber += 1;
      decompressed += Buffer.byteLength(line, 'utf8') + 1;
      if (decompressed > options.maxBytes) { limitHit = true; break; }
      if (lineNumber > MAX_RECORDS) throw new SnapshotError(`too many records (over ${MAX_RECORDS})`);

      let record;
      try {
        record = JSON.parse(line);
      } catch {
        stats.rejected += 1;
        rejectedReasons.set('invalid JSON line', (rejectedReasons.get('invalid JSON line') ?? 0) + 1);
        continue;
      }

      if (lineNumber === 1) {
        if (record === null || typeof record !== 'object' || record.format !== FORMAT || record.version !== FORMAT_VERSION) {
          throw new SnapshotError('not a dsh-cost snapshot or unsupported version');
        }
        header = record;
        continue;
      }

      const problem = validateSnapshotPath(record.path);
      if (problem !== null) {
        stats.rejected += 1;
        rejectedReasons.set(problem, (rejectedReasons.get(problem) ?? 0) + 1);
        continue;
      }
      if (!Number.isInteger(record.size) || record.size < 0 || !Number.isFinite(record.mtimeMs) || !/^[0-9a-f]{64}$/.test(String(record.sha256)) || !base64LooksValid(record.data)) {
        stats.rejected += 1;
        rejectedReasons.set('bad metadata or base64 payload', (rejectedReasons.get('bad metadata or base64 payload') ?? 0) + 1);
        continue;
      }

      const data = Buffer.from(record.data, 'base64');
      if (data.length !== record.size || createHash('sha256').update(data).digest('hex') !== record.sha256) {
        stats.rejected += 1;
        rejectedReasons.set('size or SHA-256 mismatch', (rejectedReasons.get('size or SHA-256 mismatch') ?? 0) + 1);
        continue;
      }

      const dest = resolve(home, ...record.path.split('/'));
      const rel = relative(home, dest);
      if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
        stats.rejected += 1;
        rejectedReasons.set('path escapes mirror', (rejectedReasons.get('path escapes mirror') ?? 0) + 1);
        continue;
      }
      try {
        assertNoSymlinkParents(home, rel);
      } catch (error) {
        stats.rejected += 1;
        rejectedReasons.set(error.message.startsWith('symlinked') ? 'symlinked path in mirror' : 'invalid parent in mirror', (rejectedReasons.get('symlinked path in mirror') ?? 0) + 1);
        continue;
      }

      let existing = null;
      try {
        existing = lstatSync(dest);
      } catch { /* new file */ }
      if (existing !== null) {
        if (existing.isSymbolicLink()) {
          stats.rejected += 1;
          rejectedReasons.set('symlink target refused', (rejectedReasons.get('symlink target refused') ?? 0) + 1);
          continue;
        }
        if (!existing.isFile()) {
          stats.rejected += 1;
          rejectedReasons.set('target is not a regular file', (rejectedReasons.get('target is not a regular file') ?? 0) + 1);
          continue;
        }
        if (!options.force) {
          const sameSize = existing.size === data.length;
          if (sameSize) {
            const existingHash = await sha256File(dest);
            if (existingHash === record.sha256) { stats.identical += 1; continue; }
          }
          if (existing.mtimeMs > record.mtimeMs) { stats.keptNewer += 1; continue; }
        }
      }

      if (!options.dryRun) {
        mkdirSync(dirname(dest), { recursive: true });
        assertNoSymlinkParents(home, rel);
        const temporary = dest + '.import-' + process.pid + '-' + createHash('sha256').update(record.path).digest('hex').slice(0, 8) + '.tmp';
        writeFileSync(temporary, data, { mode: 0o600 });
        utimesSync(temporary, new Date(record.mtimeMs), new Date(record.mtimeMs));
        try {
          renameSync(temporary, dest);
        } catch (error) {
          try { unlinkSync(dest); } catch { /* best effort */ }
          renameSync(temporary, dest);
        }
      }
      if (existing === null) stats.added += 1;
      else stats.updated += 1;
      stats.bytes += data.length;
    }
  } finally {
    lines.close();
    input.destroy();
  }

  if (limitHit) throw new SnapshotError(`decompressed data exceeds --max-bytes ${options.maxBytes}`);

  if (!options.dryRun) {
    const entry = {
      sha256: archiveSha256,
      label: header?.label ?? null,
      sourceCreatedAt: header?.createdAt ?? null,
      importedAt: new Date().toISOString(),
      added: stats.added,
      updated: stats.updated,
      keptNewer: stats.keptNewer,
      identical: stats.identical,
      rejected: stats.rejected,
      bytes: stats.bytes,
    };
    manifest.data.archives = manifest.data.archives.filter((item) => item.sha256 !== archiveSha256);
    manifest.data.archives.push(entry);
    manifest.data.archives = manifest.data.archives.slice(-50);
    writeManifest(manifest);
  }

  process.stdout.write(JSON.stringify({
    ok: stats.rejected === 0,
    dryRun: options.dryRun,
    archiveSha256,
    home,
    label: header?.label ?? null,
    counts: stats,
    rejectedReasons: Object.fromEntries(rejectedReasons),
  }, null, 2) + '\n');
  return stats.rejected === 0 ? 0 : 1;
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
  process.stderr.write(`import-dsh-snapshot: ${error instanceof SnapshotError ? error.message : (error && error.stack) || error}\n`);
  process.exitCode = 2;
});
