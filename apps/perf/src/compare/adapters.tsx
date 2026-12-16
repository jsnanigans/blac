import { acquire, Cubit, release } from '@blac/core';
import { useBloc } from '@blac/react';
import {
  configureStore,
  createSlice,
  type PayloadAction,
} from '@reduxjs/toolkit';
import { atom, createStore, useAtomValue } from 'jotai';
import { selectAtom } from 'jotai/utils';
import { makeAutoObservable, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { memo, useMemo, type ComponentType, type ReactNode } from 'react';
import { Provider, useSelector } from 'react-redux';
import { proxy, useSnapshot } from 'valtio';
import { create } from 'zustand';

type Item = { v: number };
type State = { items: Item[]; other: number };
type Change = { ids: number[]; value: number };
type Props = { i: number };
export interface Adapter {
  Row: ComponentType<Props>;
  write: (change: Change) => void;
  wrap?: (children: ReactNode) => ReactNode;
  dispose?: () => void;
}
function replace(items: Item[], { ids, value }: Change) {
  const next = items.slice();
  for (const i of ids) next[i] = { v: value };
  return next;
}
function mutate(state: State, { ids, value }: Change) {
  if (!ids.length) state.other = value;
  for (const i of ids) state.items[i].v = value;
}
class List extends Cubit<State, State> {
  static key() {
    return 'bench';
  }
  constructor() {
    super({ items: [], other: 0 });
  }
  protected init(initial: State) {
    this.emit(initial);
  }
  write(change: Change) {
    this.patch(
      change.ids.length
        ? { items: replace(this.state.items, change) }
        : { other: change.value },
    );
  }
}

function initialState(size: number): State {
  return { items: Array.from({ length: size }, () => ({ v: 0 })), other: 0 };
}

export function createAdapter(
  lib: string,
  size: number,
  count?: (i: number) => void,
): Adapter {
  const cell = (i: number, v: number) => {
    count?.(i);
    return <span>{v}</span>;
  };
  switch (lib) {
    case 'none': {
      const { items } = initialState(size);
      return {
        Row: memo(({ i }: Props) => cell(i, items[i].v)),
        write: () => {},
      };
    }
    case 'blac':
    case 'blac-select': {
      const initial = initialState(size);
      const store = acquire(List, { args: initial, refId: 'bench' });
      return {
        Row: memo(({ i }: Props) => {
          const [s] = useBloc(
            List,
            lib === 'blac'
              ? { args: initial }
              : { args: initial, select: (s) => [s.items[i].v] },
          );
          return cell(i, s.items[i].v);
        }),
        write: (c) => store.write(c),
        dispose: () => {
          release(List, { args: initial, refId: 'bench' });
          if (!store.$blac.disposed)
            throw Error('Store still owned after unmount');
        },
      };
    }
    case 'zustand': {
      const useStore = create(() => initialState(size));
      return {
        Row: memo(({ i }: Props) =>
          cell(
            i,
            useStore((s) => s.items[i].v),
          ),
        ),
        write: (c) =>
          useStore.setState((s) =>
            c.ids.length ? { items: replace(s.items, c) } : { other: c.value },
          ),
      };
    }
    case 'rtk': {
      const slice = createSlice({
        name: 'rows',
        initialState: initialState(size),
        reducers: {
          write: (s, a: PayloadAction<Change>) => mutate(s, a.payload),
        },
      });
      const store = configureStore({ reducer: slice.reducer });
      return {
        Row: memo(({ i }: Props) =>
          cell(
            i,
            useSelector((s: State) => s.items[i].v),
          ),
        ),
        write: (c) => store.dispatch(slice.actions.write(c)),
        wrap: (children) => <Provider store={store}>{children}</Provider>,
      };
    }
    case 'jotai': {
      const store = createStore();
      const other = atom(0);
      const list = atom(initialState(size).items);
      return {
        Row: memo(({ i }: Props) => {
          const a = useMemo(() => selectAtom(list, (s) => s[i].v), [i]);
          return cell(i, useAtomValue(a, { store }));
        }),
        write: (c) => {
          if (c.ids.length) store.set(list, (s) => replace(s, c));
          else store.set(other, c.value);
        },
      };
    }
    case 'jotai-rows': {
      const store = createStore();
      const other = atom(0);
      const rows = Array.from({ length: size }, () => atom(0));
      const batch = atom(null, (_, set, c: Change) => {
        for (const i of c.ids) set(rows[i], c.value);
      });
      return {
        Row: memo(({ i }: Props) => cell(i, useAtomValue(rows[i], { store }))),
        write: (c) => {
          if (c.ids.length) store.set(batch, c);
          else store.set(other, c.value);
        },
      };
    }
    case 'mobx': {
      const state = makeAutoObservable(initialState(size));
      return {
        Row: observer(({ i }: Props) => cell(i, state.items[i].v)),
        write: (c) => runInAction(() => mutate(state, c)),
      };
    }
    case 'valtio': {
      const state = proxy(initialState(size));
      return {
        Row: memo(({ i }: Props) => cell(i, useSnapshot(state).items[i].v)),
        write: (c) => mutate(state, c),
      };
    }
    default:
      throw Error(lib);
  }
}
