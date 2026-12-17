import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acquire, clearAll, Cubit } from '@blac/core';
import { getPluginManager } from '@blac/core/plugins';
import { useBloc } from '@blac/react';
import { createDevToolsAgent } from '@blac/devtools-connect';
import {
  connectInPage,
  type DevToolsClient,
} from '@blac/devtools-connect/client';

class Pair extends Cubit<{ left: number; right: number }> {
  constructor() {
    super({ left: 0, right: 0 });
  }
  increment() {
    this.patch({ left: this.state.left + 1 });
  }
}

class Parent extends Cubit<{ show: boolean }> {
  constructor() {
    super({ show: true });
  }
  pair = this.depend(Pair);
  hide() {
    this.patch({ show: false });
  }
}

let client: DevToolsClient;
const frame = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });

beforeEach(() => {
  vi.useFakeTimers();
  getPluginManager().install(createDevToolsAgent({ traceConsumers: true }));
  const connected = connectInPage();
  if (!connected) throw Error('Missing agent');
  client = connected;
});

afterEach(() => {
  cleanup();
  client.close();
  getPluginManager().clear();
  clearAll();
  vi.useRealTimers();
});

it('separates path notifications, selector skips and layout commits', async () => {
  function Read({ field }: { field: 'left' | 'right' }) {
    const [state] = useBloc(Pair, { debugName: field });
    return <span>{state[field]}</span>;
  }
  function Select() {
    const [state] = useBloc(Pair, {
      debugName: 'selected',
      select: (s) => [s.right],
    });
    return <span>{state.right}</span>;
  }
  const pair = acquire(Pair);
  render(
    <>
      <Read field="left" />
      <Read field="right" />
      <Select />
    </>,
  );
  await frame();
  client.select(pair.$blac.id);
  await act(async () => pair.increment());
  await frame();
  const state = client.getSnapshot();
  expect(state.history[1].consumers).toMatchObject([
    { name: 'left', matched: ['left'], outcome: 'notified' },
    { name: 'right', matched: [], outcome: 'unaffected' },
    { name: 'selected', outcome: 'skipped' },
  ]);
  expect(state.instances[0].status?.consumers).toMatchObject([
    { commits: 2, notifications: 1 },
    { commits: 1, notifications: 0 },
    { commits: 1, notifications: 0 },
  ]);
});

it('drops conditional .track() interest without losing the depend() owner', async () => {
  function Reader() {
    const [state, parent] = useBloc(Parent);
    return state.show ? <span>{parent.pair.track()[0].left}</span> : null;
  }
  const parent = acquire(Parent);
  render(<Reader />);
  await frame();
  client.select(parent.$blac.id);
  client.refreshRelationships();
  await frame();
  const owner = client
    .getSnapshot()
    .instances.find((i) => i.id === parent.$blac.id);
  expect(owner?.status?.relationships?.dependencies).toEqual([]);
  const pair = parent.pair.untracked();
  client.select(pair.$blac.id);
  client.refreshRelationships();
  await act(async () => pair.increment());
  await frame();
  expect(client.getSnapshot().history[1].consumers).toMatchObject([
    { mode: 'dependency', outcome: 'notified' },
  ]);
  await act(async () => parent.hide());
  await frame();
  client.refreshRelationships();
  await frame();
  const info = client
    .getSnapshot()
    .instances.find((i) => i.id === pair.$blac.id)?.status;
  expect(info?.consumers).toEqual([]);
  expect(info?.relationships?.dependents).toMatchObject([
    { id: parent.$blac.id },
  ]);
});
