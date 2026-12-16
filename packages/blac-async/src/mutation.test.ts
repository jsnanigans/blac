import { describe, expect, it, vi } from 'vite-plus/test';
import { Cubit, StateContainerRegistry } from '@blac/core';
import { mutation } from './mutation';
import { resource } from './resource';
import { deferred, probe } from './testUtils';
import { idle, type AsyncState } from './types';

class Prefs extends Cubit<{
  prefs: AsyncState<string[]>;
  add: AsyncState<void>;
}> {
  constructor() {
    super({ prefs: idle(), add: idle() });
  }
  put = vi.fn<(v: string) => Promise<void>>();

  prefs = resource(this, 'prefs', async () => ['a']);
  add = mutation(this, 'add', (v: string) => this.put(v), {
    optimistic: {
      target: this.prefs,
      apply: (list = [], v) => [...list, v],
    },
  });
}

const make = () =>
  new StateContainerRegistry().acquire(Prefs, 'k', { refId: 'a' });

const Tagged = probe({ tags: () => ['list'] });

const dialogFor = (target: InstanceType<typeof Tagged>) =>
  class Dialog extends Cubit<{ save: AsyncState<number> }> {
    constructor() {
      super({ save: idle() });
    }
    put = vi.fn<(v: number) => Promise<number>>();
    save = mutation(this, 'save', (v: number) => this.put(v), {
      invalidates: () => ['list'],
      optimistic: { target: target.r, apply: () => -1 },
    });
  };

const withDialog = async () => {
  const registry = new StateContainerRegistry();
  const list = registry.acquire(Tagged, 'k', { refId: 'a' });
  void list.r.load();
  list.calls[0].d.resolve(1);
  await list.r.load();
  const dialog = registry.acquire(dialogFor(list), 'd', { refId: 'a' });
  return { list, dialog };
};

describe('mutation', () => {
  it('keeps the most recent result when an older call fails later', async () => {
    const p = make();
    const first = deferred<void>();
    p.put.mockReturnValueOnce(first.promise).mockResolvedValueOnce(undefined);
    const earlier = p.add('b');
    await p.add('c');
    first.reject(new Error('late'));
    expect((await earlier).status).toBe('error');
    expect(p.state.add.status).toBe('success');
  });

  it('shares one in-flight request when exclusive and allows a retry', async () => {
    const p = make();
    const first = deferred<void>();
    p.put.mockReturnValueOnce(first.promise).mockResolvedValueOnce(undefined);
    const submit = mutation(p, 'add', p.put, { exclusive: true });
    const request = submit('b');
    expect(submit('b')).toBe(request);
    first.reject(new Error('retry'));
    await request;
    await submit('c');
    expect(p.put).toHaveBeenCalledTimes(2);
  });

  it('skips error callbacks after disposal', async () => {
    const p = make();
    const onError = vi.fn();
    const run = mutation(p, 'add', p.put, { onError });
    p.put.mockRejectedValue(new Error('late'));
    const request = run('a');
    p.dispose();
    await request;
    expect(onError).not.toHaveBeenCalled();
  });

  it('invalidates tags after success even when the host was disposed', async () => {
    const { list, dialog } = await withDialog();
    dialog.put.mockResolvedValue(2);
    const request = dialog.save(2);
    dialog.dispose();
    await request;
    expect(list.calls).toHaveLength(2);
  });

  it('rolls back an optimistic write on another host after disposal', async () => {
    const { list, dialog } = await withDialog();
    dialog.put.mockRejectedValue(new Error('no'));
    const request = dialog.save(2);
    expect(list.state.slot.data).toBe(-1);
    dialog.dispose();
    await request;
    expect(list.state.slot).toEqual({ status: 'success', data: 1 });
  });

  it('resolves the settled state, also for void results', async () => {
    const p = make();
    p.put.mockResolvedValue(undefined);
    await expect(p.add('b')).resolves.toEqual({
      status: 'success',
      data: undefined,
    });
  });

  it('applies an optimistic write and rolls it back on failure', async () => {
    const p = make();
    await p.prefs.load();
    p.put.mockRejectedValue(new Error('no'));

    const pending = p.add('b');
    expect(p.state.prefs.data).toEqual(['a', 'b']);
    await pending;

    expect(p.state.prefs).toEqual({ status: 'success', data: ['a'] });
  });

  it('keeps a newer write when an older optimistic call fails', async () => {
    const p = make();
    await p.prefs.load();
    p.put.mockRejectedValue(new Error('no'));

    const pending = p.add('b');
    p.prefs.set(() => ['z']);
    await pending;

    expect(p.state.prefs.data).toEqual(['z']);
  });
});
