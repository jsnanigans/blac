import { describe, it, expect, vi } from 'vite-plus/test';
import { StrictMode, Suspense, startTransition, use, useState } from 'react';
import { render, act, screen, fireEvent } from '@testing-library/react';
import {
  Cubit,
  acquire,
  blac,
  borrow,
  getRefCount,
  hasInstance,
  release,
} from '@blac/core';
import { blacTestSetup, createTestRegistry, flush } from '@blac/core/testing';
import { RegistryProvider } from '../RegistryProvider';
import { useBloc } from '../useBloc';

blacTestSetup();

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Suspender({ gate }: { gate: Promise<void> | null }) {
  if (gate !== null) {
    use(gate);
  }
  return null;
}

describe('R1 — Protect the committed subscription during Suspense', () => {
  it('keeps committed select subscription live when a transition switches select to [] and suspends', async () => {
    class Counter extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      setN = (n: number) => this.patch({ n });
    }

    const deferred = createDeferred<void>();
    let setPending!: (pending: boolean) => void;

    function App() {
      const [pending, _setPending] = useState(false);
      setPending = _setPending;

      const [state] = useBloc(Counter, {
        select: pending ? () => [] : (s) => [s.n],
      });

      return (
        <Suspense fallback={<span data-testid="fallback">loading</span>}>
          <Suspender gate={pending ? deferred.promise : null} />
          <span data-testid="val">{state.n}</span>
        </Suspense>
      );
    }

    render(<App />);
    expect(screen.getByTestId('val').textContent).toBe('0');

    // Start transition switching select to () => [] and suspending after useBloc.
    await act(async () => {
      startTransition(() => {
        setPending(true);
      });
    });

    // Visible screen must still update from 0 to 5 before the suspended tree resolves.
    await act(async () => {
      borrow(Counter).setN(5);
    });
    expect(screen.getByTestId('val').textContent).toBe('5');

    // Resolving the transition commits the new select: () => [] view cleanly.
    await act(async () => {
      deferred.resolve();
    });
    expect(screen.getByTestId('val').textContent).toBe('5');
  });

  it('keeps committed auto-track subscription live when a transition to select () => [] suspends', async () => {
    class Counter extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      setN = (n: number) => this.patch({ n });
    }

    const deferred = createDeferred<void>();
    let setPending!: (pending: boolean) => void;

    function App() {
      const [pending, _setPending] = useState(false);
      setPending = _setPending;

      const [state] = useBloc(
        Counter,
        pending ? { select: () => [] } : undefined,
      );

      return (
        <Suspense fallback={<span>loading</span>}>
          <Suspender gate={pending ? deferred.promise : null} />
          <span data-testid="val">{state.n}</span>
        </Suspense>
      );
    }

    render(<App />);
    expect(screen.getByTestId('val').textContent).toBe('0');

    await act(async () => {
      startTransition(() => {
        setPending(true);
      });
    });

    await act(async () => {
      borrow(Counter).setN(8);
    });
    expect(screen.getByTestId('val').textContent).toBe('8');

    await act(async () => {
      deferred.resolve();
    });
  });

  it('keeps committed subscription and sweeps speculative bloc when a suspended key-switch transition is cancelled', async () => {
    class Keyed extends Cubit<{ n: number }, { id: string }> {
      constructor() {
        super({ n: 0 });
      }
      setN = (n: number) => this.patch({ n });
    }

    const deferred = createDeferred<void>();
    const mounted: string[] = [];
    const unmounted: string[] = [];
    let setMode!: (mode: 'a' | 'b') => void;

    function App() {
      const [mode, _setMode] = useState<'a' | 'b'>('a');
      setMode = _setMode;

      const [state] = useBloc(Keyed, {
        args: { id: mode },
        onMount: (b) => mounted.push(b.args?.id ?? ''),
        onUnmount: (b) => unmounted.push(b.args?.id ?? ''),
      });

      return (
        <Suspense fallback={<span>loading</span>}>
          <Suspender gate={mode === 'b' ? deferred.promise : null} />
          <span data-testid="val">{`${mode}:${state.n}`}</span>
        </Suspense>
      );
    }

    const { unmount } = render(<App />);
    expect(screen.getByTestId('val').textContent).toBe('a:0');
    expect(mounted).toEqual(['a']);

    // Begin suspended transition to key 'b'.
    await act(async () => {
      startTransition(() => {
        setMode('b');
      });
    });

    // Update 'a' while 'b' is suspended -> screen stays on 'a' and updates!
    await act(async () => {
      borrow(Keyed, { args: { id: 'a' } }).setN(3);
    });
    expect(screen.getByTestId('val').textContent).toBe('a:3');
    expect(unmounted).toEqual([]);

    // Cancel transition back to 'a'.
    await act(async () => {
      startTransition(() => {
        setMode('a');
      });
      deferred.resolve();
    });

    await act(async () => {
      borrow(Keyed, { args: { id: 'a' } }).setN(9);
    });
    expect(screen.getByTestId('val').textContent).toBe('a:9');
    expect(mounted).toEqual(['a']);
    expect(unmounted).toEqual([]);

    unmount();
    await flush();
    expect(unmounted).toEqual(['a']);
    expect(getRefCount(Keyed, { args: { id: 'a' } })).toBe(0);
    expect(getRefCount(Keyed, { args: { id: 'b' } })).toBe(0);
  });

  it('pairs onUnmount with the committed instance when unmounting while a key switch is suspended and when committing a key switch', async () => {
    class Keyed extends Cubit<{ n: number }, { id: string }> {
      constructor() {
        super({ n: 0 });
      }
      setN = (n: number) => this.patch({ n });
    }

    const deferred1 = createDeferred<void>();
    const events: string[] = [];
    let setMode!: (mode: 'a' | 'b') => void;

    function App({ gate }: { gate: Promise<void> | null }) {
      const [mode, _setMode] = useState<'a' | 'b'>('a');
      setMode = _setMode;
      const [state] = useBloc(Keyed, {
        args: { id: mode },
        onMount: (b) => events.push(`mount:${b.args?.id}`),
        onUnmount: (b) => events.push(`unmount:${b.args?.id}`),
      });
      return (
        <Suspense fallback={<span>loading</span>}>
          <Suspender gate={mode === 'b' ? gate : null} />
          <span data-testid="val">{`${mode}:${state.n}`}</span>
        </Suspense>
      );
    }

    // Case 1: unmount while 'b' is suspended must report unmount:a (not unmount:b).
    const first = render(<App gate={deferred1.promise} />);
    await act(async () => {
      startTransition(() => setMode('b'));
    });
    first.unmount();
    await flush();
    expect(events).toEqual(['mount:a', 'unmount:a']);

    // Case 2: committing 'b' unmounts 'a' first and then mounts 'b'.
    events.length = 0;
    const deferred2 = createDeferred<void>();
    const second = render(<App gate={deferred2.promise} />);
    await act(async () => {
      startTransition(() => setMode('b'));
    });
    await act(async () => {
      deferred2.resolve();
    });
    expect(screen.getByTestId('val').textContent).toBe('b:0');
    expect(events).toEqual(['mount:a', 'unmount:a', 'mount:b']);
    second.unmount();
    await flush();
    expect(events).toEqual(['mount:a', 'unmount:a', 'mount:b', 'unmount:b']);
  });

  it('protects committed registry subscription when a RegistryProvider switch suspends', async () => {
    class Counter extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      setN = (n: number) => this.patch({ n });
    }

    const reg1 = createTestRegistry();
    const reg2 = createTestRegistry();
    const deferred = createDeferred<void>();
    let setUseSecond!: (next: boolean) => void;

    function Child({ suspend }: { suspend: boolean }) {
      const [state] = useBloc(Counter);
      if (suspend) use(deferred.promise);
      return <span data-testid="val">{state.n}</span>;
    }

    function App() {
      const [useSecond, _setUseSecond] = useState(false);
      setUseSecond = _setUseSecond;
      return (
        <RegistryProvider registry={useSecond ? reg2 : reg1}>
          <Suspense fallback={<span>loading</span>}>
            <Child suspend={useSecond} />
          </Suspense>
        </RegistryProvider>
      );
    }

    const { unmount } = render(<App />);
    expect(screen.getByTestId('val').textContent).toBe('0');

    await act(async () => {
      startTransition(() => setUseSecond(true));
    });

    await act(async () => {
      reg1.borrow(Counter).setN(11);
    });
    expect(screen.getByTestId('val').textContent).toBe('11');

    await act(async () => {
      reg2.ensure(Counter).setN(22);
      deferred.resolve();
    });
    expect(screen.getByTestId('val').textContent).toBe('22');
    expect(reg1.getRefCount(Counter)).toBe(0);
    expect(reg2.getRefCount(Counter)).toBe(1);

    unmount();
    await flush();
    expect(reg2.getRefCount(Counter)).toBe(0);
  });

  it('balances ownership and callbacks under StrictMode during Suspense transition', async () => {
    class Counter extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      setN = (n: number) => this.patch({ n });
    }

    const deferred = createDeferred<void>();
    const onMount = vi.fn();
    const onUnmount = vi.fn();
    let setPending!: (pending: boolean) => void;

    function App() {
      const [pending, _setPending] = useState(false);
      setPending = _setPending;
      const [state] = useBloc(Counter, {
        select: pending ? () => [] : (s) => [s.n],
        onMount,
        onUnmount,
      });
      return (
        <Suspense fallback={<span>loading</span>}>
          <Suspender gate={pending ? deferred.promise : null} />
          <span data-testid="val">{state.n}</span>
        </Suspense>
      );
    }

    const { unmount } = render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    await act(async () => {
      startTransition(() => setPending(true));
    });
    await act(async () => {
      borrow(Counter).setN(4);
    });
    expect(screen.getByTestId('val').textContent).toBe('4');

    await act(async () => {
      deferred.resolve();
    });
    expect(getRefCount(Counter)).toBe(1);

    unmount();
    await flush();
    expect(getRefCount(Counter)).toBe(0);
    expect(onUnmount).toHaveBeenCalledTimes(onMount.mock.calls.length);
  });
});

describe('R5 — Drop obsolete subscriptions in select mode', () => {
  it('releases tracked dep ref and stops rerendering on dep writes after switching to select: () => []', async () => {
    class Dep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      setN = (n: number) => this.patch({ n });
    }

    class Parent extends Cubit<{ dummy: number }> {
      dep = this.depend(Dep);
      constructor() {
        super({ dummy: 0 });
      }
      get value() {
        return this.dep.track()[0].n;
      }
    }

    let renders = 0;
    let setSelectMode!: (selectMode: boolean) => void;

    function Comp() {
      renders++;
      const [selectMode, _setSelectMode] = useState(false);
      setSelectMode = _setSelectMode;
      const [, bloc] = useBloc(
        Parent,
        selectMode ? { select: () => [] } : undefined,
      );
      return (
        <span data-testid="out">{selectMode ? 'selected' : bloc.value}</span>
      );
    }

    render(<Comp />);
    expect(screen.getByTestId('out').textContent).toBe('0');
    expect(getRefCount(Dep)).toBe(1);

    // Keep an external owner alive so we can test dep emits without disposal.
    acquire(Dep);

    await act(async () => {
      setSelectMode(true);
    });
    await flush();

    // Only the external owner ref should remain (consumer dep ref dropped).
    expect(getRefCount(Dep)).toBe(1);
    const rendersInSelect = renders;

    await act(async () => {
      borrow(Dep).setN(42);
    });
    expect(renders).toBe(rendersInSelect);

    // Switching back to auto-track restores dep subscription cleanly (ref from consumer = 1, total = 2).
    await act(async () => {
      setSelectMode(false);
    });
    await flush();
    expect(screen.getByTestId('out').textContent).toBe('42');
    expect(getRefCount(Dep)).toBe(2);

    await act(async () => {
      borrow(Dep).setN(99);
    });
    expect(screen.getByTestId('out').textContent).toBe('99');

    release(Dep);
    await flush();
    expect(getRefCount(Dep)).toBe(1);
  });

  it('disposes unowned non-keepAlive dep when switching to select mode', async () => {
    class Dep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
    }

    class Parent extends Cubit<{ dummy: number }> {
      dep = this.depend(Dep);
      constructor() {
        super({ dummy: 0 });
      }
      get value() {
        return this.dep.track()[0].n;
      }
    }

    let setSelectMode!: (selectMode: boolean) => void;
    function Comp() {
      const [selectMode, _setSelectMode] = useState(false);
      setSelectMode = _setSelectMode;
      const [, bloc] = useBloc(
        Parent,
        selectMode ? { select: () => [] } : undefined,
      );
      return <span data-testid="out">{selectMode ? 'off' : bloc.value}</span>;
    }

    render(<Comp />);
    expect(hasInstance(Dep)).toBe(true);
    expect(getRefCount(Dep)).toBe(1);

    await act(async () => {
      setSelectMode(true);
    });
    await flush();

    expect(getRefCount(Dep)).toBe(0);
    expect(hasInstance(Dep)).toBe(false);
  });
});

describe('R6 — Own imperative dependency access', () => {
  it('cleans up dep accessed imperatively via exposed handle untracked() in an event handler when parent unmounts', async () => {
    class Dep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 10 });
      }
      inc = () => this.patch({ n: this.state.n + 1 });
    }

    class Parent extends Cubit<{ x: number }> {
      dep = this.depend(Dep);
      constructor() {
        super({ x: 0 });
      }
    }

    function Comp() {
      const [, bloc] = useBloc(Parent);
      return (
        <button
          onClick={() => {
            bloc.dep.untracked().inc();
          }}
        >
          go
        </button>
      );
    }

    const { unmount } = render(<Comp />);
    expect(hasInstance(Dep)).toBe(false);

    fireEvent.click(screen.getByRole('button'));
    expect(hasInstance(Dep)).toBe(true);
    expect(borrow(Dep).state.n).toBe(11);

    unmount();
    await flush();

    expect(hasInstance(Parent)).toBe(false);
    expect(hasInstance(Dep)).toBe(false);
  });

  it('routes imperative track() outside render through the core handle without subscribing the component and cleans up on unmount', async () => {
    class Dep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 5 });
      }
      setN = (n: number) => this.patch({ n });
    }

    class Parent extends Cubit<{ x: number }> {
      dep = this.depend(Dep);
      constructor() {
        super({ x: 0 });
      }
    }

    let renders = 0;
    let readFromEvent = 0;
    function Comp() {
      renders++;
      const [state, bloc] = useBloc(Parent);
      return (
        <div>
          <span data-testid="x">{state.x}</span>
          <button
            onClick={() => {
              const [s] = bloc.dep.track();
              readFromEvent = s.n;
            }}
          >
            read
          </button>
        </div>
      );
    }

    const { unmount } = render(<Comp />);
    const rendersAtMount = renders;

    fireEvent.click(screen.getByRole('button'));
    expect(readFromEvent).toBe(5);
    expect(hasInstance(Dep)).toBe(true);

    await act(async () => {
      borrow(Dep).setN(12);
    });
    expect(renders).toBe(rendersAtMount);

    unmount();
    await flush();
    expect(hasInstance(Dep)).toBe(false);
  });

  it('resolves and cleans up imperative dep access inside a scoped RegistryProvider', async () => {
    class Dep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 1 });
      }
      inc = () => this.patch({ n: this.state.n + 1 });
    }

    class Parent extends Cubit<{ x: number }> {
      dep = this.depend(Dep);
      constructor() {
        super({ x: 0 });
      }
    }

    const scoped = createTestRegistry();
    function Comp() {
      const [, bloc] = useBloc(Parent);
      return (
        <button
          onClick={() => {
            bloc.dep.untracked().inc();
            expect(bloc.dep.track()[0].n).toBe(2);
          }}
        >
          run
        </button>
      );
    }

    const { unmount } = render(
      <RegistryProvider registry={scoped}>
        <Comp />
      </RegistryProvider>,
    );

    fireEvent.click(screen.getByRole('button'));
    expect(scoped.hasInstance(Dep)).toBe(true);
    expect(hasInstance(Dep)).toBe(false);

    unmount();
    await flush();
    expect(scoped.hasInstance(Parent)).toBe(false);
    expect(scoped.hasInstance(Dep)).toBe(false);
  });

  it('respects external shared owners and keepAlive when parent unmounts after imperative dep access', async () => {
    const KeptDep = blac({ keepAlive: true })(
      class extends Cubit<{ n: number }> {
        constructor() {
          super({ n: 1 });
        }
      },
    );

    class SharedDep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 2 });
      }
    }

    class Parent extends Cubit<{ x: number }> {
      kept = this.depend(KeptDep);
      shared = this.depend(SharedDep);
      constructor() {
        super({ x: 0 });
      }
    }

    acquire(SharedDep);

    function Comp() {
      const [, bloc] = useBloc(Parent);
      return (
        <button
          onClick={() => {
            void bloc.kept.untracked();
            void bloc.shared.untracked();
          }}
        >
          touch
        </button>
      );
    }

    const { unmount } = render(<Comp />);
    fireEvent.click(screen.getByRole('button'));
    unmount();
    await flush();

    expect(hasInstance(KeptDep)).toBe(true);
    expect(hasInstance(SharedDep)).toBe(true);
    expect(getRefCount(SharedDep)).toBe(1);

    release(SharedDep);
    await flush();
    expect(hasInstance(SharedDep)).toBe(false);
  });
});

describe('R7 — Make teardown exception-safe', () => {
  it('releases the primary ref when onMount throws', async () => {
    class Parent extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
    }
    function Comp() {
      useBloc(Parent, {
        onMount() {
          throw new Error('mount failed');
        },
      });
      return null;
    }
    expect(() => render(<Comp />)).toThrow('mount failed');
    await flush();
    expect(hasInstance(Parent)).toBe(false);
  });

  it('releases primary and dep refs and detaches subscriptions even when onUnmount throws', async () => {
    class Dep extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      inc = () => this.patch({ n: this.state.n + 1 });
    }

    class Parent extends Cubit<{ n: number }> {
      dep = this.depend(Dep);
      constructor() {
        super({ n: 0 });
      }
      get value() {
        return this.dep.track()[0].n + this.state.n;
      }
    }

    let renders = 0;
    let shouldThrow = true;
    function Comp() {
      renders++;
      const [, bloc] = useBloc(Parent, {
        onUnmount: () => {
          if (shouldThrow) {
            shouldThrow = false;
            throw new Error('boom onUnmount');
          }
        },
      });
      return <span>{bloc.value}</span>;
    }

    acquire(Parent);
    acquire(Dep);

    const { unmount } = render(<Comp />);
    expect(getRefCount(Parent)).toBe(2);
    expect(getRefCount(Dep)).toBe(2);

    // React 19 retries/logs cleanup errors or throws from unmount() depending on
    // Strict/act wrapping; assert throw + cleanup without double-throwing on
    // React's passive fallback.
    expect(() => unmount()).toThrow('boom onUnmount');
    await flush();

    expect(getRefCount(Parent)).toBe(1);
    expect(getRefCount(Dep)).toBe(1);

    const rendersAfterUnmount = renders;
    await act(async () => {
      borrow(Parent).emit({ n: 5 });
      borrow(Dep).inc();
    });
    expect(renders).toBe(rendersAfterUnmount);

    release(Parent);
    release(Dep);
    await flush();
  });

  it('releases the previous key ref when onUnmount throws during a key switch', async () => {
    class Keyed extends Cubit<{ n: number }, { id: string }> {
      constructor() {
        super({ n: 0 });
      }
    }

    function Comp({ id }: { id: string }) {
      useBloc(Keyed, {
        args: { id },
        onUnmount: () => {
          throw new Error('boom switch');
        },
      });
      return null;
    }

    const { rerender } = render(<Comp id="a" />);
    expect(getRefCount(Keyed, { args: { id: 'a' } })).toBe(1);

    expect(() => rerender(<Comp id="b" />)).toThrow('boom switch');
    await flush();

    expect(getRefCount(Keyed, { args: { id: 'a' } })).toBe(0);
    expect(hasInstance(Keyed, { args: { id: 'a' } })).toBe(false);
  });

  it('flushes all deferred releases in a batch when one release throws during deactivation/disposal', async () => {
    class ThrowingBloc extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
      override dispose() {
        super.dispose();
        throw new Error('boom dispose');
      }
    }

    class HealthyBloc extends Cubit<{ n: number }> {
      constructor() {
        super({ n: 0 });
      }
    }

    function First() {
      useBloc(ThrowingBloc);
      return null;
    }
    function Second() {
      useBloc(HealthyBloc);
      return null;
    }

    const { unmount } = render(
      <>
        <First />
        <Second />
      </>,
    );

    expect(getRefCount(ThrowingBloc)).toBe(1);
    expect(getRefCount(HealthyBloc)).toBe(1);

    const errors: unknown[] = [];
    const origQueueMicrotask = globalThis.queueMicrotask;
    globalThis.queueMicrotask = ((cb: VoidFunction) => {
      origQueueMicrotask(() => {
        try {
          cb();
        } catch (err) {
          errors.push(err);
        }
      });
    }) as typeof queueMicrotask;

    try {
      unmount();
      await flush();
    } finally {
      globalThis.queueMicrotask = origQueueMicrotask;
    }

    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe('boom dispose');
    expect(getRefCount(HealthyBloc)).toBe(0);
    expect(hasInstance(HealthyBloc)).toBe(false);
  });
});

it('rebinds when onMount disposes the first instance', () => {
  let created = 0;
  class Counter extends Cubit<{ id: number }> {
    constructor() {
      super({ id: ++created });
    }
  }
  function Probe() {
    const [state] = useBloc(Counter, {
      onMount(bloc) {
        if (bloc.state.id === 1) bloc.dispose();
      },
    });
    return <span>{state.id}</span>;
  }
  render(<Probe />);
  expect(screen.getByText('2')).toBeTruthy();
  expect(getRefCount(Counter)).toBe(1);
});
