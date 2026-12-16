import type { Cubit } from '@blac/core';
import { getAsyncConfig, reportError } from './config';
import { trackTask } from './tasks';
import { invalidate } from './invalidate';
import { writes, type Resource } from './resource';
import type { AsyncState, DataOf, SlotKey } from './types';

export interface MutationOptions<I, R, A = unknown, T = unknown> {
  /** Repeated calls share the in-flight promise, regardless of input. */
  exclusive?: boolean;
  /** Tags to invalidate after success. */
  invalidates?: (input: I, data: R, args: A) => readonly string[];
  /** Message handed to the global `onSuccess`, e.g. for a toast. */
  success?: string;
  /** Runs before the global `onError`; return `false` to suppress it. */
  onError?: (error: unknown) => boolean | void;
  /** Writes `apply` to `target` before the call; a failure rolls it back unless a newer write landed. */
  optimistic?: {
    target: Resource<T>;
    apply: (data: T | undefined, input: I) => T;
  };
}

export function mutation<
  S extends object,
  K extends SlotKey<S> & string,
  I,
  A = void,
  T = unknown,
>(
  host: Cubit<S, A>,
  key: K,
  fn: (input: I, args: A) => Promise<DataOf<S[K]>>,
  {
    exclusive = false,
    invalidates,
    success,
    onError,
    optimistic,
  }: MutationOptions<I, DataOf<S[K]>, A, T> = {},
): (input: I) => Promise<AsyncState<DataOf<S[K]>>> {
  type R = DataOf<S[K]>;
  const ctx = { kind: 'mutation', key, host } as const;
  const set = (next: AsyncState<R>) => {
    host.update((s) => ({ ...s, [key]: next }));
    return next;
  };

  let latest = 0;
  let pending: Promise<AsyncState<R>> | undefined;
  const run = async (input: I, request: number): Promise<AsyncState<R>> => {
    if (host.$blac.disposed) return { status: 'idle' };
    const rollback =
      optimistic &&
      writes.get(optimistic.target)?.((data) => optimistic.apply(data, input));
    set({ status: 'loading' });
    try {
      const data = await fn(input, host.args as A);
      const result = { status: 'success', data } as const;
      const live = !host.$blac.disposed;
      if (live && request === latest) set(result);
      // Invalidation reaches other containers, so it runs even after disposal.
      if (invalidates)
        invalidate(
          invalidates(input, data, host.args as A),
          host.$blac.registry,
        );
      if (live && success && request === latest)
        getAsyncConfig().onSuccess?.(success, { ...ctx, data });
      return result;
    } catch (error) {
      const result = { status: 'error', error } as const;
      rollback?.();
      if (host.$blac.disposed) return result;
      if (request === latest) {
        set(result);
        reportError(error, ctx, onError);
      }
      return result;
    }
  };

  return (input) => {
    if (exclusive && pending) return pending;
    const task = trackTask(host, run(input, ++latest));
    if (!exclusive) return task;
    return (pending = task.finally(() => {
      pending = undefined;
    }));
  };
}
