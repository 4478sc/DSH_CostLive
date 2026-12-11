import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { after, test } from 'node:test';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1');
const PACK = join(ROOT, 'tools', 'pack-dsh-snapshot.mjs');
const IMPORT = join(ROOT, 'tools', 'import-dsh-snapshot.mjs');
const temp = mkdtempSync(join(tmpdir(), 'dsh snapshot test '));
after(() => rmSync(temp, { recursive: true, force: true }));

let runSequence = 0;

// The DSH sandbox blocks piped stdio for child processes, so redirect to files.
function run(script, args) {
  const outFile = join(temp, 'run-' + (runSequence += 1) + '.out');
  const errFile = join(temp, 'run-' + runSequence + '.err');
  const outFd = openSync(outFile, 'w');
  const errFd = openSync(errFile, 'w');
  const result = spawnSync(process.execPath, [script, ...args], { stdio: ['ignore', outFd, errFd] });
  closeSync(outFd);
  closeSync(errFd);
  const stdout = readFileSync(outFile, 'utf8');
  const stderr = readFileSync(errFile, 'utf8');
  unlinkSync(outFile);
  unlinkSync(errFile);
  assert.equal(result.error, undefined, result.error && result.error.message);
  return { code: result.status, stdout, stderr };
}

function writeSession(home, workspace, id, text, mtime) {
  const dir = join(home, 'sessions', workspace, id);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'session.v4.jsonl');
  writeFileSync(file, text);
  const when = new Date(mtime);
  utimesSync(file, when, when);
  return file;
}

function homeWith(name, id = 's1', text = '{"type":"session","id":"' + id + '"}\n', mtime = Date.now() - 60_000) {
  const home = join(temp, name);
  writeSession(home, 'workspace one', id, text, mtime);
  const cache = join(home, 'storages', 'session_projcache', 'sessions');
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, id + '.json'), JSON.stringify({ id, tokens: 10 }));
  writeFileSync(join(home, '.credentials.yaml'), 'OPENCODE_GO_API_KEY: should-not-be-exported\n');
  return home;
}

test('pack then import copies sessions and projcache only', () => {
  const home = homeWith('source home');
  const out = join(temp, 'snap shots', 'vm snapshot.dshsnap');
  const packed = run(PACK, ['--home', home, '--out', out, '--label', 'vm']);
  assert.equal(packed.code, 0, packed.stderr);
  const summary = JSON.parse(packed.stdout);
  assert.equal(summary.files, 2);
  assert.match(summary.archiveSha256, /^[0-9a-f]{64}$/);
  assert.equal(statSync(out).size > 0, true);
  const raw = gunzipSync(readFileSync(out)).toString('utf8');
  assert.match(raw, /sessions\/workspace one\/s1\/session\.v4\.jsonl/u);
  assert.doesNotMatch(raw, /credentials/u);
  assert.doesNotMatch(raw, /OPENCODE_GO_API_KEY/u);

  const mirror = join(temp, 'mirror dir');
  const imported = run(IMPORT, ['--in', out, '--home', mirror]);
  assert.equal(imported.code, 0, imported.stderr);
  const result = JSON.parse(imported.stdout);
  assert.equal(result.counts.added, 2);
  assert.equal(readFileSync(join(mirror, 'sessions', 'workspace one', 's1', 'session.v4.jsonl'), 'utf8'), '{"type":"session","id":"s1"}\n');
  assert.ok(existsSync(join(mirror, '.dsh-snapshot-imports.json')));

  const again = run(IMPORT, ['--in', out, '--home', mirror]);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(JSON.parse(again.stdout).skipped, 'already-imported');
});

test('a newer mirror file is not overwritten', () => {
  const home = homeWith('older source', 's2', 'new text\n', Date.now() - 3_600_000);
  const out = join(temp, 'older.dshsnap');
  assert.equal(run(PACK, ['--home', home, '--out', out]).code, 0);
  const mirror = join(temp, 'newer mirror');
  mkdirSync(join(mirror, 'sessions', 'workspace one', 's2'), { recursive: true });
  const target = join(mirror, 'sessions', 'workspace one', 's2', 'session.v4.jsonl');
  writeFileSync(target, 'local newer\n');
  const future = new Date(Date.now() + 3_600_000);
  utimesSync(target, future, future);
  const imported = run(IMPORT, ['--in', out, '--home', mirror]);
  assert.equal(imported.code, 0, imported.stderr);
  assert.equal(JSON.parse(imported.stdout).counts.keptNewer, 1);
  assert.equal(readFileSync(target, 'utf8'), 'local newer\n');
});

test('path traversal and absolute paths are rejected', () => {
  const payload = [
    JSON.stringify({ format: 'dsh-cost-snapshot', version: 1, createdAt: new Date().toISOString(), label: 'evil' }),
    JSON.stringify({ path: '../outside.json', size: 4, mtimeMs: Date.now(), sha256: 'a'.repeat(64), data: Buffer.from('evil').toString('base64') }),
    JSON.stringify({ path: '/abs.json', size: 4, mtimeMs: Date.now(), sha256: 'b'.repeat(64), data: Buffer.from('evil').toString('base64') }),
  ].join('\n') + '\n';
  const out = join(temp, 'evil.dshsnap');
  writeFileSync(out, gzipSync(payload));
  const mirror = join(temp, 'safe mirror');
  const imported = run(IMPORT, ['--in', out, '--home', mirror]);
  assert.equal(imported.code, 1);
  const result = JSON.parse(imported.stdout);
  assert.equal(result.counts.rejected, 2);
  assert.equal(existsSync(join(temp, 'outside.json')), false);
});

test('dry-run writes nothing', () => {
  const home = homeWith('dry source', 's3');
  const out = join(temp, 'dry.dshsnap');
  assert.equal(run(PACK, ['--home', home, '--out', out]).code, 0);
  const mirror = join(temp, 'dry mirror');
  const imported = run(IMPORT, ['--in', out, '--home', mirror, '--dry-run']);
  assert.equal(imported.code, 0, imported.stderr);
  assert.equal(JSON.parse(imported.stdout).counts.added, 2);
  assert.equal(existsSync(mirror), false);
});

test('export refuses a missing home and an existing output without --force', () => {
  const missing = run(PACK, ['--home', join(temp, 'does not exist'), '--out', join(temp, 'x.dshsnap')]);
  assert.notEqual(missing.code, 0);
  const home = homeWith('existing source', 's4');
  const out = join(temp, 'existing.dshsnap');
  assert.equal(run(PACK, ['--home', home, '--out', out]).code, 0);
  const second = run(PACK, ['--home', home, '--out', out]);
  assert.notEqual(second.code, 0);
  assert.match(second.stderr, /use --force/u);
});
