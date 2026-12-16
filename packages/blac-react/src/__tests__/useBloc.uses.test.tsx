import { describe, it, expect } from 'vite-plus/test';
import { Activity, StrictMode } from 'react';
import { render, act, screen } from '@testing-library/react';
import { Cubit, StateContainer, acquire, ensure, release } from '@blac/core';
import { useBloc } from '../useBloc';
import { blacTestSetup } from '@blac/core/testing';
import type { Consumer, PathSet } from '@dirtytalk/structural';

class CounterBloc extends Cubit<{ count: number }> {
  constructor() {
    super({ count: 0 });
  }
  increment() {
    this.emit({ count: this.state.count + 1 });
  }
}

const ensureBloc = () => ensure(CounterBloc) as unknown as CounterBloc;

blacTestSetup();

describe('useBloc — useSyncExternalStore', () => {
  it('renders an emit raised during the first render', async () => {
    // The rewrite drops the old renderStateRef + force mount-gap
    // compensation, relying instead on the channel accumulating the mark
    // until its scheduler flushes — by which time uSES has subscribed. This
    // pins that assumption.
    let emitted = false;
    function Comp() {
      const [state] = useBloc(CounterBloc);
      if (!emitted) {
        emitted = true;
        ensureBloc().increment();
      }
      return <span data-testid="count">{state.count}</span>;
    }

    await act(async () => {
      render(<Comp />);
    });

    expect(screen.getByTestId('count').textContent).toBe('1');
  });

  it('catches up when Activity restores a child after a props-only render', async () => {
    const bloc = acquire(CounterBloc, { refId: 'external' });
    function Count({ label }: { label: string }) {
      const [state] = useBloc(CounterBloc);
      return (
        <span>
          {label}
          {state.count}
        </span>
      );
    }

    const child = <Count label="B" />;
    const { container, rerender } = render(
      <Activity>
        <Count label="A" />
      </Activity>,
    );
    rerender(<Activity>{child}</Activity>);
    rerender(<Activity mode="hidden">{child}</Activity>);
    await act(async () => bloc.increment());
    rerender(<Activity>{child}</Activity>);
    expect(container.textContent).toBe('B1');
    release(CounterBloc, { refId: 'external' });
  });

  it('pairs subscribe with unsubscribe under StrictMode', async () => {
    // The deletion of the old rebindNonce/force compensation rests on uSES
    // pairing every subscribe with an unsubscribe across StrictMode's
    // setup→cleanup→setup double-invoke.
    let subs = 0;
    let unsubs = 0;

    // Count on the PROTOTYPE so the counters survive the dispose/recreate
    // that StrictMode's double-invoke puts the instance through — a
    // per-instance spy would be discarded with the first instance.
    const proto = StateContainer.prototype as unknown as {
      consume: (this: unknown, cb: (dirty: PathSet) => void) => Consumer;
    };
    const original = proto.consume;
    proto.consume = function patched(this: unknown, cb) {
      subs++;
      const consumer = original.call(this, cb);
      const dispose = consumer.dispose.bind(consumer);
      consumer.dispose = () => {
        unsubs++;
        dispose();
      };
      return consumer;
    };

    function Comp() {
      const [state] = useBloc(CounterBloc);
      return <span data-testid="count">{state.count}</span>;
    }

    let unmount!: () => void;
    await act(async () => {
      unmount = render(
        <StrictMode>
          <Comp />
        </StrictMode>,
      ).unmount;
    });
    expect(subs).toBeGreaterThan(0);

    await act(async () => {
      unmount();
    });
    expect(unsubs).toBe(subs);

    proto.consume = original;
  });
});
