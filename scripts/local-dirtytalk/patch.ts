import type { Cubit } from '@blac/core';

declare const cubit: Cubit<{
  settings: { name: string; enabled: boolean };
  rows: { id: number; label: string }[];
}>;

const rows = [{ id: 1, label: 'first' }] as const;
cubit.patch({ settings: { enabled: true }, rows });
// @ts-expect-error Arrays are replaced, so every element must be complete.
cubit.patch({ rows: [{ id: 1 }] });
