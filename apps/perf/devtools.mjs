import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const src = (path) => fileURLToPath(new URL(path, import.meta.url));
const server = await createServer({
  root: src('../examples/'),
  server: { host: '127.0.0.1', port: 0 },
  logLevel: 'error',
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch(
    process.env.CHROME_PATH
      ? { executablePath: process.env.CHROME_PATH }
      : { channel: 'chrome' },
  );
  console.log('Chromium', browser.version());
  for (const mode of ['uninstalled', 'closed', 'idle', 'watch', 'large']) {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    const cdp = await page.context().newCDPSession(page);
    const heap = async () => {
      await cdp.send('HeapProfiler.collectGarbage');
      return (await cdp.send('Runtime.getHeapUsage')).usedSize;
    };
    await page.route('https://**/*', (route) => route.abort());
    await page.goto(server.resolvedUrls.local[0]);
    const toggle = page.getByRole('button', { name: /Toggle BlaC/ });
    await toggle.waitFor();
    await page.evaluate(
      async ({ dir, mode }) => {
        const { getPluginManager } = await import(
          dir + 'blac-core/src/plugins.ts'
        );
        const { acquire, Cubit } = await import(dir + 'blac-core/src/index.ts');
        const { createDevToolsAgent, AGENT_HOOK } = await import(
          dir + 'devtools-connect/src/index.ts'
        );
        const manager = getPluginManager();
        manager.clear();
        if (mode !== 'uninstalled') {
          manager.install(createDevToolsAgent({ traceConsumers: true }));
          const hook = window[AGENT_HOOK];
          const connect = hook.connect;
          hook.connect = (transport) => {
            const send = transport.send;
            transport.send = (msg) => {
              if (msg.t === 'history') window.pages.push(msg);
              send(msg);
            };
            return connect(transport);
          };
        }
        window.pages = [];
        window.framesDone = async () => {
          for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
        };
        class Probe extends Cubit {
          constructor() {
            super({ count: 0 });
          }
          increment() {
            this.patch({ count: this.state.count + 1 });
          }
        }
        window.setup = async () => {
          const start = performance.now();
          const all = Array.from({ length: 1000 }, (_, id) =>
            acquire(Probe, { args: { id } }),
          );
          if (new Set(all).size !== 1000)
            throw Error('Expected 1,000 instances');
          window.probe = all[0];
          if (mode === 'large')
            window.probe.patch({ rows: Array(80).fill('X'.repeat(1024)) });
          for (let i = 0; i < 50; i++) {
            window.probe.increment();
            await Promise.resolve();
          }
          return performance.now() - start;
        };
        window.longTasks = [];
        new PerformanceObserver((list) =>
          window.longTasks.push(...list.getEntries().map((e) => e.duration)),
        ).observe({ type: 'longtask' });
      },
      { dir: '/@fs' + src('../../packages/'), mode },
    );
    const before = await heap();
    const setupMs = await page.evaluate(() => window.setup());
    await page.evaluate(() => window.framesDone());
    let clickMs;
    if (['idle', 'watch', 'large'].includes(mode)) {
      await toggle.click();
      const panel = page.locator('.bd');
      await panel.locator('.list-pane [data-row]').first().waitFor();
      if (mode !== 'idle') {
        clickMs = await panel.evaluate(async (el) => {
          const start = performance.now();
          el.querySelector('.list-pane [data-row]').click();
          await window.framesDone();
          if (!el.querySelector('.tree')) throw Error('Selection failed');
          return performance.now() - start;
        });
      }
    }
    const result = await page.evaluate(async (mode) => {
      const start = performance.now();
      for (let i = 0; i < 1000; i++) {
        window.probe.increment();
        await Promise.resolve();
      }
      const updateMs = performance.now() - start;
      await window.framesDone();
      const settledMs = performance.now() - start;
      const pacedStart = performance.now();
      for (let i = 0; i < 30; i++) {
        await new Promise(requestAnimationFrame);
        window.probe.increment();
      }
      const pacedMs = performance.now() - pacedStart;
      await window.framesDone();
      if (mode === 'watch' || mode === 'large') {
        const last = window.pages[window.pages.length - 1];
        if (!last || last.entries[last.entries.length - 1]?.version !== 1080)
          throw Error('Watch did not receive all updates');
      }
      const bytes = window.pages.map(
        (m) => new TextEncoder().encode(JSON.stringify(m)).length,
      );
      if (bytes.some((size) => size > 1024 * 1024))
        throw Error('Oversized history message');
      window.pages = [];
      return {
        updateMs,
        settledMs,
        pacedMs,
        messages: bytes.length,
        totalHistoryBytes: bytes.reduce((a, b) => a + b, 0),
        maxHistoryBytes: Math.max(0, ...bytes),
        longTasks: window.longTasks,
      };
    }, mode);
    const heapKiB = Math.round(((await heap()) - before) / 1024);
    console.log(
      JSON.stringify({ mode, setupMs, clickMs, ...result, heapKiB }, (_k, v) =>
        typeof v === 'number' ? Math.round(v * 10) / 10 : v,
      ),
    );
    await page.close();
  }
} finally {
  await browser?.close();
  await server.close();
}
