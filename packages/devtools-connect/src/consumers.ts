import { ALL_PATHS, type PathSet, type PluginContext } from '@blac/core';
import type { ConsumerInfo, ConsumerTrace, Paths } from './protocol';

type Container = NonNullable<PluginContext['container']>;

interface Reader {
  interest: PathSet;
  info: ConsumerInfo;
}

interface Flush {
  state: unknown;
  outcomes: Map<string, 'notified' | 'skipped'>;
  readers: ConsumerInfo[];
}

function decode(container: Container, paths: PathSet): Paths {
  if (paths === ALL_PATHS) return 'all';
  return [...paths].map((id) => container.interner.lookup(id));
}

export class Consumers {
  private readers = new WeakMap<Container, Map<string, Reader>>();
  private pending = new WeakMap<Container, Flush>();

  constructor(
    private watching: (container: Container) => boolean,
    private refresh: (container: Container) => void,
  ) {}

  commit(
    container: Container,
    subscription: { paths: PathSet },
    id: string,
    mode: ConsumerInfo['mode'],
    name?: string,
  ) {
    let readers = this.readers.get(container);
    if (!readers) this.readers.set(container, (readers = new Map()));
    const previous = readers.get(id);
    const interest = subscription.paths;
    const paths =
      previous?.interest === interest
        ? previous.info.paths
        : decode(container, interest);
    readers.set(id, {
      interest,
      info: {
        id,
        mode,
        name,
        paths,
        commits: (previous?.info.commits ?? 0) + 1,
        notifications: previous?.info.notifications ?? 0,
      },
    });
    if (this.watching(container)) this.refresh(container);
  }

  release(container: Container, id: string) {
    this.readers.get(container)?.delete(id);
  }

  list(container: Container): ConsumerInfo[] {
    const readers = this.readers.get(container);
    return readers ? [...readers.values()].map((r) => r.info) : [];
  }

  // The plugin bridge and React subscriptions can run in either order in one flush.
  private flush(container: Container, state: unknown) {
    const previous = this.pending.get(container);
    if (previous && previous.state === state) return previous;
    const flush: Flush = {
      state,
      readers: this.list(container),
      outcomes: new Map(),
    };
    this.pending.set(container, flush);
    queueMicrotask(() => {
      if (this.pending.get(container) === flush) this.pending.delete(container);
    });
    return flush;
  }

  notify(container: Container, id: string, skipped: boolean) {
    const reader = this.readers.get(container)?.get(id);
    if (!reader) return;
    if (this.watching(container)) {
      this.flush(container, container.state).outcomes.set(
        id,
        skipped ? 'skipped' : 'notified',
      );
      this.refresh(container);
    }
    if (!skipped)
      reader.info = {
        ...reader.info,
        notifications: reader.info.notifications + 1,
      };
  }

  capture(
    container: Container,
    next: unknown,
    paths: Paths,
  ): (() => ConsumerTrace[]) | undefined {
    if (!this.watching(container)) return;
    const { readers, outcomes } = this.flush(container, next);
    return () =>
      readers.map((info) => {
        const matched =
          info.paths === 'all' || paths === 'all'
            ? []
            : info.paths.filter((p) => paths.includes(p));
        const outcome =
          outcomes.get(info.id) ??
          (info.paths === 'all' ||
          paths === 'all' ||
          matched.length ||
          info.paths.includes('')
            ? 'unknown'
            : 'unaffected');
        return { ...info, matched, outcome };
      });
  }
}
