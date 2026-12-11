#!/usr/bin/env node
/**
 * Export a portable snapshot of one DSH home.
 *
 * Only the two trees the dashboard reads are exported:
 *   sessions/                          append-only session logs
 *   storages/session_projcache/        per-session projection cache
 *
 * Nothing else from the DSH home is touched: no .credentials.yaml, no
 * billing.json, no settings, no neighbouring projects. The result is one
 * gzip-compressed JSONL file (".dshsnap") that can be copied with scp, a USB
 * stick or any file transfer the operator already trusts, then merged on the
 * backend machine with tools/import-dsh-snapshot.mjs.
 *
 * This is a manual, one-shot export. It is not a live reverse push; the
 * receiving dashboard refreshes only after the next import.
 *
 * Usage:
 *   node tools/pack-dsh-snapshot.mjs --home ~/.dsh --out vm.dshsnap
 *   node tools/pack-dsh-snapshot.mjs --home ~/.dsh --out vm.dshsnap --label vm
 *
 * Options:
 *   --home <dir>       DSH home to read (default $DSH_HOME, then ~/.dsh)
 *   --out <file>       output file (default ./dsh-cost-snapshot.dshsnap)
 *   --label <name>     short source label stored in the header (default "remote")
 *   --force            overwrite an existing output file
 *   --max-file-mb <n>  refuse any single file larger than n MiB (default 256)
 *   --max-total-mb <n> refuse a source tree larger than n MiB (default 2048)
 *   -h, --help         show this help
 *
 * The archive contains session metadata (working directory, prompts, token
 * counts). Treat it as sensitive: keep it 0600, transfer it over SSH or a
 * trusted local medium, and delete it after the import.
 */
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, lstatSync, mkdirSync, readdirSync, statSync, unlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createGzip } from 'node:zlib';
import { once } from 'node:events';

const FORMAT = 'dsh-cost-snapshot';
const FORMAT_VERSION = 1;
const TREES = ['sessions', 'storages/session_projcache'];

const HELP = `dsh-cost snapshot export — package one DSH home for a manual copy

Usage
  node tools/pack-dsh-snapshot.mjs --home <dsh-home> --out <file.dshsnap> [options]

Options
  --home <dir>        DSH home to read (default $DSH_HOME, then ~/.dsh)
  --out <file>        output file (default ./dsh-cost-snapshot.dshsnap)
  --label <name>      short source label stored in the header (default "remote")
  --force             overwrite an existing output file
  --max-file-mb <n>   refuse a single file larger than n MiB (default 256)
  --max-total-mb <n>  refuse the source tree larger than n MiB (default 2048)
  -h, --help          show this help

Only <home>/sessions and <home>/storages/session_projcache are read.
The result is sensitive: it contains session metadata and token usage.
`;

function parseArgs(argv) {
  const options = { home: process.env.DSH_HOME || join(homedir(), '.dsh'), out: '', label: 'remote', force: false, maxFileMb: 256, maxTotalMb: 2048 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { options.help = true; continue; }
    const next = () => { const value = argv[i + 1]; if (value === undefined) throw new Error(`${arg} needs a value`); i += 1; return value; };
    if (arg === '--home') options.home = next();
    else if (arg === '--out') options.out = next();
    else if (arg === '--label') options.label = next();
    else if (arg === '--force') options.force = true;
    else if (arg === '--max-file-mb') options.maxFileMb = Number(next());
    else if (arg === '--max-total-mb') options.maxTotalMb = Number(next());
    else throw new Error(`unknown option ${arg}`);
  }
  if (options.help) return options;
  if (!Number.isFinite(options.maxFileMb) || options.maxFileMb <= 0) throw new Error('--max-file-mb must be a positive number');
  if (!Number.isFinite(options.maxTotalMb) || options.maxTotalMb <= 0) throw new Error('--max-total-mb must be a positive number');
  if (!/^[A-Za-z0-9._-]{1,32}$/.test(options.label)) throw new Error('--label must be 1-32 characters of A-Z a-z 0-9 . _ -');
  if (options.out === '') options.out = resolve('dsh-cost-snapshot.dshsnap');
  return options;
}

/** Recursively list regular files under one tree, skipping symlinks. */
function collect(root, prefix, files, skipped) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = join(root, entry.name);
    if (entry.isSymbolicLink()) { skipped.push(prefix + '/' + entry.name); continue; }
    if (entry.isDirectory()) collect(full, prefix + '/' + entry.name, files, skipped);
    else if (entry.isFile()) files.push({ path: prefix + '/' + entry.name, full });
  }
}

/** Thrown for operator errors, so main() can print one line instead of a stack. */
class SnapshotError extends Error {}

async function writeLine(stream, value) {
  if (!stream.write(JSON.stringify(value) + '\n')) await once(stream, 'drain');
}

function hashFile(path) {
  const hash = createHash('sha256');
  return new Promise((resolvePromise, reject) => {
    const input = createReadStream(path);
    input.on('error', reject);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`pack-dsh-snapshot: ${error.message}\n\n${HELP}`);
    return 2;
  }
  if (options.help) { process.stdout.write(HELP); return 0; }

  const home = resolve(options.home);
  const out = resolve(options.out);
  if (!existsSync(home) || !statSync(home).isDirectory()) throw new SnapshotError(`DSH home not found: ${home}`);
  if (existsSync(out)) {
    if (!options.force) throw new SnapshotError(`output already exists: ${out} (use --force to replace it)`);
    unlinkSync(out);
  }

  const files = [];
  const skipped = [];
  for (const tree of TREES) collect(join(home, tree), tree, files, skipped);
  if (files.length === 0) throw new SnapshotError(`no sessions or projcache under ${home}; is this a DSH home?`);

  const maxFileBytes = options.maxFileMb * 1024 * 1024;
  const maxTotalBytes = options.maxTotalMb * 1024 * 1024;
  let totalBytes = 0;
  const details = [];
  for (const file of files) {
    const info = lstatSync(file.full);
    if (!info.isFile()) { skipped.push(file.path); continue; }
    if (info.size > maxFileBytes) throw new SnapshotError(`${file.path} is ${info.size} bytes, over --max-file-mb ${options.maxFileMb}`);
    totalBytes += info.size;
    if (totalBytes > maxTotalBytes) throw new SnapshotError(`source tree exceeds --max-total-mb ${options.maxTotalMb}`);
    details.push({ ...file, size: info.size, mtimeMs: info.mtimeMs });
  }

  mkdirSync(dirname(out), { recursive: true });
  const output = createWriteStream(out, { mode: 0o600 });
  const gzip = createGzip({ level: 6 });
  gzip.pipe(output);
  const aborted = once(output, 'error').then(([error]) => { throw error; });

  try {
    await writeLine(gzip, {
      format: FORMAT,
      version: FORMAT_VERSION,
      createdAt: new Date().toISOString(),
      label: options.label,
      fileCount: details.length,
      totalBytes,
    });
    for (const detail of details) {
      const data = await readFile(detail.full);
      const sha256 = createHash('sha256').update(data).digest('hex');
      await writeLine(gzip, {
        path: detail.path,
        size: detail.size,
        mtimeMs: Math.round(detail.mtimeMs),
        sha256,
        data: data.toString('base64'),
      });
    }
    gzip.end();
    await Promise.race([once(output, 'finish'), aborted]);
  } catch (error) {
    gzip.destroy();
    output.destroy();
    try { unlinkSync(out); } catch { /* best effort */ }
    throw error;
  }

  const archiveSha256 = await hashFile(out);
  const archiveBytes = statSync(out).size;
  process.stdout.write(JSON.stringify({
    ok: true,
    format: FORMAT,
    version: FORMAT_VERSION,
    label: options.label,
    home,
    out,
    files: details.length,
    sourceBytes: totalBytes,
    archiveBytes,
    archiveSha256,
    skippedSymlinks: skipped.length,
  }, null, 2) + '\n');
  return 0;
}


main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((error) => {
  process.stderr.write(`pack-dsh-snapshot: ${error instanceof SnapshotError ? error.message : (error && error.stack) || error}\n`);
  process.exitCode = 1;
});
