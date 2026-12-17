import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type {
  ClientStatus,
  ClientState,
  DevToolsClient,
  LogEntry,
} from '@blac/devtools-connect/client';
import { PROTOCOL_VERSION } from '@blac/devtools-connect/protocol';
import { Inspector, type View } from './Inspector';
import { InstanceList } from './InstanceList';
import { Timeline } from './Timeline';
import { Preferences, readSize } from './Preferences';
import { Issues, historyIssues, issuesFor } from './Issues';
import type { Drawer, VersionRange } from './History';
import { CSS } from './styles';
import {
  fetchLatestVersion,
  outdatedSides,
  UI_VERSION,
  type Side,
} from './versions';
import {
  Empty,
  Icon,
  Kbd,
  Notice,
  ResizeHandle,
  Segmented,
  useNow,
  useStoredWidth,
  type IconName,
  type Tone,
} from './ui';

export type Theme = 'auto' | 'light' | 'dark';

export interface PanelProps {
  client: DevToolsClient;
  theme?: Theme;
  /** What to tell users to update when this panel is the older side. */
  panelName?: string;
}

/** Window controls and drag handling the overlay adds to the header. */
export interface Chrome {
  actions?: ReactNode;
  headProps?: HTMLAttributes<HTMLElement>;
}

type Tab = 'instances' | 'log' | 'issues';

const TABS: readonly Tab[] = ['instances', 'log', 'issues'];
const LIST_BOUNDS = { initial: 240, min: 180, max: 520 };

const STATUS: Record<
  ClientStatus,
  { tone: Tone; icon: IconName; label: string }
> = {
  connected: { tone: 'success', icon: 'dot', label: 'Connected' },
  connecting: { tone: 'warn', icon: 'loader', label: 'Waiting for the app' },
  incompatible: { tone: 'danger', icon: 'disposed', label: 'Incompatible' },
  closed: { tone: 'danger', icon: 'disposed', label: 'Disconnected' },
};

export function Shell({
  theme,
  status,
  center,
  chrome,
  codeSize,
  children,
  onKeyDown,
}: {
  theme: Theme;
  status?: ClientStatus;
  center?: ReactNode;
  chrome?: Chrome;
  codeSize?: number;
  children?: ReactNode;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const shown = status && STATUS[status];
  return (
    <div
      className="bd"
      data-theme={theme}
      onKeyDown={onKeyDown}
      style={
        codeSize
          ? ({ '--code-size': `${codeSize}px` } as CSSProperties)
          : undefined
      }
    >
      <style>{CSS}</style>
      <header
        className="head"
        data-drag={chrome?.headProps ? '' : undefined}
        {...chrome?.headProps}
      >
        <span className="brand">BlaC</span>
        {center}
        <span className="spacer" />
        {shown && (
          <span
            className="status"
            role="status"
            aria-label={shown.label}
            data-tone={shown.tone}
            title={shown.label}
          >
            <Icon
              name={shown.icon}
              size={14}
              className={status === 'connecting' ? 'spin' : undefined}
            />
            {status !== 'connected' && (
              <span className="label">{shown.label}</span>
            )}
          </span>
        )}
        {chrome?.actions}
      </header>
      {children}
    </div>
  );
}

type HostProps = PanelProps & { chrome?: Chrome };

export function Panel(props: HostProps) {
  const { client } = props;
  const state = useSyncExternalStore(client.subscribe, client.getSnapshot);
  return <SessionPanel key={state.session} {...props} state={state} />;
}

function SessionPanel({
  client,
  state,
  theme = 'auto',
  panelName = '@blac/devtools-ui',
  chrome,
}: HostProps & { state: ClientState }) {
  const now = useNow();
  const [activeTab, setActiveTab] = useState<Tab>('instances');
  const [settings, setSettings] = useState(false);
  const [size, setSize] = useState(readSize);
  const tab = settings ? 'settings' : activeTab;
  const setTab = (next: Tab) => {
    setSettings(false);
    setActiveTab(next);
  };
  const [view, setView] = useState<View>('state');
  const [drawer, setDrawer] = useState<Drawer>(false);
  const inspector = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const previousRow = useRef<HTMLElement | null>(null);
  const returning = useRef(false);
  const [pick, setPick] = useState<{ id: string; version: number | null }>();
  const [listWidth, setListWidth] = useStoredWidth(
    'blac-devtools-list-width',
    LIST_BOUNDS,
  );
  const { status, selectedId, history, unavailable } = state;
  const current = state.instances.find((meta) => meta.id === selectedId);
  const selected = unavailable ? undefined : current;
  const pressure = useMemo(() => historyIssues(history), [history]);
  const issues = useMemo(
    () => issuesFor(state, now, pressure),
    [state, now, pressure],
  );
  const { supportsRelationships } = state;
  useEffect(() => {
    if (
      tab === 'instances' &&
      selected?.id &&
      supportsRelationships &&
      (view === 'info' || view === 'deps')
    )
      client.refreshRelationships();
  }, [
    tab,
    view,
    client,
    supportsRelationships,
    selected?.generation,
    selected?.id,
    selected?.status?.lastInjection?.at,
    selected?.status?.lastRelease?.at,
    state.instances.length,
  ]);
  const pickedVersion = pick?.id === selectedId ? pick.version : null;
  useLayoutEffect(() => {
    if (tab !== 'instances' || !list.current) return;
    if (!selectedId && returning.current) {
      returning.current = false;
      const row = previousRow.current;
      const fallback =
        list.current.querySelector<HTMLElement>('[data-row]') ??
        list.current.querySelector<HTMLElement>('[data-filter]');
      (row?.isConnected ? row : fallback)?.focus();
    } else if (
      selectedId &&
      !list.current.offsetWidth &&
      inspector.current?.offsetWidth
    ) {
      inspector.current.focus();
    }
  }, [selectedId, tab]);
  const select = useCallback(
    (id: string | null) => {
      if (id) {
        const row =
          list.current?.querySelector<HTMLElement>('[data-row]:focus');
        if (row) previousRow.current = row;
      }
      returning.current = id === null;
      client.select(id);
      setPick(undefined);
      setDrawer(false);
    },
    [client],
  );

  const pickVersion = (version: number | null) => {
    if (!selected) return;
    client.select(selected.id, version === null ? undefined : selected);
    setPick({ id: selected.id, version });
  };

  const openLogEntry = (entry: LogEntry, range?: VersionRange) => {
    const version = entry.version ?? 0;
    client.select(entry.id, entry);
    setPick({ id: entry.id, version });
    setView(entry.kind === 'changed' ? 'changes' : 'state');
    setDrawer(range ?? false);
    setTab('instances');
    requestAnimationFrame(() => inspector.current?.focus());
  };

  const stepVersion = (by: number) => {
    if (history.length === 0) return;
    const current = history.findIndex((e) => e.version === pickedVersion);
    const index =
      current >= 0 ? current : pickedVersion === null ? history.length - 1 : -1;
    const next = Math.min(history.length - 1, Math.max(0, index + by));
    if (index !== next) pickVersion(history[next].version);
  };

  const moveInList = (e: KeyboardEvent<HTMLDivElement>, by: number) => {
    const target = e.target as HTMLElement;
    const list = target.closest<HTMLElement>('[data-list]');
    if (!list) return;
    e.preventDefault();
    const rows = [...list.querySelectorAll<HTMLElement>('[data-row]')];
    const from =
      target.closest<HTMLElement>('[data-row]') ??
      list.querySelector<HTMLElement>('[data-row][aria-pressed="true"]');
    const index = from ? rows.indexOf(from) : -1;
    const next = rows[Math.min(rows.length - 1, Math.max(0, index + by))];
    if (!next || next === from) return;
    next.focus();
    if (list.dataset.list === 'select') next.click();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const target = e.target as HTMLElement;
    if (e.key === 'Escape') {
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT') {
        const destination =
          target.closest<HTMLElement>('[aria-label="Inspector"]') ??
          target.closest('.pane')?.querySelector<HTMLElement>('[data-row]') ??
          e.currentTarget.querySelector<HTMLElement>(
            '.head .seg [aria-pressed=true]',
          );
        destination?.focus();
      } else if (settings) setSettings(false);
      else if (tab !== 'instances') {
        e.currentTarget
          .querySelector<HTMLElement>('.head .seg button')
          ?.focus();
        setTab('instances');
      } else if (drawer) {
        inspector.current
          ?.querySelector<HTMLElement>('.version-bar button')
          ?.focus();
        setDrawer(false);
      } else if (pickedVersion !== null && selected) pickVersion(null);
      else if (selectedId) select(null);
      return;
    }
    if (target.tagName === 'INPUT' || target.tagName === 'SELECT') return;
    const inspecting = tab === 'instances' && !!selected;
    switch (e.key) {
      case '?':
        e.currentTarget
          .querySelector<HTMLElement>(
            '.head [aria-label="Settings and shortcuts"]',
          )
          ?.focus();
        setSettings(!settings);
        break;
      case '/': {
        e.preventDefault();
        const filter = e.currentTarget.querySelector<HTMLElement>(
          tab === 'log'
            ? '.timeline [data-filter]'
            : '.list-pane [data-filter]',
        );
        if (filter?.offsetWidth) filter.focus();
        else if (inspecting) {
          setView('state');
          requestAnimationFrame(() =>
            inspector.current
              ?.querySelector<HTMLInputElement>('input[type=search]')
              ?.focus(),
          );
        }
        break;
      }
      case '1':
      case '2':
      case '3': {
        const index = Number(e.key) - 1;
        const tabs =
          e.currentTarget.querySelectorAll<HTMLElement>('.head .seg button');
        tabs[index]?.focus();
        setTab(TABS[index]);
        break;
      }
      case 'j':
      case 'ArrowDown':
        moveInList(e, 1);
        break;
      case 'k':
      case 'ArrowUp':
        moveInList(e, -1);
        break;
      case 's':
      case 'c':
      case 'i':
      case 'u':
      case 'd':
        if (inspecting) {
          setView(
            (
              {
                s: 'state',
                c: 'changes',
                i: 'info',
                u: 'consumers',
                d: 'deps',
              } as const
            )[e.key],
          );
        }
        break;
      case 'h':
        if (inspecting) setDrawer(!drawer);
        break;
      case '[':
        if (inspecting) stepVersion(-1);
        break;
      case ']':
        if (inspecting) stepVersion(1);
        break;
      case 'l':
        if (inspecting) pickVersion(null);
        break;
    }
  };

  const tabs = status === 'connected' && (
    <Segmented
      label="View"
      options={TABS}
      value={activeTab}
      onChange={setTab}
      render={(name) => (
        <>
          {name === 'instances'
            ? 'Instances'
            : name === 'log'
              ? 'Timeline'
              : 'Issues'}
          <span
            className="num"
            data-alert={name === 'issues' && issues.length > 0 ? '' : undefined}
          >
            {name === 'instances'
              ? state.instances.length
              : name === 'log'
                ? state.log.length
                : issues.length}
          </span>
        </>
      )}
    />
  );

  const { agentVersion } = state;
  const mismatch = outdatedSides(agentVersion, UI_VERSION).length > 0;
  const [latest, setLatest] = useState<string>();
  useEffect(() => {
    if (mismatch) void fetchLatestVersion().then(setLatest);
  }, [mismatch]);
  const outdated = outdatedSides(agentVersion, UI_VERSION, latest);

  const names: Record<Side, ReactNode> = {
    agent: (
      <>
        <code>@blac/devtools-connect</code> in the app
      </>
    ),
    panel: panelName,
  };
  const update = (sides: Side[]) => (
    <>
      The app runs <code>@blac/devtools-connect</code>{' '}
      {agentVersion ? `v${agentVersion}` : 'of unknown version'}, this panel v
      {UI_VERSION}
      {latest && `, latest is v${latest}`}. Update {names[sides[0]]}
      {sides[1] && <> and {names[sides[1]]}</>}.
    </>
  );

  let body;
  if (status === 'incompatible') {
    const sides: Side[] =
      agentVersion && outdated.length > 0
        ? outdated
        : [(state.agentProtocol ?? 0) < PROTOCOL_VERSION ? 'agent' : 'panel'];
    body = (
      <Notice tone="danger" title="Version mismatch">
        The app's agent speaks protocol v{state.agentProtocol}, this panel v
        {PROTOCOL_VERSION}. {update(sides)}
      </Notice>
    );
  } else if (status !== 'connected') {
    body =
      status === 'closed' ? (
        <Notice tone="danger" title="Disconnected">
          Reopen the devtools to connect again.
        </Notice>
      ) : (
        <Notice tone="info" title="Waiting for a BlaC app">
          Install <code>createDevToolsAgent()</code> in the page, then reload
          it.
        </Notice>
      );
  } else {
    body = (
      <>
        {settings && <Preferences state={state} size={size} onSize={setSize} />}
        {tab === 'issues' && (
          <Issues
            items={issues}
            onOpen={(target, destination) => {
              select(target.id);
              setView(destination);
              setTab('instances');
              requestAnimationFrame(() => inspector.current?.focus());
            }}
          />
        )}
        <Timeline
          active={tab === 'log'}
          log={state.log}
          gapAfter={state.gapAfter}
          now={now}
          onOpen={openLogEntry}
          onClear={() => client.clearLog()}
        />
        <div
          className="split"
          hidden={tab !== 'instances'}
          data-selected={selected || unavailable ? '' : undefined}
        >
          <div
            className="pane list-pane"
            ref={list}
            style={{ width: listWidth }}
          >
            <InstanceList
              instances={state.instances}
              churn={state.churn}
              now={now}
              selectedId={selected?.id ?? null}
              onSelect={select}
            />
          </div>
          <ResizeHandle
            label="Resize instance list"
            width={listWidth}
            onWidth={setListWidth}
            bounds={LIST_BOUNDS}
          />
          <div
            className="pane main-pane"
            ref={inspector}
            tabIndex={-1}
            aria-label="Inspector"
            role="region"
          >
            {unavailable ? (
              <Empty
                title={`${unavailable.className} is no longer available`}
                hint={
                  <>
                    This lifetime ended. Its snapshots were released.
                    <br />
                    <button
                      className="btn"
                      type="button"
                      onClick={() => select(null)}
                    >
                      Back to instances
                    </button>
                    {current && (
                      <button
                        className="btn"
                        data-variant="outline"
                        type="button"
                        onClick={() => select(current.id)}
                      >
                        Inspect replacement
                      </button>
                    )}
                  </>
                }
              />
            ) : selected ? (
              <Inspector
                key={selected.generation ?? selected.id}
                meta={selected}
                instances={state.instances}
                consoleEnabled={state.consoleEnabled}
                traceConsumers={state.traceConsumers}
                onRefresh={
                  supportsRelationships
                    ? () => client.refreshRelationships()
                    : undefined
                }
                onOpen={(target) => {
                  const live = state.instances.find(
                    (i) =>
                      i.id === target.id && i.generation === target.generation,
                  );
                  if (live) select(live.id);
                  else client.refreshRelationships();
                }}
                history={history}
                loadedBytes={pressure.size}
                oldestVersion={state.oldestVersion}
                onLoadEarlier={
                  state.canLoadEarlier ? () => client.loadEarlier() : undefined
                }
                changes={selected.activity ?? []}
                pickedVersion={pickedVersion}
                drawer={drawer}
                onDrawer={setDrawer}
                onPick={pickVersion}
                view={view}
                onView={setView}
                onBack={() => select(null)}
                now={now}
              />
            ) : (
              <Empty
                title="Nothing selected"
                hint={
                  <>
                    Pick an instance to see its state, changes and owners. Use{' '}
                    <Kbd>j</Kbd>
                    <Kbd>k</Kbd> to move and <Kbd>/</Kbd> to filter.
                  </>
                }
              />
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <Shell
      theme={theme}
      status={status}
      codeSize={size}
      center={tabs}
      chrome={{
        ...chrome,
        actions: (
          <>
            {status === 'connected' && (
              <button
                className="icon-btn"
                type="button"
                aria-pressed={settings}
                aria-label="Settings and shortcuts"
                title="Settings and shortcuts (?)"
                onClick={() => setSettings(!settings)}
              >
                <Icon name="settings" />
              </button>
            )}
            {chrome?.actions}
          </>
        ),
      }}
      onKeyDown={onKeyDown}
    >
      {status === 'connected' && outdated.length > 0 && (
        <Notice tone="warn" title="Version mismatch">
          {update(outdated)}
        </Notice>
      )}
      {body}
    </Shell>
  );
}
