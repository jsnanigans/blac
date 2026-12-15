import { describe, it, expect } from 'vite-plus/test';
import { memo, useLayoutEffect, useState } from 'react';
import { render, act, screen, fireEvent } from '@testing-library/react';
import { Cubit, borrow, getRefCount } from '@blac/core';
import { blacTestSetup, flush } from '@blac/core/testing';
import {
  ALL_PATHS,
  PathInterner,
  ProxyCache,
  trackRender,
  type PathSet,
} from '@dirtytalk/structural';
import { useBloc } from '../useBloc';

blacTestSetup();

const pathCount = (paths: PathSet): number =>
  paths === ALL_PATHS ? Infinity : paths.size;

describe('R4 — Isolate keyed tracking sessions', () => {
  it('V1/R4 probe: independent ProxyCaches preserve both path sets while a single shared ProxyCache disarms the prior session in local Dirtytalk', () => {
    const interner = new PathInterner();
    const stateA = { n: 0 };
    const stateB = { n: 0 };

    const sharedCache = new ProxyCache();
    const s1 = trackRender(stateA, interner, sharedCache);
    const s2 = trackRender(stateB, interner, sharedCache);
    void (s1.value as typeof stateA).n;
    void (s2.value as typeof stateB).n;
    s1.disarm();
    s2.disarm();

    // Installed 0.2.0 keeps both sessions armed (1/1); local bdd0faf disarms s1 (0/1).
    expect(pathCount(s2.paths)).toBe(1);
    expect([0, 1]).toContain(pathCount(s1.paths));

    // Independent ProxyCaches must ALWAYS retain both path sets in both configurations.
    const cacheA = new ProxyCache();
    const cacheB = new ProxyCache();
    const i1 = trackRender(stateA, interner, cacheA);
    const i2 = trackRender(stateB, interner, cacheB);
    void (i1.value as typeof stateA).n;
    void (i2.value as typeof stateB).n;
    i1.disarm();
    i2.disarm();
    expect(pathCount(i1.paths)).toBe(1);
    expect(pathCount(i2.paths)).toBe(1);
  });

  it('tracks keys a and b resolved before either state is read (with activation patch)', async () => {
    class Item extends Cubit<{ n: number }, { id: string }> {
      constructor() {
        super({ n: 0 });
      }
      override onActivate() {
        this.patch({ n: 1 });
      }
      setN = (n: number) => this.patch({ n });
    }

    class Pair extends Cubit<{ dummy: number }> {
      items = this.depend(Item);
      constructor() {
        super({ dummy: 0 });
      }
      get pair(): [number, number] {
        const [sa] = this.items.track({ args: { id: 'a' } });
        const [sb] = this.items.track({ args: { id: 'b' } });
        return [sa.n, sb.n];
      }
    }

    function Comp() {
      const [, pair] = useBloc(Pair);
      const [a, b] = pair.pair;
      return <span data-testid="out">{`${a},${b}`}</span>;
    }

    render(<Comp />);
    expect(screen.getByTestId('out').textContent).toBe('1,1');

    await act(async () => {
      borrow(Item, { args: { id: 'a' } }).setN(4);
    });
    expect(screen.getByTestId('out').textContent).toBe('4,1');

    await act(async () => {
      borrow(Item, { args: { id: 'b' } }).setN(7);
    });
    expect(screen.getByTestId('out').textContent).toBe('4,7');
  });

  it('tracks reversed read order ([sb.n, sa.n]) independently', async () => {
    class Item extends Cubit<{ n: number }, { id: string }> {
      constructor() {
        super({ n: 0 });
      }
      setN = (n: number) => this.patch({ n });
    }

    class Pair extends Cubit<{ dummy: number }> {
      items = this.depend(Item);
      constructor() {
        super({ dummy: 0 });
      }
      get reversed(): [number, number] {
        const [sa] = this.items.track({ args: { id: 'a' } });
        const [sb] = this.items.track({ args: { id: 'b' } });
        return [sb.n, sa.n];
      }
    }

    function Comp() {
      const [, pair] = useBloc(Pair);
      const [b, a] = pair.reversed;
      return <span data-testid="out">{`${b},${a}`}</span>;
    }

    render(<Comp />);
    expect(screen.getByTestId('out').textContent).toBe('0,0');

    await act(async () => {
      borrow(Item, { args: { id: 'a' } }).setN(4);
    });
    expect(screen.getByTestId('out').textContent).toBe('0,4');

    await act(async () => {
      borrow(Item, { args: { id: 'b' } }).setN(9);
    });
    expect(screen.getByTestId('out').textContent).toBe('9,4');
  });

  it('tracks repeated track() calls for the same key within one render', async () => {
    class Item extends Cubit<{ x: number; y: number }, { id: string }> {
      constructor() {
        super({ x: 1, y: 2 });
      }
      setX = (x: number) => this.patch({ x });
      setY = (y: number) => this.patch({ y });
    }

    class Reader extends Cubit<{ dummy: number }> {
      items = this.depend(Item);
      constructor() {
        super({ dummy: 0 });
      }
      get combined(): string {
        const [s1] = this.items.track({ args: { id: 'a' } });
        const [s2] = this.items.track({ args: { id: 'a' } });
        return `${s1.x}:${s2.y}`;
      }
    }

    function Comp() {
      const [, reader] = useBloc(Reader);
      return <span data-testid="out">{reader.combined}</span>;
    }

    render(<Comp />);
    expect(screen.getByTestId('out').textContent).toBe('1:2');

    await act(async () => {
      borrow(Item, { args: { id: 'a' } }).setX(10);
    });
    expect(screen.getByTestId('out').textContent).toBe('10:2');

    await act(async () => {
      borrow(Item, { args: { id: 'a' } }).setY(20);
    });
    expect(screen.getByTestId('out').textContent).toBe('10:20');
  });

  it('keeps shared state objects and separate PathInterners isolated across instances', async () => {
    const sharedInitialState = { n: 10 };

    class Item extends Cubit<{ n: number }, { id: string }> {
      constructor() {
        super(sharedInitialState);
      }
      setN = (n: number) => this.patch({ n });
    }

    class Other extends Cubit<{ n: number; extra: number }> {
      constructor() {
        super(sharedInitialState as { n: number; extra: number });
      }
      setN = (n: number) => this.patch({ n });
    }

    class Combined extends Cubit<{ dummy: number }> {
      items = this.depend(Item);
      other = this.depend(Other);
      constructor() {
        super({ dummy: 0 });
      }
      get values(): string {
        const [sa] = this.items.track({ args: { id: 'a' } });
        const [sb] = this.items.track({ args: { id: 'b' } });
        const [so] = this.other.track();
        return `${sa.n}:${sb.n}:${so.n}`;
      }
    }

    function Comp() {
      const [, bloc] = useBloc(Combined);
      return <span data-testid="out">{bloc.values}</span>;
    }

    render(<Comp />);
    expect(screen.getByTestId('out').textContent).toBe('10:10:10');

    await act(async () => {
      borrow(Item, { args: { id: 'a' } }).setN(1);
    });
    expect(screen.getByTestId('out').textContent).toBe('1:10:10');

    await act(async () => {
      borrow(Item, { args: { id: 'b' } }).setN(2);
    });
    expect(screen.getByTestId('out').textContent).toBe('1:2:10');

    await act(async () => {
      borrow(Other).setN(3);
    });
    expect(screen.getByTestId('out').textContent).toBe('1:2:3');
  });

  it('tracks two distinct handles resolving to the same dep instance', async () => {
    class Shared extends Cubit<{ a: number; b: number }> {
      constructor() {
        super({ a: 1, b: 2 });
      }
      setA = (a: number) => this.patch({ a });
      setB = (b: number) => this.patch({ b });
    }

    class Consumer extends Cubit<{ dummy: number }> {
      first = this.depend(Shared);
      second = this.depend(Shared);
      constructor() {
        super({ dummy: 0 });
      }
      get out(): string {
        const [s1] = this.first.track();
        const [s2] = this.second.track();
        return `${s1.a},${s2.b}`;
      }
    }

    function Comp() {
      const [, bloc] = useBloc(Consumer);
      return <span data-testid="out">{bloc.out}</span>;
    }

    render(<Comp />);
    expect(screen.getByTestId('out').textContent).toBe('1,2');

    await act(async () => {
      borrow(Shared).setA(5);
    });
    expect(screen.getByTestId('out').textContent).toBe('5,2');

    await act(async () => {
      borrow(Shared).setB(6);
    });
    expect(screen.getByTestId('out').textContent).toBe('5,6');
  });

  it('re-tracks cleanly after disposal and re-acquisition and works with memoized children', async () => {
    class Dep extends Cubit<
      { profile: { name: string }; count: number },
      { id: string }
    > {
      constructor() {
        super({ profile: { name: 'init' }, count: 0 });
      }
      setName = (name: string) => this.patch({ profile: { name } });
      inc = () => this.patch({ count: this.state.count + 1 });
    }

    class Host extends Cubit<{ label: string }> {
      depHandle = this.depend(Dep);
      constructor() {
        super({ label: 'v1' });
      }
      setLabel = (label: string) => this.patch({ label });
      get depState() {
        return this.depHandle.track({ args: { id: 'one' } })[0];
      }
    }

    let childRenders = 0;
    const Child = memo(function Child({
      profile,
    }: {
      profile: { name: string };
    }) {
      childRenders++;
      return <span data-testid="child">{profile.name}</span>;
    });

    function Parent() {
      const [hostState, host] = useBloc(Host);
      return (
        <div>
          <span data-testid="host">{hostState.label}</span>
          <Child profile={host.depState.profile} />
        </div>
      );
    }

    render(<Parent />);
    expect(screen.getByTestId('child').textContent).toBe('init');
    const rendersAfterMount = childRenders;

    // Parent re-renders alone: child memo should bail out because profile object
    // (or sub-proxy identity) stays stable when profile is unchanged.
    await act(async () => {
      borrow(Host).setLabel('v2');
    });
    expect(screen.getByTestId('host').textContent).toBe('v2');
    expect(childRenders).toBe(rendersAfterMount);

    // Updating the watched profile field must still propagate to the child.
    await act(async () => {
      borrow(Dep, { args: { id: 'one' } }).setName('updated');
    });
    expect(screen.getByTestId('child').textContent).toBe('updated');

    // Disposing the dep externally should re-acquire and resume tracking on new instance.
    await act(async () => {
      borrow(Dep, { args: { id: 'one' } }).dispose();
    });
    expect(screen.getByTestId('child').textContent).toBe('init');

    await act(async () => {
      borrow(Dep, { args: { id: 'one' } }).setName('reborn');
    });
    expect(screen.getByTestId('child').textContent).toBe('reborn');
  });
});

describe('R2 — Catch dependency writes before subscription', () => {
  it('displays value patched during dep onActivate without a second emit, loop, or extra ref', async () => {
    class ActivatingDep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      override onActivate() {
        this.patch({ n: 1 });
      }
    }

    class Parent extends Cubit<{ x: number }> {
      dep = this.depend(ActivatingDep);
      constructor() {
        super({ x: 0 });
      }
      get value() {
        return this.dep.track()[0].n;
      }
    }

    let renders = 0;
    function Comp() {
      renders++;
      const [, bloc] = useBloc(Parent);
      return <span data-testid="out">{bloc.value}</span>;
    }

    render(<Comp />);
    await flush();

    expect(screen.getByTestId('out').textContent).toBe('1');
    expect(renders).toBeLessThanOrEqual(3);
    expect(getRefCount(ActivatingDep)).toBe(1);
  });

  it('coalesces retries when multiple deps activate and patch in one commit', async () => {
    class DepA extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      override onActivate() {
        this.patch({ n: 10 });
      }
    }
    class DepB extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      override onActivate() {
        this.patch({ n: 20 });
      }
    }
    class Parent extends Cubit<{ x: number }> {
      a = this.depend(DepA);
      b = this.depend(DepB);
      constructor() {
        super({ x: 0 });
      }
      get sum() {
        return this.a.track()[0].n + this.b.track()[0].n;
      }
    }

    let renders = 0;
    function Comp() {
      renders++;
      const [, bloc] = useBloc(Parent);
      return <span data-testid="out">{bloc.sum}</span>;
    }

    render(<Comp />);
    await flush();

    expect(screen.getByTestId('out').textContent).toBe('30');
    expect(renders).toBeLessThanOrEqual(3);
    expect(getRefCount(DepA)).toBe(1);
    expect(getRefCount(DepB)).toBe(1);
  });

  it.each(['sibling-first', 'consumer-first'] as const)(
    'catches sibling useLayoutEffect dep writes even when path sets are unchanged (%s)',
    async (order) => {
      class SiblingDep extends Cubit<{ n: number }> {
        constructor() {
          super({ n: 0 });
        }
        setN = (n: number) => this.patch({ n });
      }

      class Host extends Cubit<{ x: number }> {
        dep = this.depend(SiblingDep);
        constructor() {
          super({ x: 0 });
        }
        get val() {
          return this.dep.track()[0].n;
        }
      }

      function Writer({ target }: { target: number }) {
        const [, dep] = useBloc(SiblingDep);
        useLayoutEffect(() => {
          dep.setN(target);
        }, [dep, target]);
        return null;
      }

      function Reader({ tick }: { tick: number }) {
        const [, host] = useBloc(Host);
        return <span data-testid="out">{`${tick}:${host.val}`}</span>;
      }

      function App({ tick, target }: { tick: number; target: number }) {
        return order === 'sibling-first' ? (
          <>
            <Writer target={target} />
            <Reader tick={tick} />
          </>
        ) : (
          <>
            <Reader tick={tick} />
            <Writer target={target} />
          </>
        );
      }

      let utils!: ReturnType<typeof render>;
      await act(async () => {
        utils = render(<App tick={1} target={1} />);
      });
      expect(screen.getByTestId('out').textContent).toBe('1:1');

      // Re-render where Reader reads the exact same path set on SiblingDep while
      // Writer mutates SiblingDep in its layout effect.
      await act(async () => {
        utils.rerender(<App tick={2} target={2} />);
      });
      expect(screen.getByTestId('out').textContent).toBe('2:2');
    },
  );
});

describe('R3 — Restore live dependency getters after commit', () => {
  it('reads live dep state and getters in event handlers even when only the dep instance was retained during render', async () => {
    class CounterDep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      override onActivate() {
        this.patch({ n: 1 });
      }
      setN = (n: number) => this.patch({ n });
      get doubled() {
        return this.state.n * 2;
      }
    }

    class Host extends Cubit<{ dummy: number }> {
      dep = this.depend(CounterDep);
      constructor() {
        super({ dummy: 0 });
      }
      get depProxy() {
        // Retain ONLY the dep instance from track(), without reading state paths.
        const [, instance] = this.dep.track();
        return instance;
      }
    }

    let handlerReading: { n: number; doubled: number } | undefined;

    function Comp() {
      const [, host] = useBloc(Host);
      const retained = host.depProxy;
      return (
        <button
          onClick={() => {
            handlerReading = {
              n: retained.state.n,
              doubled: retained.doubled,
            };
          }}
        >
          read
        </button>
      );
    }

    render(<Comp />);
    await flush();

    // After onActivate patched 0 -> 1, retained proxy must read 1 without rerendering Host.
    fireEvent.click(screen.getByRole('button'));
    expect(handlerReading).toEqual({ n: 1, doubled: 2 });

    // External write 1 -> 5 without rerendering Host.
    await act(async () => {
      borrow(CounterDep).setN(5);
    });

    fireEvent.click(screen.getByRole('button'));
    expect(handlerReading).toEqual({ n: 5, doubled: 10 });
  });

  it('collects render paths for repeated reads while reading live state in event handlers after commit', async () => {
    class Dep extends Cubit<{ a: number; b: number }> {
      constructor() {
        super({ a: 1, b: 2 });
      }
      setA = (a: number) => this.patch({ a });
      setB = (b: number) => this.patch({ b });
      get sum() {
        return this.state.a + this.state.b;
      }
    }

    class Host extends Cubit<{ dummy: number }> {
      dep = this.depend(Dep);
      constructor() {
        super({ dummy: 0 });
      }
      get a() {
        return this.dep.track()[0].a;
      }
      get instance() {
        return this.dep.track()[1];
      }
    }

    let liveSum = 0;
    function Comp() {
      const [, host] = useBloc(Host);
      const inst = host.instance;
      return (
        <div>
          <span data-testid="a">{host.a}</span>
          <button
            onClick={() => {
              liveSum = inst.sum;
            }}
          >
            check
          </button>
        </div>
      );
    }

    render(<Comp />);
    expect(screen.getByTestId('a').textContent).toBe('1');

    // Update b (not rendered) and read live getter from retained proxy.
    await act(async () => {
      borrow(Dep).setB(10);
    });
    fireEvent.click(screen.getByRole('button'));
    expect(liveSum).toBe(11);

    // Update a (rendered) -> render path still collected.
    await act(async () => {
      borrow(Dep).setA(4);
    });
    expect(screen.getByTestId('a').textContent).toBe('4');
  });

  it('does not leave a committed handler reading stale dep state after an abandoned render attempt', async () => {
    class Dep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 1 });
      }
      setN = (n: number) => this.patch({ n });
      get doubled() {
        return this.state.n * 2;
      }
    }

    class Host extends Cubit<{ dummy: number }> {
      dep = this.depend(Dep);
      constructor() {
        super({ dummy: 0 });
      }
      get depProxy() {
        return this.dep.track()[1];
      }
    }

    const { Suspense, startTransition, use } = await import('react');
    let rejectGate!: (err: Error) => void;
    let resolveGate!: () => void;
    let gate: Promise<void> | null = null;
    const resetGate = () => {
      gate = new Promise<void>((res, rej) => {
        resolveGate = res;
        rejectGate = rej;
      });
    };

    let capturedInstance!: Dep;
    let setPending!: (pending: boolean) => void;

    function Probe({ pending }: { pending: boolean }) {
      const [, host] = useBloc(Host);
      capturedInstance = host.depProxy;
      if (pending && gate !== null) {
        use(gate);
      }
      return <span>ok</span>;
    }

    function App() {
      const [pending, _setPending] = useState(false);
      setPending = _setPending;
      return (
        <Suspense fallback={<span>loading</span>}>
          <Probe pending={pending} />
        </Suspense>
      );
    }

    render(<App />);
    const committedInst = capturedInstance;
    expect(committedInst.doubled).toBe(2);

    // Start a suspended transition that touches depProxy during render, then cancel it.
    resetGate();
    await act(async () => {
      startTransition(() => setPending(true));
    });
    await act(async () => {
      startTransition(() => setPending(false));
      resolveGate();
    });
    void rejectGate;

    await act(async () => {
      borrow(Dep).setN(8);
    });
    expect(committedInst.state.n).toBe(8);
    expect(committedInst.doubled).toBe(16);
  });
});

it('does not activate dependencies of a primary replaced before commit', () => {
  let activations = 0;
  let created = 0;
  class Dep extends Cubit<{ n: number }> {
    constructor() {
      super({ n: 1 });
    }
    override onActivate() {
      activations++;
    }
  }
  class Parent extends Cubit<{ id: number }> {
    dep = this.depend(Dep);
    constructor() {
      super({ id: ++created });
    }
  }
  function Replace() {
    useLayoutEffect(() => {
      borrow(Parent).dispose();
    }, []);
    return null;
  }
  function Probe() {
    const [state, parent] = useBloc(Parent);
    return <span>{state.id === 1 ? parent.dep.track()[0].n : state.id}</span>;
  }
  render(
    <>
      <Replace />
      <Probe />
    </>,
  );
  expect(screen.getByText('2')).toBeTruthy();
  expect(activations).toBe(0);
});
