/**
 * Tests for renderWithBloc: args and deps support.
 */

/// <reference types="@testing-library/jest-dom" />
import { describe, it, expect } from 'vite-plus/test';
import { screen, waitFor } from '@testing-library/react';
import React from 'react';
import { Cubit, getRegistry } from '@blac/core';
import { useBloc } from '../useBloc';
import { blacTestSetup, flush } from '@blac/core/testing';
import { renderWithBloc, renderWithRegistry } from '../testing';

blacTestSetup();

// A bloc that requires args — init seeds state.
type BookArgs = { title: string };
type BookState = { title: string | null };

class BookBloc extends Cubit<BookState, BookArgs> {
  constructor() {
    super({ title: null });
  }

  protected init(a: BookArgs): void {
    this.emit({ title: a.title });
  }
}

// A bloc with deps — onDepsChanged reacts to injected handle.
type EditorDeps = { ref?: { id: number } };
type EditorState = { bound: boolean };

class EditorBloc extends Cubit<EditorState, void, EditorDeps> {
  depsChangedCallCount = 0;

  constructor() {
    super({ bound: false });
  }

  protected onDepsChanged(
    next: Readonly<EditorDeps>,
    _prev: Readonly<EditorDeps>,
  ): void {
    this.depsChangedCallCount++;
    if (next.ref) this.emit({ bound: true });
  }
}

// React components that consume the blocs.
function BookDisplay({ args }: { args: BookArgs }): React.ReactElement {
  const [state] = useBloc(BookBloc, { args });
  return <div data-testid="title">{state.title ?? 'no-title'}</div>;
}

function EditorDisplay(): React.ReactElement {
  const [state] = useBloc(EditorBloc);
  return <div data-testid="bound">{state.bound ? 'yes' : 'no'}</div>;
}

it('renderWithBloc leaves the global registry untouched', () => {
  const before = getRegistry();
  renderWithBloc(<EditorDisplay />, { bloc: EditorBloc });

  expect(getRegistry()).toBe(before);
});

it('destroys a render registry if setup or rendering fails', () => {
  const instances: EditorBloc[] = [];
  expect(() =>
    renderWithRegistry(<div />, (registry) => {
      instances.push(registry.ensure(EditorBloc));
      throw new Error('setup failed');
    }),
  ).toThrow('setup failed');
  function Broken(): never {
    throw new Error('render failed');
  }
  expect(() =>
    renderWithRegistry(<Broken />, (registry) => {
      instances.push(registry.ensure(EditorBloc));
    }),
  ).toThrow('render failed');
  expect(instances.map((instance) => instance.$blac.disposed)).toEqual([
    true,
    true,
  ]);
});

it('uses an explicit override for isolated consumers under StrictMode', async () => {
  class Isolated extends BookBloc {
    static isolated = true;
  }
  function Title() {
    const [{ title }] = useBloc(Isolated, { args: { title: 'original' } });
    return <span>{title}</span>;
  }
  const { unmount, bloc } = renderWithBloc(
    <React.StrictMode>
      <Title />
      <Title />
    </React.StrictMode>,
    {
      bloc: Isolated,
      args: { title: 'original' },
      state: { title: 'seeded' },
    },
  );
  expect(screen.getAllByText('seeded')).toHaveLength(2);
  unmount();
  await flush();
  expect(bloc.$blac.disposed).toBe(true);
});

describe('renderWithBloc — args support', () => {
  it('seeds bloc state from args and the rendered component reflects it', () => {
    const testArgs = { title: 'Pragmatic Programmer' };
    const { bloc } = renderWithBloc(<BookDisplay args={testArgs} />, {
      bloc: BookBloc,
      args: testArgs,
    });

    expect(bloc.state.title).toBe('Pragmatic Programmer');
    expect(screen.getByTestId('title').textContent).toBe(
      'Pragmatic Programmer',
    );
  });
});

describe('renderWithBloc — deps support', () => {
  it('pre-wires a dep, fires onDepsChanged, and component reflects updated state', async () => {
    const ref = { id: 99 };
    const { bloc } = renderWithBloc(<EditorDisplay />, {
      bloc: EditorBloc,
      deps: { ref },
    });

    // onDepsChanged fired during createCubitStub (before render) → bound = true
    expect(bloc.depsChangedCallCount).toBeGreaterThan(0);
    expect(bloc.deps.ref).toBe(ref);

    await waitFor(() => {
      expect(screen.getByTestId('bound').textContent).toBe('yes');
    });
  });

  it('no deps leaves bloc with empty deps and bound = false', () => {
    renderWithBloc(<EditorDisplay />, { bloc: EditorBloc });
    expect(screen.getByTestId('bound').textContent).toBe('no');
  });
});
