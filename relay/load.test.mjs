import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import { routeCredentials } from './fixtures/client.mjs';
import { testRelay } from './fixtures/transport.mjs';

const mib = bytes => Number((bytes / 1024 ** 2).toFixed(2));

const pairCount = 10;
test(`load: ${pairCount} pairs, four passes in both directions`, { timeout: 30_000 }, async t => {
  const relay = testRelay(t);
  const routes = await Promise.all(Array.from({ length: pairCount }, routeCredentials));
  const key = await webcrypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt']);
  const body = Buffer.alloc(1_024, 7);
  const frames = await Promise.all(Array.from({ length: pairCount * 8 }, async (_, index) => {
    const iv = Buffer.alloc(12);
    iv.writeUInt32BE(index + 1, 8);
    const encrypted = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, body);
    return Buffer.concat([iv, Buffer.from(encrypted)]);
  }));
  global.gc?.();
  const baseline = process.memoryUsage();
  const pairs = await Promise.all(routes.map(async route => {
    const desktop = relay.socket();
    const mobile = relay.socket();
    await Promise.all([desktop.connect(route.desktop), mobile.connect(route.mobile)]);
    return { desktop, mobile };
  }));
  const connections = pairs.flatMap(({ desktop, mobile }) => [desktop, mobile])
    .filter(socket => socket.readyState === 1).length;
  assert.equal(connections, 2 * pairCount);

  const latencies = [];
  const samples = [process.memoryUsage()];
  for (let round = 0; round < 4; round++) {
    async function forward(source, target, frame) {
      const start = performance.now();
      const bytes = await source.request(frame, target, 'binary');
      latencies.push(performance.now() - start);
      assert.deepEqual(bytes, frame);
    }
    const deliveries = pairs.flatMap(({ desktop, mobile }, index) => {
      const offset = 2 * (round * pairCount + index);
      return [forward(desktop, mobile, frames[offset]), forward(mobile, desktop, frames[offset + 1])];
    });
    samples.push(process.memoryUsage());
    await Promise.all(deliveries);
    samples.push(process.memoryUsage());
  }
  assert.equal(latencies.length, pairCount * 8);
  latencies.sort((a, b) => a - b);
  const percentile = p => Number(latencies[Math.ceil(p * latencies.length) - 1].toFixed(2));
  t.diagnostic(JSON.stringify({
    pairs: pairCount, connections, packets: latencies.length,
    p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: percentile(1),
    baselineRssMiB: mib(baseline.rss),
    maxSampledRssMiB: mib(Math.max(...samples.map(value => value.rss))),
    maxSampledHeapMiB: mib(Math.max(...samples.map(value => value.heapUsed))),
  }));
});
