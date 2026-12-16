import { describe, expect, it, vi } from 'vite-plus/test';
import {
  acquire,
  clear,
  Cubit,
  defineSignal,
  ensure,
  getRegistry,
  release,
} from './index';
import {
  createCubitStub,
  inspectRegistry,
  overrideEnsure,
  registerOverride,
  startTestScope,
  waitForState,
  withTestScope,
} from './testing';

const increment = defineSignal<number>();

class Counter extends Cubit<{ n: number }> {
  static keepAlive = true;
  constructor() {
    super({ n: 0 });
    increment.on(this, (n) => this.patch({ n: this.state.n + n }));
  }
}

describe('test scopes', () => {
  it('reports the original failure over leak errors on teardown', async () => {
    const previous = getRegistry();
    expect(() =>
      withTestScope(
        () => {
          acquire(Counter);
          throw new Error('real failure');
        },
        { checkLeaks: 'owners' },
      ),
    ).toThrow('real failure');
    await expect(
      withTestScope(
        async () => {
          acquire(Counter);
          throw new Error('real async failure');
        },
        { checkLeaks: 'owners' },
      ),
    ).rejects.toThrow('real async failure');
    expect(getRegistry()).toBe(previous);
  });

  it('restores a borrowed override and cleans up temporary owners on return or failure', async () => {
    class Other extends Counter {}
    await withTestScope(async (outer) => {
      const stub = createCubitStub(Counter);
      const owned = await overrideEnsure(Counter, stub, async () => {
        expect(ensure(Counter)).toBe(stub);
        increment.emit(3);
        return ensure(Other);
      });
      expect(stub.state.n).toBe(3);
      expect(owned.$blac.disposed).toBe(true);
      expect(() =>
        overrideEnsure(Counter, stub, () => {
          throw new Error('test failed');
        }),
      ).toThrow('test failed');
      expect(stub.$blac.disposed).toBe(false);
      expect(stub.$blac.registry).toBe(outer);
    });
  });
  it('marks an existing instance as an override and clears subclasses by their registered type', () => {
    class MockCounter extends Counter {}
    withTestScope(() => {
      const existing = ensure(Counter);
      registerOverride(Counter, existing);
      expect(inspectRegistry()[0].override).toBe(true);
      registerOverride(Counter, new MockCounter());
      clear(Counter);
      expect(inspectRegistry()).toEqual([]);
    });
  });
  it('rejects an override still owned in an outer registry', () => {
    withTestScope(() => {
      const session = acquire(Counter);
      expect(() => overrideEnsure(Counter, session, () => {})).toThrow(
        'inactive',
      );
      release(Counter);
    });
  });
  it('disposes even unregistered stubs without disposing the next scope', () => {
    const stub = withTestScope(() => createCubitStub(Counter));
    expect(stub.$blac.signal.aborted).toBe(true);
    withTestScope(() =>
      expect(createCubitStub(Counter).$blac.signal.aborted).toBe(false),
    );
  });
  it('restores every kept instance after an invalid explicit disposal', () => {
    class Other extends Counter {}
    withTestScope(() => {
      const first = ensure(Counter);
      const other = ensure(Other);
      const scope = startTestScope({ keep: [first, other] });
      other.patch({ n: 3 });
      first.dispose();
      expect(() => scope.dispose()).toThrow('disposed');
      expect(other.state.n).toBe(0);
    });
  });
  it('rejects on disposal or a failed predicate and always detaches', async () => {
    await withTestScope(async () => {
      const counter = ensure(Counter);
      const failed = waitForState(
        counter,
        (s) => {
          if (s.n) throw new Error('invalid');
          return false;
        },
        { timeout: 40 },
      );
      counter.patch({ n: 1 });
      await expect(failed).rejects.toThrow('invalid');
      expect(counter.consumerCount).toBe(0);
      const never = waitForState(counter, () => false, { timeout: 40 });
      counter.dispose();
      await expect(never).rejects.toThrow('disposed');
    });
  });
  it('finishes teardown and restores borrowed instances if a cubit fails to dispose', () => {
    class Broken extends Counter {
      override dispose() {
        super.dispose();
        throw new Error('dispose failed');
      }
    }
    withTestScope((outer) => {
      const kept = ensure(Counter);
      const scope = startTestScope({ keep: [kept] });
      ensure(Broken);
      class Last extends Counter {}
      const last = ensure(Last);
      expect(() => scope.dispose()).toThrow('dispose failed');
      expect(last.$blac.disposed).toBe(true);
      expect(kept.$blac.registry).toBe(outer);
    });
  });
  it('refuses to create new instances after teardown', () => {
    const scope = startTestScope();
    scope.dispose();
    expect(() => scope.registry.ensure(Counter)).toThrow('destroyed');
  });

  it('keeps module identity and restores its state and signal registry', () => {
    withTestScope((outer) => {
      const singleton = ensure(Counter);
      const scope = startTestScope({ keep: [singleton] });
      expect(ensure(Counter)).toBe(singleton);
      increment.emit(7, outer);
      increment.emit(2);
      expect(singleton.state.n).toBe(2);
      scope.dispose();
      scope.dispose();
      expect(getRegistry()).toBe(outer);
      expect(ensure(Counter)).toBe(singleton);
      expect(singleton.state.n).toBe(0);
      increment.emit(1);
      expect(singleton.state.n).toBe(1);
    });
  });
  it('keeps an instance created under an explicit key', () => {
    withTestScope(() => {
      const named = getRegistry().ensure(Counter, 'named');
      const scope = startTestScope({ keep: [named] });
      expect(getRegistry().ensure(Counter, 'named')).toBe(named);
      scope.dispose();
    });
  });

  it('restores the previous registry and disposes keepAlive instances on rejection', async () => {
    const outer = getRegistry();
    const closed = vi.fn();
    await expect(
      withTestScope(async (registry) => {
        registry.on('disposed', closed);
        ensure(Counter);
        throw new Error('test failed');
      }),
    ).rejects.toThrow('test failed');
    expect(getRegistry()).toBe(outer);
    expect(closed).toHaveBeenCalledOnce();
  });
  it.each([true, false])(
    'checks stub subscriptions (registered: %s)',
    (registered) => {
      const scope = startTestScope({ checkLeaks: true });
      const stub = createCubitStub(Counter);
      if (registered) registerOverride(Counter, stub);
      stub.subscribe(() => {});
      expect(() => scope.dispose()).toThrow('Counter');
      expect(stub.$blac.disposed).toBe(true);
    },
  );
  it('allows an unused override and subscriptions predating a scope', () => {
    withTestScope(() => {
      const session = ensure(Counter);
      const stop = session.subscribe(() => {});
      const scope = startTestScope({ keep: [session], checkLeaks: true });
      class Other extends Counter {}
      registerOverride(Other, createCubitStub(Other));
      scope.dispose();
      stop();
    });
  });
  it('checks view owners independently of subscriptions that last until disposal', () => {
    const scope = startTestScope({ checkLeaks: 'owners' });
    ensure(Counter).subscribe(() => {});
    scope.dispose();
    const next = startTestScope({ checkLeaks: 'owners' });
    acquire(Counter, { refId: 'page' });
    expect(() => next.dispose()).toThrow('Counter');
  });
  it('reports live owners and subscriptions before disposing', () => {
    const scope = startTestScope({ checkLeaks: true });
    const instance = acquire(Counter, { refId: 'view' });
    instance.subscribe(() => {});
    expect(inspectRegistry()).toMatchObject([
      { name: 'Counter', owners: [{ id: 'view', count: 1 }], subscribers: 1 },
    ]);
    expect(() => scope.dispose()).toThrow('Counter');
    expect(instance.$blac.disposed).toBe(true);
  });
  it('rejects live owners and out-of-order cleanup without losing the parent', () => {
    const outer = startTestScope();
    const instance = acquire(Counter);
    expect(() => startTestScope({ keep: [instance] })).toThrow('inactive');
    release(Counter);
    const inner = startTestScope({ keep: [instance] });
    expect(() => outer.dispose()).toThrow('reverse');
    clear(Counter);
    inner.dispose();
    expect(ensure(Counter)).toBe(instance);
    outer.dispose();
  });
  it('replaces nested stub fields without inheriting seeded properties', () => {
    class Example extends Cubit<{ nested: { old?: number; current: number } }> {
      constructor() {
        super({ nested: { old: 1, current: 2 } });
      }
    }
    const stub = createCubitStub(Example, {
      state: { nested: { current: 3 } },
    });
    expect(stub.state.nested).toEqual({ current: 3 });
    stub.dispose();
  });
});
