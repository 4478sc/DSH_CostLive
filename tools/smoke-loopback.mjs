#!/usr/bin/env node
/**
 * Bounded loopback smoke test for a package or a checkout.
 *
 * 1. builds synthetic demo data with tools/make-demo-home.mjs;
 * 2. starts bin/dsh-cost-live.mjs on 127.0.0.1 on a free port;
 * 3. waits for /api/health, then for one page request;
 * 4. always stops the child and deletes the temporary data.
 *
 * Only loopback is used. It never touches the real DSH home, a production
 * service, a scheduled task or a firewall rule.
 *
 *   node tools/smoke-loopback.mjs [--root <package-dir>] [--timeout <seconds>]
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const options = { root: resolve(HERE, '..'), timeout: 60 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') { options.help = true; continue; }
    if (arg === '--root') { options.root = resolve(argv[i + 1] ?? ''); i += 1; continue; }
    if (arg === '--timeout') { options.timeout = Number(argv[i + 1]); i += 1; continue; }
    throw new Error('unknown option ' + arg);
  }
  if (!Number.isFinite(options.timeout) || options.timeout <= 0) throw new Error('--timeout must be positive');
  return options;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

function runChild(args, cwd, outFile, errFile) {
  const outFd = openSync(outFile, 'w');
  const errFd = openSync(errFile, 'w');
  const child = spawn(process.execPath, args, { cwd, stdio: ['ignore', outFd, errFd], windowsHide: true });
  closeSync(outFd);
  closeSync(errFd);
  return child;
}

function waitExit(child, ms) {
  return new Promise((resolveExit) => {
    if (child.exitCode !== null) { resolveExit(true); return; }
    const timer = setTimeout(() => resolveExit(false), ms);
    child.once('exit', () => { clearTimeout(timer); resolveExit(true); });
  });
}

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write('usage: node tools/smoke-loopback.mjs [--root <dir>] [--timeout <seconds>]\n');
    return 0;
  }
  const root = options.root;
  const serverEntry = join(root, 'bin', 'dsh-cost-live.mjs');
  const demoGenerator = join(root, 'tools', 'make-demo-home.mjs');
  for (const file of [serverEntry, demoGenerator]) {
    if (!existsSync(file)) throw new Error('missing package file: ' + file);
  }

  const workspace = mkdtempSync(join(tmpdir(), 'dsh cost smoke '));
  const demoHome = join(workspace, 'demo home');
  const logs = join(workspace, 'logs');
  mkdirSync(logs, { recursive: true });
  const deadline = Date.now() + options.timeout * 1000;
  let child = null;
  const summary = { ok: false, root, demoHome, port: null, health: null, pageStatus: null, stopped: false };

  try {
    const generatorOut = join(logs, 'demo.out.log');
    const generatorErr = join(logs, 'demo.err.log');
    const generator = runChild([demoGenerator, demoHome], root, generatorOut, generatorErr);
    if (!(await waitExit(generator, 30_000)) || generator.exitCode !== 0) {
      throw new Error('demo generator failed: ' + readFileSync(generatorErr, 'utf8').slice(-2000));
    }

    const port = await freePort();
    summary.port = port;
    const serverOut = join(logs, 'server.out.log');
    const serverErr = join(logs, 'server.err.log');
    child = runChild([serverEntry, '--home', demoHome, '--host', '127.0.0.1', '--port', String(port), '--no-open'], root, serverOut, serverErr);

    let health = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error('server exited early: ' + readFileSync(serverErr, 'utf8').slice(-2000));
      }
      try {
        const response = await fetch('http://127.0.0.1:' + port + '/api/health', { signal: AbortSignal.timeout(2000) });
        if (response.ok) { health = await response.json(); break; }
      } catch { /* not listening yet */ }
      await sleep(300);
    }
    if (health === null) throw new Error('server did not become healthy within ' + options.timeout + 's: ' + readFileSync(serverErr, 'utf8').slice(-2000));
    summary.health = { ok: health.ok, sessions: health.sessions, version: health.version, scans: health.scans };
    if (health.ok !== true) throw new Error('health.ok is not true');

    const page = await fetch('http://127.0.0.1:' + port + '/', { signal: AbortSignal.timeout(5000) });
    summary.pageStatus = page.status;
    if (page.status !== 200) throw new Error('page status ' + page.status);
    const html = await page.text();
    if (!html.includes('DSH_CostLive') && !html.toLowerCase().includes('cost')) throw new Error('unexpected page body');

    summary.ok = true;
    summary.stopped = true;
    return summary;
  } finally {
    if (child !== null && child.exitCode === null) {
      child.kill('SIGTERM');
      if (!(await waitExit(child, 10_000))) {
        child.kill('SIGKILL');
        await waitExit(child, 5000);
      }
    }
    rmSync(workspace, { recursive: true, force: true });
  }
}

main(process.argv.slice(2)).then((summary) => {
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.exitCode = summary.ok ? 0 : 1;
}).catch((error) => {
  process.stderr.write('smoke-loopback: ' + ((error && error.message) || error) + '\n');
  process.exitCode = 1;
});
