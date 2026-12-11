import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { collectPackageFiles, scanStaged, stagePayload } from '../tools/build-packages.mjs';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/u, '$1');
const temp = mkdtempSync(join(tmpdir(), 'dsh packaging test '));
after(() => rmSync(temp, { recursive: true, force: true }));

test('allowlist contains runtime files and excludes tests, data and local settings', () => {
  const files = collectPackageFiles(ROOT);
  for (const required of [
    'package.json',
    'bin/dsh-cost-live.mjs',
    'src/live-server.mjs',
    'docs/INSTALL.md',
    'docs/INSTALL.zh.md',
    'start-live.cmd',
    'start-live.sh',
    'export-snapshot.sh',
    'import-snapshot.cmd',
    'tunnel-to-backend.sh',
    'tools/build-packages.mjs',
    'config/vm-sync.local.cmd.example',
  ]) assert.ok(files.includes(required), 'missing ' + required);

  for (const file of files) {
    assert.doesNotMatch(file, /(^|\/)test\//u);
    assert.doesNotMatch(file, /(^|\/)\.git\//u);
    assert.doesNotMatch(file, /(^|\/)sessions\//u);
    assert.doesNotMatch(file, /(^|\/)storages\//u);
    assert.doesNotMatch(file, /\.local\.(json|cmd)$/u);
    assert.doesNotMatch(file, /\.dshsnap$/u);
    assert.doesNotMatch(file, /(^|\/)node_modules\//u);
    assert.doesNotMatch(file, /(^|\/)out\//u);
  }
  assert.equal(files.includes('config/vm-sync.local.cmd'), false);
  assert.equal(files.includes('config/billing.local.json'), false);
});

test('staged payload has the expected launchers and line endings', () => {
  const stage = join(temp, 'payload windows');
  const files = stagePayload(ROOT, stage, '1.2.0', { mode: 'windows' });
  assert.ok(files.length > 60);
  assert.ok(existsSync(join(stage, 'PACKAGE-MANIFEST.json')));
  assert.ok(existsSync(join(stage, 'bin', 'dsh-cost-live.mjs')));

  const cmd = readFileSync(join(stage, 'start-live.cmd'), 'utf8');
  assert.equal(cmd.includes('\r\n'), true);
  assert.equal(cmd.replace(/\r\n/gu, '').includes('\n'), false, 'every .cmd newline is CRLF');

  const sh = readFileSync(join(stage, 'start-live.sh'), 'utf8');
  assert.equal(sh.includes('\r'), false, '.sh uses LF only');

  assert.deepEqual(scanStaged(stage, files), []);
  assert.ok(statSync(join(stage, 'package.json')).size > 0);
});

test('the content scan catches a token and a real local path', () => {
  const stage = join(temp, 'payload scan');
  const files = stagePayload(ROOT, stage, '1.2.0', { mode: 'linux' });
  const target = join(stage, 'docs', 'INSTALL.md');
  writeFileSync(target, readFileSync(target, 'utf8') + '\ntoken ghp_' + 'A'.repeat(30) + '\n');
  writeFileSync(join(stage, 'README.md'), readFileSync(join(stage, 'README.md'), 'utf8') + '\n' + process.cwd() + '\n');
  const problems = scanStaged(stage, files);
  assert.ok(problems.some((line) => line.includes('GitHub personal access token')), problems.join('\n'));
  assert.ok(problems.some((line) => line.includes('local absolute path')), problems.join('\n'));
});

test('a staged payload does not include session logs or credentials', () => {
  const stage = join(temp, 'payload privacy');
  const files = stagePayload(ROOT, stage, '1.2.0', { mode: 'windows' });
  for (const file of files) {
    assert.doesNotMatch(file, /credentials/iu);
    assert.doesNotMatch(file, /session\.v4\.jsonl\.zstd$/u);
  }
  const readme = readFileSync(join(stage, 'README.md'), 'utf8');
  assert.match(readme, /安装包与四种部署方式/u);
});
