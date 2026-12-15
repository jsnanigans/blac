import { expectTypeOf, it } from 'vite-plus/test';
import type { DeepReadonly } from '../index';

class Calendar {
  private day = 1;
  value() {
    return this.day;
  }
}

it('keeps nominal classes and freezes data including records with callbacks', () => {
  type Item = { value: string; handler(): string };
  type Failure = { name: string; message: string; details: { code: number } };
  expectTypeOf<DeepReadonly<Failure>['details']>().toEqualTypeOf<
    Readonly<Failure['details']>
  >();
  type Result = DeepReadonly<{
    pair: [Item, Calendar];
    items: Map<string, Set<Item>>;
  }>;
  expectTypeOf<Result['pair']>().toEqualTypeOf<
    readonly [Readonly<Item>, Calendar]
  >();
  expectTypeOf<Result['items']>().toEqualTypeOf<
    ReadonlyMap<string, ReadonlySet<Readonly<Item>>>
  >();
  expectTypeOf<
    DeepReadonly<Calendar | null>
  >().toEqualTypeOf<Calendar | null>();
});
