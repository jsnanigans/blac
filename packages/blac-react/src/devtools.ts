import type { StateContainer } from '@blac/core';
import type { Consumer } from '@dirtytalk/structural';

declare const process: { env: { NODE_ENV?: string } };

interface Observer {
  commit(
    container: StateContainer,
    subscription: Consumer,
    id: string,
    mode: 'track' | 'select' | 'dependency',
    name?: string,
  ): void;
  notify(container: StateContainer, id: string, skipped: boolean): void;
}

function observer() {
  const hook = (globalThis as Record<symbol, { react?: Observer } | undefined>)[
    Symbol.for('blac.devtools')
  ];
  return hook?.react;
}

export function recordCommit(
  container: StateContainer,
  subscription: Consumer,
  id: string,
  mode: 'track' | 'select' | 'dependency',
  options?: { debugName?: string },
) {
  try {
    if (process.env.NODE_ENV !== 'production')
      observer()?.commit(container, subscription, id, mode, options?.debugName);
  } catch {
    // Diagnostic failures must not interrupt a layout effect.
  }
}

export function recordNotification(
  container: StateContainer,
  id: string,
  skipped: boolean,
) {
  try {
    if (process.env.NODE_ENV !== 'production')
      observer()?.notify(container, id, skipped);
  } catch {
    // Never block a store notification.
  }
}

export function dependencyListener(
  container: StateContainer,
  id: string,
  notify: () => void,
) {
  try {
    if (process.env.NODE_ENV !== 'production' && observer()) {
      return () => {
        recordNotification(container, id, false);
        notify();
      };
    }
  } catch {
    return notify;
  }
  return notify;
}
