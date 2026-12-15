import { onRegistryChange, onRegistryDestroy } from './core/ownership';
import type { StateContainer } from './core/StateContainer';
import type { StateContainerRegistry } from './core/StateContainerRegistry';
import { ON_DISPOSE } from './core/symbols';
import { getRegistry } from './registry/config';

export interface Signal<T> {
  emit(detail: T, registry?: StateContainerRegistry): void;
  subscribe(
    handler: (detail: T) => void,
    options?: {
      registry?: StateContainerRegistry;
      signal?: AbortSignal;
    },
  ): () => void;
  /** Follows the owner's registry, including a scoped render or test. */
  on(
    owner: StateContainer<any, any, any>,
    handler: (detail: T) => void,
  ): () => void;
}

/** Synchronous, ordered, registry-scoped events without replay. */
export function defineSignal<T = void>(name = 'signal'): Signal<T> {
  type Handler = (value: T) => void;
  const groups = new WeakMap<StateContainerRegistry, Set<Handler>>();
  function connect(
    registry: StateContainerRegistry,
    handler: Handler,
    signal?: AbortSignal,
  ) {
    if (registry.destroyed || signal?.aborted) return () => {};
    let group = groups.get(registry);
    if (!group) groups.set(registry, (group = new Set()));
    const listener: Handler = (value) => handler(value);
    group.add(listener);
    const stop = () => {
      off();
      group.delete(listener);
      signal?.removeEventListener('abort', stop);
    };
    const off = onRegistryDestroy(registry, stop);
    signal?.addEventListener('abort', stop, { once: true });
    return stop;
  }
  return {
    emit(detail, registry = getRegistry()) {
      const group = groups.get(registry);
      if (!group || registry.destroyed) return;
      const snapshot = Array.from(group);
      for (const listener of snapshot) {
        if (!group.has(listener) || registry.destroyed) continue;
        try {
          listener(detail);
        } catch (error) {
          console.error('[blac] Signal handler failed for ' + name, error);
        }
      }
    },
    subscribe(handler, options) {
      return connect(
        options?.registry ?? getRegistry(),
        handler,
        options?.signal,
      );
    },
    on(owner, handler) {
      if (owner.$blac.disposed) return () => {};
      let stop = connect(owner.$blac.registry, handler);
      const unbind = onRegistryChange(owner, (registry) => {
        stop();
        stop = connect(registry, handler);
      });
      const cleanup = () => {
        unbind();
        stop();
      };
      const off = owner[ON_DISPOSE](cleanup);
      return () => {
        off();
        cleanup();
      };
    },
  };
}
