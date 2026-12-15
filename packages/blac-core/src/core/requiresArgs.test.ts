import { describe, it, expect } from 'vite-plus/test';
import {
  acquire,
  blac,
  borrow,
  borrowSafe,
  Cubit,
  ensure,
  getRegistry,
  hasInstance,
  instance,
  release,
  watch,
} from '../index';
import { blacTestSetup, createCubitStub } from '../testing';

class Keyed extends Cubit<{ n: number }, { id: string }> {
  static requiresArgs = true;
  static key = (args: { id: string }) => args.id;
  constructor() {
    super({ n: 0 });
  }
}

blacTestSetup();

describe('required args', () => {
  it('explains a missing key before evaluating user code', () => {
    for (const run of [
      () => acquire(Keyed),
      () => ensure(Keyed),
      () => borrow(Keyed),
      () => getRegistry().ensure(Keyed),
      () => watch(Keyed, () => {}),
      () => instance(Keyed),
      () => createCubitStub(Keyed),
    ]) {
      expect(run).toThrow(/Keyed requires args/);
    }
    expect(borrowSafe(Keyed).error?.message).toContain('Keyed requires args');
    expect(getRegistry().getStats().totalInstances).toBe(0);
  });

  it('inherits the guard, supports opt-out and permits a per-read argument', () => {
    class Required extends Keyed {}
    const Optional = blac({ requiresArgs: false })(class extends Keyed {});
    expect(() => ensure(Required)).toThrow('requires args');
    expect(hasInstance(Required)).toBe(false);
    expect(() => release(Required)).not.toThrow();
    expect(ensure(Optional)).toBeInstanceOf(Keyed);
    class Owner extends Cubit<object> {
      dep = this.depend(Keyed);
      constructor() {
        super({});
      }
    }
    const owner = ensure(Owner);
    expect(() => owner.dep.untracked()).toThrow('Keyed requires args');
    const args = { id: 'item' };
    expect(owner.dep.untracked({ args })).toBe(ensure(Keyed, { args }));
  });
});
