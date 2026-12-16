import { chromium } from 'playwright-core';
import { build, preview } from 'vite';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { cpus, loadavg, platform } from 'node:os';

const positive = (key, fallback) => {
  const v = Number(process.env[key] ?? fallback);
  if (!Number.isSafeInteger(v) || v < 1) throw Error(key);
  return v;
};
const rounds = positive('ROUNDS', 7),
  samples = positive('SAMPLES', 20),
  rows = positive('ROWS', 1000),
  size = positive('SIZE', rows);
if (size < rows) throw Error('SIZE must cover ROWS');
const heapOnly = process.env.HEAP_ONLY === '1';
const cycles = positive('CYCLES', 3);
const libs = [
  'blac',
  'blac-select',
  'zustand',
  'rtk',
  'jotai',
  'jotai-rows',
  'mobx',
  'valtio',
];
const seed = positive('SEED', 42);
function shuffle(values, state) {
  const order = [...values];
  for (let i = order.length - 1; i > 0; i--) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const j = Math.floor((state / 2 ** 32) * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}
const output = process.env.OUT ?? `/tmp/blac-${Date.now()}.jsonl`;
const versions = Object.fromEntries(
  [
    'react',
    'react-dom',
    'zustand',
    '@reduxjs/toolkit',
    'react-redux',
    'jotai',
    'mobx',
    'mobx-react-lite',
    'valtio',
    '@dirtytalk/structural',
    '@dirtytalk/engine',
  ].map((name) => [
    name,
    JSON.parse(readFileSync('node_modules/' + name + '/package.json', 'utf8'))
      .version,
  ]),
);
const lockfile = createHash('sha256')
  .update(readFileSync('../../pnpm-lock.yaml'))
  .digest('hex');
await build({ mode: 'compare' });
const server = await preview({
  mode: 'compare',
  preview: { host: '127.0.0.1', port: 0 },
});
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' });
  console.log(output);
  writeFileSync(
    output,
    JSON.stringify({
      seed,
      rows,
      size,
      samples,
      rounds,
      cycles,
      heapOnly,
      lockfile,
      libs,
      versions,
      chrome: browser.version(),
      node: process.version,
      cpu: cpus()[0].model,
      platform: platform(),
      revision: execFileSync('git', ['rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim(),
      dirty: !!execFileSync('git', ['status', '--porcelain']).length,
    }) + '\n',
    { flag: 'wx' },
  );
  async function measure(lib, memory, rotation) {
    const page = await browser.newPage();
    try {
      const errors = [];
      page.on('pageerror', (error) => errors.push(error));
      await page.goto(server.resolvedUrls.local[0] + 'compare.html');
      if (!(await page.evaluate(() => window.crossOriginIsolated)))
        throw Error('Cross-origin isolation required');
      const call = (op, ...args) =>
        page.evaluate(
          ([op, ...args]) => window.bench[op](...args),
          [op, ...args],
        );
      const run = (count, validate) =>
        call('run', lib, rows, size, count, validate, rotation);
      let result;
      if (memory) {
        const session = await page.context().newCDPSession(page);
        const heap = async () => {
          await call('settle');
          await session.send('HeapProfiler.collectGarbage');
          return (await session.send('Runtime.getHeapUsage')).usedSize;
        };
        const measurements = [];
        for (let i = 0; i <= cycles; i++) {
          const base = await heap();
          await call('setup', lib, rows, size);
          const store = await heap();
          await call('mount');
          const mounted = await heap();
          await call('churn', lib);
          const updated = await heap();
          await call('teardown');
          const end = await heap();
          if (i) measurements.push({ base, store, mounted, updated, end });
        }
        result = { cycles: measurements };
      } else {
        const cold = await run(0, false);
        await run(2, true);
        await run(4, false);
        await call('settle');
        result = {
          coldSetup: cold.setup,
          coldMount: cold.mount,
          ...(await run(samples, false)),
        };
      }
      if (errors.length) throw errors[0];
      return result;
    } finally {
      await page.close();
    }
  }
  for (let r = 0; r < rounds; r++) {
    if (r) {
      await browser.close();
      browser = await chromium.launch({ channel: 'chrome' });
    }
    const roundSeed = createHash('sha256')
      .update(seed + '/' + r)
      .digest()
      .readUInt32LE();
    const rotation = seed + r;
    for (const memory of heapOnly ? [true] : [false, true]) {
      const order = shuffle(memory ? [...libs, 'none'] : libs, roundSeed);
      for (const lib of order) {
        const data = await measure(lib, memory, rotation);
        appendFileSync(
          output,
          JSON.stringify({
            round: r,
            roundSeed,
            rotation,
            load: loadavg()[0],
            lib,
            ...data,
          }) + '\n',
        );
        console.log(r, lib, memory ? 'heap' : 'timing');
      }
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
