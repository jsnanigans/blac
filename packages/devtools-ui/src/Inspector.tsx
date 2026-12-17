import { useMemo, useState } from 'react';
import type { ActivityBucket } from '@blac/devtools-connect/client';
import type {
  HistoryEntry,
  InstanceIdentity,
  InstanceMeta,
} from '@blac/devtools-connect/protocol';
import { compare, incomplete } from './diff';
import { ChangesView } from './ChangesView';
import { ago, clock, instanceCopy, instanceKey, keyLabel } from './format';
import { InfoView, lifetimeLabel } from './InfoView';
import { ConsumersView } from './ConsumersView';
import { DependenciesView, subscriptionLinks } from './DependenciesView';
import { History, type Drawer } from './History';
import { Tree, useTreeState } from './Tree';
import {
  ClassMark,
  CopyButton,
  Empty,
  Icon,
  Segmented,
  SkeletonRows,
} from './ui';

export type View = 'state' | 'changes' | 'consumers' | 'deps' | 'info';

const VIEWS: readonly View[] = [
  'state',
  'changes',
  'consumers',
  'deps',
  'info',
];

const VIEW_LABEL: Record<View, string> = {
  state: 'State',
  changes: 'Changes',
  consumers: 'Consumers',
  deps: 'Deps',
  info: 'Info',
};

interface Props {
  meta: InstanceMeta;
  instances: InstanceMeta[];
  consoleEnabled?: boolean;
  traceConsumers?: boolean;
  onRefresh?: () => void;
  onOpen: (target: InstanceIdentity) => void;
  history: HistoryEntry[];
  loadedBytes: number;
  onLoadEarlier?: () => void;
  oldestVersion?: number;
  changes: readonly ActivityBucket[];
  drawer: Drawer;
  onDrawer: (value: Drawer) => void;
  pickedVersion: number | null;
  onPick: (version: number | null) => void;
  view: View;
  onView: (view: View) => void;
  onBack: () => void;
  now: number;
}

const clip = (text: string) =>
  text.length > 80 ? `${text.slice(0, 80)}…` : text;

export function Inspector({
  meta,
  instances,
  consoleEnabled,
  traceConsumers,
  onRefresh,
  onOpen,
  history,
  loadedBytes,
  onLoadEarlier,
  oldestVersion,
  changes: changeTimes,
  pickedVersion,
  drawer,
  onDrawer,
  onPick,
  view,
  onView,
  onBack,
  now,
}: Props) {
  const pinned = pickedVersion !== null;
  const index = pinned
    ? history.findIndex((e) => e.version === pickedVersion)
    : history.length - 1;
  const entry = history[index];
  const [baseline, setBaseline] = useState<number | null>(null);
  const previous =
    baseline === null
      ? entry && history[index - 1]?.version === entry.version - 1
        ? history[index - 1]
        : undefined
      : history.find((e) => e.version === baseline);
  const { changes, limited, partial } = useMemo(
    () =>
      entry && previous
        ? compare(previous.state, entry.state)
        : {
            changes: [],
            limited: false,
            partial: entry ? incomplete(entry.state) : false,
          },
    [entry, previous],
  );
  const tree = useTreeState();
  const key = instanceKey(meta);
  const copy = instanceCopy(meta.id);
  const args = useMemo(() => JSON.stringify(meta.args), [meta.args]);
  const canLoad = (version: number) =>
    onLoadEarlier && oldestVersion !== undefined && version >= oldestVersion;
  const loadEarlier = (
    <button
      type="button"
      className="btn"
      data-variant="outline"
      onClick={onLoadEarlier}
    >
      Load earlier versions
    </button>
  );

  const missingComparison =
    !entry || previous ? null : canLoad(baseline ?? entry.version - 1) ? (
      <Empty title="Comparison needs an earlier version" hint={loadEarlier} />
    ) : (
      <Empty
        title={
          baseline !== null
            ? `Baseline v${baseline} expired`
            : entry.version === 0
              ? 'Initial state'
              : 'Previous version unavailable'
        }
        hint={
          baseline !== null
            ? 'Select another version to compare.'
            : entry.version === 0
              ? 'Choose a change to compare it with the initial state.'
              : `v${entry.version - 1} is no longer in recorded history.`
        }
      />
    );

  let body;
  if (view === 'deps') {
    body = (
      <DependenciesView
        status={meta.status}
        subscriptions={subscriptionLinks(meta, instances)}
        now={now}
        onOpen={onOpen}
        onRefresh={onRefresh}
      />
    );
  } else if (view === 'info') {
    body = (
      <InfoView
        meta={meta}
        loadedVersions={history.length}
        loadedBytes={loadedBytes}
        trackedBy={subscriptionLinks(meta, instances).trackedBy}
        changes={changeTimes}
        now={now}
        consoleEnabled={consoleEnabled}
        onDependencies={() => onView('deps')}
      />
    );
  } else if (pinned && !entry && history.length > 0) {
    body = canLoad(pickedVersion) ? (
      <Empty title={`v${pickedVersion} is not loaded`} hint={loadEarlier} />
    ) : (
      <Empty
        title={`v${pickedVersion} expired`}
        hint={`Available history runs from v${oldestVersion ?? history[0].version} to v${history[history.length - 1].version}. Choose another version or return to live state.`}
      />
    );
  } else if (!entry) {
    body = <SkeletonRows count={4} />;
  } else if (view === 'state') {
    body = (
      <Tree
        value={entry.state}
        changes={changes}
        limited={limited}
        partial={partial}
        previousVersion={previous?.version}
        missingComparison={missingComparison}
        state={tree}
      />
    );
  } else if (view === 'consumers') {
    body = (
      <ConsumersView
        entry={entry}
        enabled={traceConsumers}
        readers={meta.status?.consumers}
      />
    );
  } else {
    body = !previous ? (
      missingComparison
    ) : changes.length === 0 ? (
      <Empty
        title={partial ? 'No visible differences' : 'No differences'}
        hint={
          partial
            ? 'Some values were omitted, redacted or truncated.'
            : `v${entry.version} has the same recorded state as v${previous.version}.`
        }
      />
    ) : (
      <>
        <p className="caption num">
          v{previous.version} → v{entry.version}
          {limited && ` · First ${changes.length} differences shown`}
          {partial && ' · Incomplete snapshots'}
        </p>
        <ChangesView changes={changes} />
      </>
    );
  }

  return (
    <>
      <header className="insp-head">
        <div className="insp-title">
          <button
            type="button"
            className="icon-btn back"
            aria-label="Back to instances"
            onClick={onBack}
          >
            <Icon name="chevronLeft" size={16} />
          </button>
          <ClassMark className={meta.className} />
          <h2 title={meta.className}>{meta.className}</h2>
          <span className="key" title={meta.id}>
            {keyLabel(key)}
          </span>
          {copy && <span className="badge num">#{copy}</span>}
          <span className="actions">
            {entry && (
              <CopyButton
                label={`Copy state v${entry.version}`}
                text={() => JSON.stringify(entry.state, null, 2)}
              />
            )}
            {history.length > 0 && (
              <button
                type="button"
                className="icon-btn"
                aria-label="Download loaded history"
                title={`Download ${history.length} loaded versions`}
                onClick={() => download(meta, history)}
              >
                <Icon name="download" size={13} />
              </button>
            )}
          </span>
        </div>
        <div className="insp-meta" data-pinned={pinned ? '' : undefined}>
          {pinned && (
            <span
              role="status"
              aria-label={
                entry
                  ? `Viewing v${pickedVersion}`
                  : `Requested v${pickedVersion}`
              }
              className="badge num"
              data-tone="warn"
            >
              {entry ? 'Viewing' : 'Requested'} v{pickedVersion}
            </span>
          )}
          {pinned && <span className="num">Latest v{meta.version}</span>}
          {meta.keepAlive !== undefined && lifetimeLabel(meta) !== 'shared' && (
            <span className="badge" data-tone="info">
              {lifetimeLabel(meta)}
            </span>
          )}
          {meta.status && <StatusBadges meta={meta} />}
          <span className="created" title={clock(meta.createdAt)}>
            created {ago(meta.createdAt, now)}
          </span>
          {args !== undefined && (
            <span className="mono args" title={args}>
              · args {clip(args)}
            </span>
          )}
        </div>
        <div className="insp-bar">
          <Segmented
            label="Inspector view"
            options={VIEWS}
            value={view}
            onChange={onView}
            render={(v) => VIEW_LABEL[v]}
          />
        </div>
      </header>
      <div className="insp-body">
        {pinned && (view === 'info' || view === 'deps') && (
          <p className="caption">
            Showing live metadata. State and Changes remain pinned to v
            {pickedVersion}.
          </p>
        )}
        {view === 'changes' && history.length > 0 && (
          <label className="baseline">
            Compare against
            <select
              value={baseline ?? ''}
              onChange={(e) =>
                setBaseline(
                  e.target.value === '' ? null : Number(e.target.value),
                )
              }
            >
              <option value="">Previous version</option>
              {baseline !== null && !previous && (
                <option value={baseline}>
                  v{baseline} {canLoad(baseline) ? 'not loaded' : 'expired'}
                </option>
              )}
              {[...history].reverse().map((e) => (
                <option key={e.version} value={e.version}>
                  v{e.version} · {clock(e.at)}
                </option>
              ))}
            </select>
          </label>
        )}
        {body}
      </div>
      <History
        history={history}
        onLoadEarlier={onLoadEarlier}
        picked={pickedVersion}
        index={index}
        drawer={drawer}
        onDrawer={onDrawer}
        onPick={onPick}
        now={now}
      />
    </>
  );
}

/** Idle and hydration badges; nothing for the common active, unhydrated case. */
export function StatusBadges({ meta }: { meta: InstanceMeta }) {
  const status = meta.status;
  if (!status) return null;
  return (
    <>
      {!status.active && (
        <span
          className="badge"
          data-tone="warn"
          title={meta.keepAlive ? 'No owners; kept alive' : 'No owners'}
        >
          idle
        </span>
      )}
      {(status.hydration === 'hydrating' || status.hydration === 'error') && (
        <span
          className="badge"
          data-tone={status.hydration === 'error' ? 'danger' : 'info'}
          title={status.hydrationError}
        >
          {status.hydration === 'error' ? 'hydration failed' : 'hydrating'}
        </span>
      )}
    </>
  );
}

function download(meta: InstanceMeta, history: HistoryEntry[]) {
  const blob = new Blob([JSON.stringify({ meta, history }, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${meta.id.replace(/[^\w.-]+/g, '_')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
