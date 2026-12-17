import { afterEach, expect, it, vi } from 'vite-plus/test';

function event<T extends unknown[]>() {
  const handlers = new Set<(...args: T) => void>();
  return {
    addListener: (fn: (...args: T) => void) => handlers.add(fn),
    removeListener: (fn: (...args: T) => void) => handlers.delete(fn),
    fire: (...args: T) => handlers.forEach((fn) => fn(...args)),
  };
}

function port(name: string) {
  return {
    name,
    postMessage: vi.fn(),
    disconnect: vi.fn(),
    onMessage: event<[unknown]>(),
    onDisconnect: event<[]>(),
  };
}

afterEach(() => vi.unstubAllGlobals());

it('routes by top-level tab, ignores old ports and reattaches after document navigation', async () => {
  const onConnect = event<[ReturnType<typeof port>]>();
  const onUpdated = event<[number, { status: string }]>();
  const connect = vi.fn(() => port('blac-page'));
  vi.stubGlobal('chrome', {
    runtime: { onConnect },
    tabs: { onUpdated, connect },
  });
  await import('./service-worker');
  const first = port('blac-panel:1');
  const other = port('blac-panel:2');
  onConnect.fire(first);
  onConnect.fire(other);
  expect(connect).toHaveBeenCalledWith(1, { name: 'blac-page', frameId: 0 });
  const old = connect.mock.results[0].value;
  old.onMessage.fire({ t: 'ready', protocol: 1 });
  expect(first.postMessage).toHaveBeenCalledTimes(1);
  expect(other.postMessage).not.toHaveBeenCalled();

  const active = port('blac-panel:1');
  onConnect.fire(active);
  const current = connect.mock.results[2].value;
  first.onMessage.fire({ t: 'bye' });
  first.onDisconnect.fire();
  old.onMessage.fire({ t: 'bye' });
  expect(current.postMessage).not.toHaveBeenCalled();
  expect(first.postMessage).toHaveBeenCalledTimes(1);
  active.onMessage.fire({ t: 'snapshot' });
  expect(current.postMessage).toHaveBeenCalledWith({ t: 'snapshot' });

  onUpdated.fire(1, { status: 'complete' });
  expect(connect).toHaveBeenCalledTimes(3);
  current.onDisconnect.fire();
  expect(active.postMessage).toHaveBeenLastCalledWith({ t: 'bye' });
  onUpdated.fire(1, { status: 'complete' });
  expect(active.postMessage).toHaveBeenLastCalledWith({
    t: 'ready',
    protocol: 1,
  });
  active.onDisconnect.fire();
  expect(connect.mock.results[3].value.disconnect).toHaveBeenCalled();
});
