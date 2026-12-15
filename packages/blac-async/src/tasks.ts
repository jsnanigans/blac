import {
  getRegistry,
  type StateContainer,
  type StateContainerRegistry,
} from '@blac/core';

type Host = StateContainer<any, any, any>;
const pending = new WeakMap<StateContainerRegistry, Set<Promise<unknown>>>();

/** Register work with the originating registry without changing its result or hiding failures. */
export async function trackTask<T>(host: Host, task: Promise<T>): Promise<T> {
  const registry = host.$blac.registry;
  let tasks = pending.get(registry);
  if (!tasks) pending.set(registry, (tasks = new Set()));
  tasks.add(task);
  try {
    return await task;
  } finally {
    tasks.delete(task);
  }
}

/** Wait for tracked work, including follow-up work it starts, before tearing down shared resources. */
export async function settleTasks(registry = getRegistry()): Promise<void> {
  const tasks = pending.get(registry);
  while (tasks?.size) await Promise.allSettled(tasks);
}

export interface LatestTask<Args extends unknown[]> {
  (...args: Args): Promise<void>;
  cancel(): void;
}

/** Abort superseded work and commit only the current result, even if the operation ignores abort. */
export function latestTask<Args extends unknown[], T>(
  host: Host,
  run: (signal: AbortSignal, ...args: Args) => Promise<T>,
  commit: (result: T) => void,
): LatestTask<Args> {
  let current: AbortController | undefined;
  const cancel = () => current?.abort();
  const execute = async (...args: Args) => {
    if (host.$blac.disposed) return;
    const previous = current;
    const controller = new AbortController();
    current = controller;
    previous?.abort();
    if (controller.signal.aborted || host.$blac.disposed) return;
    const lifetime = host.$blac.signal;
    const abort = () => controller.abort();
    lifetime.addEventListener('abort', abort, { once: true });
    try {
      const result = await run(controller.signal, ...args);
      if (!controller.signal.aborted) commit(result);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      lifetime.removeEventListener('abort', abort);
      if (current === controller) current = undefined;
    }
  };
  return Object.assign((...args: Args) => trackTask(host, execute(...args)), {
    cancel,
  });
}
