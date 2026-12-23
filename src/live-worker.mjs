/**
 * Background scan worker for the live dashboard.
 *
 * One worker owns one SessionAnalysisCache and runs scans serially. The HTTP
 * server only sends scan requests and receives complete report snapshots, so a
 * slow scan can never block request handling or health checks.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import { collectLiveReport } from './live.mjs';
import { SessionAnalysisCache } from './live-cache.mjs';

if (parentPort === null) {
  throw new Error('live-worker.mjs must run as a worker thread');
}

const cache = new SessionAnalysisCache(workerData?.cacheOptions ?? {});
const rawDelay = Number(workerData?.scanDelayMs) || 0;
const scanDelayMs = rawDelay > 0 ? rawDelay : 0;

// Keep message processing strictly serial even when an artificial test delay
// yields to the event loop between scans.
let queue = Promise.resolve();

function enqueue(task) {
  queue = queue.then(task).catch((error) => {
    try {
      parentPort.postMessage({ type: 'worker-error', message: error instanceof Error ? error.message : String(error) });
    } catch {
      /* parent is gone */
    }
  });
}

parentPort.on('message', (message) => {
  if (message === null || typeof message !== 'object') return;
  if (message.type === 'clear-cache') {
    cache.clear();
    return;
  }
  if (message.type !== 'scan') return;
  const { id, options } = message;
  enqueue(async () => {
    if (scanDelayMs > 0) await delay(scanDelayMs);
    const started = Date.now();
    try {
      const report = collectLiveReport({
        ...(options ?? {}),
        analysisCache: cache,
        onWarning(warning) {
          parentPort.postMessage({ type: 'warning', id, message: warning });
        },
      });
      parentPort.postMessage({
        type: 'result',
        id,
        ok: true,
        report,
        scanMs: Math.max(1, Date.now() - started),
        cache: cache.stats(),
      });
    } catch (error) {
      parentPort.postMessage({
        type: 'result',
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        scanMs: Math.max(1, Date.now() - started),
        cache: cache.stats(),
      });
    }
  });
});
