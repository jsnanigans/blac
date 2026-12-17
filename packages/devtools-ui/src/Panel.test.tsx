import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type {
  ClientState,
  DevToolsClient,
} from '@blac/devtools-connect/client';
import { Panel } from './Panel';

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const meta = (id: string, className: string, name: string) => ({
  id,
  className,
  name,
  createdAt: 0,
  updatedAt: 0,
  version: 1,
});

const base: ClientState = {
  status: 'connected',
  agentVersion: 'dev',
  instances: [
    meta('a', 'CounterBloc', 'main'),
    meta('b', 'CounterBloc', 'side'),
    meta('c', 'TodoBloc', 'todos'),
  ],
  selectedId: null,
  history: [],
  log: [],
  churn: [],
};

vi.stubGlobal(
  'fetch',
  vi.fn(async () => Response.json({ version: '99.0.0' })),
);

let container: HTMLElement;
let root: Root;

const render = (state: ClientState) => {
  const client = {
    subscribe: () => () => {},
    getSnapshot: () => state,
    select: vi.fn(),
    clearLog: vi.fn(),
  };
  act(() => {
    root.render(<Panel client={client as unknown as DevToolsClient} />);
  });
  return client;
};

const click = (el: Element | null | undefined) =>
  act(() => {
    el?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });

const button = (text: string) =>
  [...container.querySelectorAll('button')].find((b) =>
    b.textContent?.includes(text),
  );

beforeEach(() => {
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe('Panel', () => {
  it('groups instances and filters by text', () => {
    render(base);
    expect(
      [...container.querySelectorAll('[data-row]')].map((r) =>
        r.textContent?.split(' · ').slice(0, -1).join(' · '),
      ),
    ).toEqual([
      'a · main · v1',
      'b · side · v1',
      'TOTodoBloc · c · todos · v1',
    ]);

    const header = container.querySelector('.group .row');
    expect(header?.textContent).toBe('COCounterBloc2');
    click(header);
    expect(container.querySelectorAll('[data-row]')).toHaveLength(1);
    click(header);

    const input = container.querySelector(
      'input[type=search]',
    ) as HTMLInputElement;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set?.call(input, 'side');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.querySelectorAll('[data-row]')).toHaveLength(1);
  });

  it('selects an instance through the client', () => {
    const client = render(base);
    click(button('todos'));
    expect(client.select).toHaveBeenCalledWith('c');
  });

  it('diffs a chosen history entry against the one before', () => {
    const entry = (version: number, count: number) => ({
      version,
      at: version,
      paths: ['count'],
      state: { count },
    });
    render({
      ...base,
      selectedId: 'a',
      history: [entry(0, 0), entry(1, 1), entry(2, 5)],
    });
    click(button('Changes'));
    expect(container.querySelector('.changes')?.textContent).toContain('count');
    expect(container.textContent).toContain('v1 → v2');

    click(button('History'));
    click(
      [...container.querySelectorAll('.history-drawer .row')].find((row) =>
        row.textContent?.startsWith('v1'),
      ),
    );
    click(button('Changes'));
    expect(container.textContent).toContain('v0 → v1');
    expect(container.textContent).toContain('Viewing v1');
  });

  it('does not report zero changes when the previous version is missing', () => {
    render({
      ...base,
      selectedId: 'a',
      history: [{ version: 3, at: 3, paths: 'all', state: { count: 1 } }],
    });
    click(container.querySelector('[aria-label="Changed properties only"]'));
    const body = container.querySelector('.insp-body');
    expect(body?.textContent).toContain('Previous version unavailable');
    expect(body?.textContent).not.toContain('Changed properties · 0');
    click(container.querySelector('[aria-label="Changed properties only"]'));
    expect(container.querySelector('.tree')?.textContent).toContain('count');
  });

  it('moves through instances with j and switches tabs with 2', () => {
    const client = render(base);
    const row = button('main') as HTMLElement;
    const key = (k: string) =>
      act(() => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent('keydown', { key: k, bubbles: true }),
        );
      });
    row.focus();

    key('j');
    expect(client.select).toHaveBeenLastCalledWith('b');

    key('2');
    expect(container.textContent).toContain('No events yet');
  });

  it('reports an evicted version instead of silently resuming live inspection', () => {
    const entry = (version: number) => ({
      version,
      at: version,
      paths: ['n'],
      state: { n: version },
    });
    render({ ...base, selectedId: 'a', history: [entry(0), entry(1)] });
    click(button('History'));
    click(container.querySelectorAll('.history-drawer .row')[1]);
    click(button('State'));
    render({ ...base, selectedId: 'a', history: [entry(60), entry(61)] });
    expect(container.textContent).toContain('v0 expired');
    expect(container.querySelector('.tree')).toBeNull();
    click(button('Back to latest'));
    expect(container.querySelector('.tree')?.textContent).toContain('61');
  });

  it('shows the version mismatch only', () => {
    render({ ...base, status: 'incompatible', agentProtocol: 9 });
    expect(container.textContent).toContain('protocol v9, this panel v1');
    expect(container.textContent).toContain('Update @blac/devtools-ui.');
    expect(container.querySelector('.seg')).toBeNull();
  });

  it('exposes full before and after values when previews are identical', () => {
    const history = [0, 1].map((version) => ({
      version,
      at: version,
      paths: ['text'],
      state: { text: 'a'.repeat(100) + version },
    }));
    render({ ...base, selectedId: 'a', history });
    click(button('Changes'));
    click(container.querySelector('.changes button'));
    expect(container.querySelector('.changes')?.textContent).toContain(
      history[0].state.text,
    );
    expect(container.querySelector('.changes')?.textContent).toContain(
      history[1].state.text,
    );
  });

  it('keeps React subscription links separate from registry ownership', () => {
    const status = { active: true, hydration: 'idle' as const };
    const owner = {
      ...base.instances[0],
      status: { ...status, refs: ['useBloc@1'] },
    };
    const dep = {
      ...base.instances[2],
      status: { ...status, refs: ['useBloc@1:dep'] },
    };
    render({ ...base, selectedId: 'a', instances: [owner, dep] });
    click(button('Deps'));
    expect(container.querySelector('.relations')?.textContent).toContain(
      'Tracks via React · 1',
    );
    render({
      ...base,
      selectedId: 'a',
      instances: [owner, { ...dep, status: { ...status, refs: [] } }],
    });
    expect(container.querySelector('.relations')?.textContent).toContain(
      'Tracks via React · 0',
    );
  });

  it('shows both a hydration race and a failure with the reported reason', () => {
    const status = {
      active: true,
      refs: [],
      hydration: 'error' as const,
      changedWhileHydrating: true,
      hydrationError: 'Bad cache',
    };
    render({ ...base, instances: [{ ...base.instances[0], status }] });
    click(button('Issues'));
    const issues = container.querySelector('.issues')?.textContent;
    expect(issues).toContain('Bad cache');
    expect(issues).toContain('Update during hydration');
  });

  it('warns which sides to update when versions differ', async () => {
    render({ ...base, agentVersion: '0.0.1' });
    expect(container.textContent).toContain(
      'Update @blac/devtools-connect in the app.',
    );
    expect(container.querySelector('.seg')).not.toBeNull();

    await act(async () => {});
    expect(container.textContent).toContain(
      'latest is v99.0.0. Update @blac/devtools-connect in the app and @blac/devtools-ui.',
    );
  });

  it('shows lifetime, owners and refs in the info view', () => {
    render({
      ...base,
      history: [{ version: 1, at: 0, paths: 'all', state: {}, bytes: 524288 }],
      instances: [
        {
          ...meta('a', 'SessionBloc', 'default'),
          keepAlive: true,
          isolated: false,
          status: {
            active: false,
            refs: [],
            hydration: 'idle',
          },
        },
        {
          ...meta('b', 'CounterBloc', 'main'),
          keepAlive: false,
          isolated: false,
          status: {
            active: true,
            refs: ['useBloc@useBloc-1', 'useBloc@useBloc-2:dep'],
            hydration: 'idle',
          },
        },
      ],
      selectedId: 'b',
    });
    expect(container.querySelector('.list-pane')?.textContent).toContain(
      'idle',
    );

    click(button('Info'));
    const info = container.querySelector('.info')?.textContent;
    expect(info).toContain('1 version loaded · 512 KiB');
    expect(info).toContain('shared');
    expect(info).toContain('2 refs');
    expect(info).toContain('useBloc@useBloc-1');
    expect(info).toContain('Components, via .track()');
  });

  it('flags classes with short-lived instances', () => {
    const now = Date.now();
    render({
      ...base,
      churn: [{ className: 'SearchBloc', at: now, count: 12 }],
    });
    expect(container.querySelector('.churn')?.textContent).toContain(
      '12 in 10s',
    );
  });
});
