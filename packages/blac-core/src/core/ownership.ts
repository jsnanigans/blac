import type { StateContainerRegistry } from './StateContainerRegistry';

type Move = (registry: StateContainerRegistry) => void;

const bindings = new WeakMap<object, Set<Move>>();
const cleanup = new WeakMap<StateContainerRegistry, Set<() => void>>();

export function onRegistryDestroy(
  registry: StateContainerRegistry,
  stop: () => void,
) {
  let handlers = cleanup.get(registry);
  if (!handlers) cleanup.set(registry, (handlers = new Set()));
  handlers.add(stop);
  return () => handlers.delete(stop);
}

export function destroyBindings(registry: StateContainerRegistry) {
  cleanup.get(registry)?.forEach((stop) => stop());
  cleanup.delete(registry);
}

export function onRegistryChange(owner: object, move: Move): () => void {
  let handlers = bindings.get(owner);
  if (!handlers) bindings.set(owner, (handlers = new Set()));
  handlers.add(move);
  return () => handlers.delete(move);
}

export function moveBindings(
  owner: object,
  registry: StateContainerRegistry,
): void {
  bindings.get(owner)?.forEach((move) => move(registry));
}
