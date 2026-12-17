import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
} from 'vite-plus/test';
import { Cubit, blac, acquire, release, clearAll } from '@blac/core';
import { getPluginManager } from '@blac/core/plugins';
import { DevToolsAgent } from './agent';
import { serialize } from './serialize';
import { DevToolsClient } from './client';
import {
  createMemoryTransportPair,
  createWindowAgentTransport,
} from './transport';
import { CONNECT_VERSION, PROTOCOL_VERSION, type AgentMsg } from './protocol';

class CounterCubit extends Cubit<{ count: number }> {
  constructor() {
    super({ count: 0 });
  }
  inc = () => this.patch({ count: this.state.count + 1 });
}

@blac({ excludeFromDevTools: true })
class HiddenCubit extends Cubit<{ count: number }> {
  constructor() {
    super({ count: 0 });
  }
}

@blac({ keepAlive: true })
class SessionCubit extends Cubit<{ user: string }> {
  constructor() {
    super({ user: '' });
  }
}

vi.mock('./serialize', async (importOriginal) => ({
  serialize: vi.fn(
    (await importOriginal<typeof import('./serialize')>()).serialize,
  ),
}));

let agent: DevToolsAgent;

const frame = async () => {
  await vi.advanceTimersByTimeAsync(20);
};

const connect = (transform?: (msg: AgentMsg) => AgentMsg | null) => {
  const pair = createMemoryTransportPair();
  if (transform) {
    const send = pair.agent.send.bind(pair.agent);
    pair.agent.send = (msg) => {
      const out = transform(msg);
      if (out) send(out);
    };
  }
  agent.connect(pair.agent);
  const client = new DevToolsClient(pair.client);
  return { client, pair };
};

const snapshot = async (client: DevToolsClient) => {
  await Promise.resolve();
  return client.getSnapshot();
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(serialize).mockClear();
  clearAll();
  getPluginManager().clear();
  agent = new DevToolsAgent();
  getPluginManager().install(agent);
});

afterEach(() => {
  getPluginManager().clear();
  clearAll();
  vi.useRealTimers();
});

describe('agent + client', () => {
  it('distinguishes owners of same-named classes that share the same registry id', async () => {
    const Left = class Shared extends CounterCubit {};
    const Right = class Shared extends CounterCubit {};
    const left = acquire(Left, { refId: 'left' } as never);
    const right = acquire(Right, { refId: 'right' } as never);
    expect(left.$blac.id).toBe(right.$blac.id);
    const { client } = connect();
    const { instances } = await snapshot(client);
    expect(instances.map((i) => i.status?.refs)).toEqual([['left'], ['right']]);
    expect(instances[0].id).not.toBe(instances[1].id);
  });

  it('rejects malformed or cross-frame window requests', () => {
    const receive = vi.fn();
    const off = createWindowAgentTransport().onMessage(receive);
    const post = (msg: unknown, source: Window | null = window) =>
      window.dispatchEvent(
        new MessageEvent('message', {
          source,
          data: { source: 'blac-devtools-client', msg },
        }),
      );
    post({ t: 'history', id: {}, before: -1 });
    post({ t: 'hello', protocol: 1 }, null);
    post({ t: 'history', id: 'a', generation: 1, before: 4 });
    off();
    expect(receive.mock.calls).toEqual([
      [{ t: 'history', id: 'a', generation: 1, before: 4 }],
    ]);
  });

  it('pages history newest first within a byte budget, including streamed updates', async () => {
    getPluginManager().clear();
    agent = new DevToolsAgent({ historySize: 5, maxHistoryBytes: 1024 });
    getPluginManager().install(agent);
    class Large extends Cubit<{ text: string }> {
      constructor() {
        super({ text: '' });
      }
    }
    const cubit = acquire(Large);
    const sizes: number[] = [];
    const { client } = connect((msg) => {
      if (msg.t === 'history')
        sizes.push(new TextEncoder().encode(JSON.stringify(msg)).length);
      return msg;
    });
    for (let i = 1; i <= 5; i++) {
      cubit.patch({ text: 'é'.repeat(250) + i });
      await Promise.resolve();
    }
    await frame();
    client.select(cubit.$blac.id);
    expect((await snapshot(client)).history.map((e) => e.version)).toEqual([5]);
    client.loadEarlier();
    expect((await snapshot(client)).history.map((e) => e.version)).toEqual([
      4, 5,
    ]);
    cubit.patch({ text: 'x'.repeat(3000) });
    await frame();
    expect((await snapshot(client)).history[2].state).toMatchObject({
      __type: 'Truncated',
    });
    client.loadEarlier();
    client.loadEarlier();
    expect((await snapshot(client)).history.map((e) => e.version)).toEqual([
      2, 3, 4, 5, 6,
    ]);
    expect(client.getSnapshot().canLoadEarlier).toBe(false);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1024);
  });

  it('keeps a historical selection detached after a missed disposal and resync', async () => {
    const cubit = acquire(CounterCubit);
    const { client } = connect((msg) => (msg.t === 'disposed' ? null : msg));
    const first = (await snapshot(client)).instances[0];
    client.select(cubit.$blac.id, first);
    release(CounterCubit);
    acquire(CounterCubit);
    await frame();
    const state = await snapshot(client);
    expect(state.gapAfter).toBeDefined();
    expect(state.unavailable?.generation).toBe(first.generation);
    expect(state.history).toEqual([]);
    expect(state.instances[0].generation).not.toBe(first.generation);
  });

  it('does no serialization or sending before a client says hello', async () => {
    const send = vi.fn();
    const { agent: transport } = createMemoryTransportPair();
    transport.send = send;
    agent.connect(transport);

    const cubit = acquire(CounterCubit);
    cubit.inc();
    await frame();

    expect(serialize).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it('welcomes with existing instances and streams create / change / dispose', async () => {
    const cubit = acquire(CounterCubit);
    const { client } = connect();

    let state = await snapshot(client);
    expect(state.status).toBe('connected');
    expect(state.agentVersion).toBe(CONNECT_VERSION);
    expect(state.instances.map((i) => i.className)).toEqual(['CounterCubit']);

    cubit.inc();
    acquire(CounterCubit, { args: { id: 'b' } } as never);
    await frame();
    state = await snapshot(client);
    expect(state.instances[0].version).toBe(1);
    expect(state.log.map((l) => l.kind)).toEqual([
      'created',
      'created',
      'changed',
    ]);
    expect(state.log[2].paths).toEqual(['count']);

    release(CounterCubit);
    await frame();
    state = await snapshot(client);
    expect(state.instances).toHaveLength(1);
    expect(state.log[state.log.length - 1].kind).toBe('disposed');
  });

  it('streams every recorded change of the selected instance', async () => {
    const cubit = acquire(CounterCubit);
    cubit.inc();
    const { client } = connect();
    await snapshot(client);

    client.select(client.getSnapshot().instances[0].id);
    cubit.inc();
    await vi.advanceTimersByTimeAsync(1);
    cubit.inc();
    await frame();
    const state = await snapshot(client);

    expect(state.history.map((h) => h.version)).toEqual([0, 1, 2, 3]);
    expect(state.history[3].state).toEqual({ count: 3 });
    expect(state.log.filter((l) => l.kind === 'changed')).toHaveLength(1);
  });

  it('lists only live, non-excluded instances', async () => {
    acquire(HiddenCubit);
    acquire(CounterCubit);
    release(CounterCubit);
    acquire(CounterCubit);
    const { client } = connect();

    expect((await snapshot(client)).instances).toHaveLength(1);
  });

  it('keeps the selection on a re-created instance', async () => {
    const cubit = acquire(CounterCubit);
    cubit.inc();
    const { client } = connect();
    await snapshot(client);
    const firstId = client.getSnapshot().instances[0].id;
    client.select(firstId);

    release(CounterCubit);
    acquire(CounterCubit);
    await frame();
    const state = await snapshot(client);

    expect(state.instances).toHaveLength(1);
    expect(state.selectedId).toBe(firstId);
    expect(state.history.map((h) => h.version)).toEqual([0]);
  });

  it('counts recorded versions through batching, creation and log clearing', async () => {
    const { client } = connect();
    const cubit = acquire(CounterCubit);
    cubit.inc();
    await vi.advanceTimersByTimeAsync(1);
    cubit.inc();
    await frame();
    expect(client.getSnapshot().log[1]).toMatchObject({
      kind: 'changed',
      firstVersion: 1,
      version: 2,
    });
    client.clearLog();
    const state = await snapshot(client);
    expect(state.log).toEqual([]);
    expect(state.instances[0].activity?.reduce((n, b) => n + b.count, 0)).toBe(
      2,
    );
  });

  it('never inspects a replacement when opening a past lifetime', async () => {
    acquire(CounterCubit);
    const { client } = connect();
    const old = (await snapshot(client)).instances[0];
    client.select(old.id, old);
    release(CounterCubit);
    acquire(CounterCubit);
    await frame();
    const state = await snapshot(client);
    expect(state.instances[0].generation).not.toBe(old.generation);
    expect(state.unavailable?.generation).toBe(old.generation);
    expect(state.history).toEqual([]);
    client.select(old.id);
    expect((await snapshot(client)).history).toHaveLength(1);
    client.select(old.id, state.log[0]);
    expect((await snapshot(client)).history).toEqual([]);
  });

  it('recovers from a sequence gap with a snapshot', async () => {
    let dropNext = false;
    const cubit = acquire(CounterCubit);
    const { client } = connect((msg) => {
      if (dropNext && msg.t === 'changed') {
        dropNext = false;
        return null;
      }
      return msg;
    });
    await snapshot(client);

    dropNext = true;
    cubit.inc();
    await frame();
    cubit.inc();
    await frame();
    const state = await snapshot(client);

    expect(state.status).toBe('connected');
    expect(state.instances[0].version).toBe(2);
  });

  it('drops instances on bye and the log on a new session', async () => {
    const cubit = acquire(CounterCubit);
    const { client, pair } = connect();
    cubit.inc();
    await frame();

    pair.agent.send({ t: 'bye' });
    const gone = await snapshot(client);
    expect(gone.status).toBe('connecting');
    expect(gone.instances).toEqual([]);
    pair.agent.send({ t: 'ready', protocol: PROTOCOL_VERSION });
    const resumed = await snapshot(client);
    expect(resumed.status).toBe('connected');
    expect(resumed.log.map((l) => l.kind)).toEqual(['created', 'changed']);

    pair.agent.send({
      t: 'welcome',
      protocol: PROTOCOL_VERSION,
      session: 'other',
      seq: 1,
      instances: [],
    });
    const state = await snapshot(client);

    expect(state.instances).toEqual([]);
    expect(state.log).toEqual([]);
  });

  it('reports an incompatible agent', async () => {
    const { client } = connect((msg) =>
      msg.t === 'welcome' ? { ...msg, protocol: 99 } : msg,
    );
    const state = await snapshot(client);

    expect(state.status).toBe('incompatible');
    expect(state.agentProtocol).toBe(99);
  });

  it('stops sending after the client says bye', async () => {
    const cubit = acquire(CounterCubit);
    const sent = vi.fn();
    const { client } = connect((msg) => {
      sent(msg.t);
      return msg;
    });
    await snapshot(client);
    sent.mockClear();

    client.close();
    cubit.inc();
    await frame();

    expect(sent).not.toHaveBeenCalled();
  });

  it('releases the live inventory and loaded snapshots when a transport closes', async () => {
    const cubit = acquire(CounterCubit);
    const { client, pair } = connect();
    client.select(cubit.$blac.id);
    expect((await snapshot(client)).history).toHaveLength(1);
    pair.agent.close();
    expect(await snapshot(client)).toMatchObject({
      status: 'closed',
      instances: [],
      history: [],
    });
  });

  it('reports lifetime, refs and an idle keepAlive instance', async () => {
    acquire(SessionCubit, { refId: 'shell' } as never);
    const { client } = connect();
    let [meta] = (await snapshot(client)).instances;
    expect(meta.keepAlive).toBe(true);
    expect(meta.isolated).toBe(false);
    expect(meta.status).toEqual({
      active: true,
      refs: ['shell'],
      heldSince: { shell: expect.any(Number) },
      hydration: 'idle',
    });

    release(SessionCubit, { refId: 'shell' } as never);
    await frame();
    [meta] = (await snapshot(client)).instances;
    expect(meta.status).toMatchObject({ active: false, refs: [] });
  });

  it('redacts args, keyed identifiers and state before transmission', async () => {
    getPluginManager().clear();
    agent = new DevToolsAgent({ redact: ['token'] });
    getPluginManager().install(agent);
    class PrivateCubit extends Cubit<{ nested: { token: string } }> {
      constructor() {
        super({ nested: { token: 'hidden-state' } });
      }
    }
    acquire(PrivateCubit, { args: { token: 'hidden-args' } } as never);
    const { client } = connect();
    client.select((await snapshot(client)).instances[0].id);
    const wire = JSON.stringify(await snapshot(client));
    expect(wire).not.toContain('hidden-');
    expect(wire).toContain('Redacted');
    expect((globalThis as { $bloc?: unknown }).$bloc).toBeUndefined();
  });

  it('exposes $bloc only when opted in and restores the other client on disconnect', async () => {
    getPluginManager().clear();
    agent = new DevToolsAgent({ exposeToConsole: true });
    getPluginManager().install(agent);
    const cubit = acquire(CounterCubit);
    const other = acquire(SessionCubit);
    const { client } = connect();
    const second = connect().client;
    await snapshot(client);
    const g = globalThis as { $bloc?: unknown };

    client.select(client.getSnapshot().instances[0].id);
    expect(g.$bloc).toBe(cubit);
    second.select(second.getSnapshot().instances[1].id);
    expect(g.$bloc).toBe(other);
    second.close();
    expect(g.$bloc).toBe(cubit);
    client.select(null);
    expect(g.$bloc).toBeUndefined();
  });

  it('restores a preexisting console binding after the last selection closes', async () => {
    getPluginManager().clear();
    agent = new DevToolsAgent({ exposeToConsole: true });
    getPluginManager().install(agent);
    const previous = {};
    vi.stubGlobal('$bloc', previous);
    try {
      const counter = acquire(CounterCubit);
      const { client } = connect();
      await snapshot(client);
      client.select(counter.$blac.id);
      expect(Reflect.get(globalThis, '$bloc')).toBe(counter);
      client.close();
      expect(Reflect.get(globalThis, '$bloc')).toBe(previous);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('starts a new session when the same agent is reinstalled', async () => {
    const first = await snapshot(connect().client);
    getPluginManager().clear();
    getPluginManager().install(agent);
    expect((await snapshot(connect().client)).session).not.toBe(first.session);
  });

  it('counts instances created and disposed within one flush as churn', async () => {
    const { client } = connect();
    await snapshot(client);

    for (let i = 0; i < 3; i++) {
      acquire(CounterCubit);
      release(CounterCubit);
    }
    await frame();
    const state = await snapshot(client);

    expect(state.instances).toEqual([]);
    expect(state.churn).toEqual([
      { className: 'CounterCubit', at: expect.any(Number), count: 3 },
    ]);
  });
});
