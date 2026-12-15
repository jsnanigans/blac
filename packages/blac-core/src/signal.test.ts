import { expect, it, vi } from 'vite-plus/test';
import { Cubit, defineSignal, StateContainerRegistry } from './index';

it('binds constructor subscriptions to the creating registry until disposal', () => {
  const signal = defineSignal();
  const listener = vi.fn();
  class Owner extends Cubit<Record<string, never>> {
    static keepAlive = true;
    constructor() {
      super({});
      signal.on(this, listener);
    }
  }
  const registry = new StateContainerRegistry();
  const owner = registry.ensure(Owner);
  signal.emit();
  expect(listener).not.toHaveBeenCalled();
  signal.emit(undefined, registry);
  owner.dispose();
  signal.emit(undefined, registry);
  expect(listener).toHaveBeenCalledOnce();
});

it('cleans up subscriptions after failed initialization and registry destruction', () => {
  const event = defineSignal();
  const handler = vi.fn();
  const registry = new StateContainerRegistry();
  class Broken extends Cubit<Record<string, never>> {
    constructor() {
      super({});
      event.on(this, handler);
    }
    protected override init() {
      throw new Error('invalid');
    }
  }
  expect(() => registry.ensure(Broken)).toThrow('invalid');
  event.emit(undefined, registry);
  expect(handler).not.toHaveBeenCalled();
  const lifetime = new AbortController();
  const off = vi.spyOn(lifetime.signal, 'removeEventListener');
  event.subscribe(handler, { registry, signal: lifetime.signal });
  registry.destroy();
  expect(off).toHaveBeenCalledOnce();
});

it('delivers in order, ignores aborted handlers and isolates errors', () => {
  const signal = defineSignal<number>('count');
  const controller = new AbortController();
  const registry = new StateContainerRegistry();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const received: number[] = [];
  try {
    signal.subscribe(
      () => {
        throw new Error('failed');
      },
      { registry },
    );
    signal.subscribe((n) => received.push(n), {
      registry,
      signal: controller.signal,
    });
    signal.subscribe((n) => received.push(n + 1), { registry });
    signal.emit(1, registry);
    controller.abort();
    signal.emit(3, registry);
    registry.destroy();
    signal.emit(4, registry);
    expect(received).toEqual([1, 2, 4]);
    expect(log).toHaveBeenCalledTimes(2);
  } finally {
    log.mockRestore();
  }
});
