import { expect, it, vi } from 'vite-plus/test';
import { Cubit, StateContainerRegistry } from '@blac/core';
import { deferred } from './testUtils';
import { latestTask, settleTasks, trackTask } from './tasks';

class Host extends Cubit<Record<string, never>> {
  constructor() {
    super({});
  }
}

it('ignores stale completions and aborts even when an owner never activated', async () => {
  const host = new Host();
  const committed = vi.fn();
  const signals: AbortSignal[] = [];
  const task = latestTask(
    host,
    async (signal, value: string) => {
      signals.push(signal);
      return value;
    },
    committed,
  );
  await Promise.all([task('old'), task('current')]);
  const pending = task('disposed');
  host.dispose();
  await pending;
  expect(signals.map((signal) => signal.aborted)).toEqual([true, false, true]);
  expect(committed.mock.calls).toEqual([['current']]);
});

it('keeps the newest invocation when abort handlers start another request', async () => {
  const host = new Host();
  const committed = vi.fn();
  const task = latestTask(
    host,
    async (signal, value: string) => {
      if (value === 'old')
        signal.addEventListener('abort', () => void task('newest'));
      return value;
    },
    committed,
  );
  await Promise.all([task('old'), task('middle')]);
  await settleTasks();
  expect(committed.mock.calls).toEqual([['newest']]);
  host.dispose();
});

it('drains work started by the awaiting caller', async () => {
  const host = new Host();
  const next = deferred<void>();
  const drained = vi.fn();
  const start = trackTask(host, Promise.resolve()).then(() => {
    void trackTask(host, next.promise);
  });
  const flush = settleTasks().then(drained);
  await start;
  const early = drained.mock.calls.length;
  next.resolve();
  await flush;
  expect(early).toBe(0);
  host.dispose();
});

it('drains nested work only for the chosen registry and preserves rejections', async () => {
  const registry = new StateContainerRegistry();
  const host = registry.ensure(Host);
  const completed = vi.fn();
  const outer = trackTask(
    host,
    Promise.resolve().then(() => {
      void trackTask(host, Promise.resolve().then(completed));
    }),
  );
  await settleTasks(registry);
  expect(completed).toHaveBeenCalledOnce();
  await outer;
  await expect(
    trackTask(host, Promise.reject(new Error('failed'))),
  ).rejects.toThrow('failed');
  registry.destroy();
});
