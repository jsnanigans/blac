import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { drainMicrotasks } from '../harness/measure';
import { createAdapter, type Adapter } from './adapters';

const host = document.getElementsByTagName('main')[0];
const frame = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const settle = async () => {
  await frame();
  await frame();
};
const now = () => performance.now();
let adapter: Adapter | undefined;
function current() {
  if (!adapter) throw Error('Missing adapter');
  return adapter;
}
let root: Root | undefined;
let counts: number[] | undefined;
let n = 0;

function setup(lib: string, rows: number, size: number, validate = false) {
  n = rows;
  const counters: number[] | undefined = validate
    ? Array(n).fill(0)
    : undefined;
  counts = counters;
  adapter = createAdapter(
    lib,
    size,
    counters ? (i) => counters[i]++ : undefined,
  );
}
function mount() {
  const { Row, wrap } = current();
  const mounted = createRoot(host);
  root = mounted;
  const children = Array.from({ length: n }, (_, i) => <Row key={i} i={i} />);
  flushSync(() => mounted.render(wrap ? wrap(children) : children));
}
async function teardown() {
  if (!root) throw Error('Missing root');
  root.unmount();
  root = undefined;
  // Give React consumers their normal deferred ref release before the store owner exits.
  await drainMicrotasks();
  current().dispose?.();
  adapter = undefined;
  counts = undefined;
}
function verify(expected: number[], ids: number[]) {
  const changed = new Set(ids);
  if (host.childElementCount !== n) throw Error('Row count mismatch');
  expected.forEach((v, i) => {
    if (
      host.children[i].textContent !== String(v) ||
      (counts && counts[i] !== Number(changed.has(i)))
    )
      throw Error(
        `Row ${i} expected ${v}, saw ${host.children[i].textContent}, renders ${counts?.[i]}`,
      );
  });
}
const task = () =>
  new Promise<void>((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      channel.port2.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });
async function run(
  lib: string,
  rows: number,
  size: number,
  samples: number,
  validate: boolean,
  rotation: number,
) {
  const start = now();
  setup(lib, rows, size, validate);
  const ready = now();
  mount();
  const mounted = now();
  await settle();
  const expected = Array(n).fill(0);
  verify(expected, Array.from(expected.keys()));
  const timings: Record<string, number[]> = {};
  let value = 0;
  const operations = Object.entries({
    empty: 0,
    unrelated: 0,
    one: 1,
    onePercent: Math.ceil(n / 100),
    tenPercent: Math.ceil(n / 10),
    half: Math.ceil(n / 2),
    all: n,
  });
  const offset = rotation % operations.length;
  for (let op = 0; samples && op < operations.length; op++) {
    const [name, total] = operations[(op + offset) % operations.length];
    const times: number[] = [];
    timings[name] = times;
    for (let j = 0; j < samples; j++) {
      const ids = Array.from(
        { length: total },
        (_, i) => (j + Math.floor((i * n) / total)) % n,
      );
      const change = { ids, value: ++value };
      for (const i of ids) expected[i] = value;
      counts?.fill(0);
      const last = total ? host.children[ids[total - 1]] : null;
      const target = String(value);
      const repeats = total ? 1 : 32;
      const t = now();
      for (let repeat = 0; repeat < repeats; repeat++) {
        if (!total) change.value = ++value;
        if (name !== 'empty') current().write(change);
        await drainMicrotasks();
      }
      while (last && last.textContent !== target) {
        if (now() - t > 5000) throw Error(`${lib} ${name} commit timed out`);
        await task();
      }
      times.push((now() - t) / repeats);
      if (validate) {
        await settle();
        verify(expected, ids);
      }
    }
    await settle();
    verify(
      expected,
      Array.from(expected.keys()).filter((i) => expected[i] === value),
    );
  }
  const before = now();
  await teardown();
  return {
    setup: ready - start,
    mount: mounted - ready,
    unmount: now() - before,
    timings,
  };
}
async function churn(lib: string) {
  if (lib !== 'none') current().write({ ids: [0], value: 1 });
  await settle();
  if (host.firstElementChild?.textContent !== (lib === 'none' ? '0' : '1'))
    throw Error('Stale store');
}
Object.assign(window, {
  bench: { run, setup, mount, teardown, settle, churn },
});
