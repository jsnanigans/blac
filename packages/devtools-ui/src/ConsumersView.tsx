import { useState } from 'react';
import type {
  ConsumerInfo,
  ConsumerTrace,
  HistoryEntry,
} from '@blac/devtools-connect/protocol';
import { plural } from './format';
import { Empty, Icon, Notice } from './ui';

function interest(reader: ConsumerInfo) {
  if (reader.mode === 'select') return 'Manual selector';
  if (reader.paths === 'all' || reader.paths.includes('')) return 'Whole state';
  return reader.paths.join(', ') || 'No state reads';
}

const results = {
  notified: 'Notified',
  skipped: 'Selector unchanged',
  unaffected: 'Unaffected',
  unknown: 'Unconfirmed',
};

function reason(trace: ConsumerTrace) {
  if (trace.outcome === 'skipped') return 'The selected values were unchanged.';
  if (trace.outcome === 'unknown')
    return 'No notification recorded for this reader.';
  if (trace.outcome === 'unaffected') return 'No tracked path matched.';
  if (trace.mode === 'select') return 'The selected values changed.';
  if (trace.matched.length)
    return (
      'Matched ' + trace.matched.map((path) => path || '(root)').join(', ')
    );
  return 'Received a state notification.';
}

function Readers({ items }: { items: (ConsumerTrace | ConsumerInfo)[] }) {
  const [limit, setLimit] = useState(50);
  if (!items.length) return null;
  return (
    <div className="card">
      {items.slice(0, limit).map((reader) => {
        const trace = 'outcome' in reader ? reader : undefined;
        const mode = reader.mode === 'dependency' ? '.track()' : reader.mode;
        return (
          <div className="reader" key={reader.id}>
            <div className="reader-title">
              <strong title={reader.id}>{reader.name || reader.id}</strong>
              <span
                className="badge"
                data-tone={trace?.outcome === 'notified' ? 'info' : undefined}
              >
                {trace ? results[trace.outcome] : mode}
              </span>
            </div>
            {trace && <p>{reason(trace)}</p>}
            <p className="mono">
              {trace && reader.mode === 'dependency' && '.track() · '}
              {interest(reader)}
            </p>
            {!trace && (
              <p className="muted num">
                {plural(reader.notifications, 'notification')} ·{' '}
                {plural(reader.commits, 'layout commit')}
              </p>
            )}
          </div>
        );
      })}
      {items.length > limit && (
        <button
          className="btn more"
          type="button"
          onClick={() => setLimit(limit + 50)}
        >
          Show more readers
        </button>
      )}
    </div>
  );
}

export function ConsumersView({
  enabled,
  entry,
  readers = [],
}: {
  enabled?: boolean;
  entry?: HistoryEntry;
  readers?: ConsumerInfo[];
}) {
  const [filter, setFilter] = useState('');
  const [showAll, setShowAll] = useState(false);
  if (!enabled)
    return (
      <Notice tone="info" title="Consumer tracing is off">
        {enabled === undefined ? (
          'Update the app’s DevTools agent to inspect React subscriptions.'
        ) : (
          <>
            Enable <code>traceConsumers: true</code> on the development agent
            before mounting the app.
          </>
        )}
      </Notice>
    );
  const records = entry?.consumers;
  const query = filter.trim().toLowerCase();
  const matches = (reader: ConsumerInfo) =>
    !query ||
    [reader.name, reader.id, interest(reader)].some((t) =>
      t?.toLowerCase().includes(query),
    );
  const live = readers.filter(matches);
  const traces = records?.filter(matches) ?? [];
  const notified = traces.filter((r) => r.outcome === 'notified').length;
  const unaffected = traces.filter((r) => r.outcome === 'unaffected').length;
  const fold = !query && unaffected > 3;
  const sorted = traces
    .filter((reader) => !fold || showAll || reader.outcome !== 'unaffected')
    .sort(
      (a, b) =>
        Number(b.outcome === 'notified') - Number(a.outcome === 'notified'),
    );
  return (
    <div className="consumers">
      {(filter || readers.length > 5 || traces.length > 5) && (
        <label className="search">
          <Icon name="search" size={13} />
          <input
            type="search"
            aria-label="Filter consumers"
            placeholder="Reader name or path"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && filter) {
                e.stopPropagation();
                setFilter('');
              }
            }}
          />
        </label>
      )}
      {query && !traces.length && !live.length ? (
        <Empty
          title="No matching readers"
          hint="Try another component or state path."
        />
      ) : (
        <>
          {records && entry ? (
            <>
              <p className="section-title">
                v{entry.version} · {notified} of {traces.length} notified
                {query && ' in filter'}
              </p>
              <Readers items={sorted} />
              {fold && (
                <button
                  className="btn"
                  type="button"
                  aria-expanded={showAll}
                  onClick={() => setShowAll(!showAll)}
                >
                  {showAll ? 'Hide' : 'Show'} {unaffected} unaffected readers
                </button>
              )}
            </>
          ) : (
            <p className="muted">
              No notification trace for{' '}
              {entry ? 'v' + entry.version : 'this version'}. Select an instance
              before changing state to record its next update.
            </p>
          )}
          <p className="section-title">Live subscriptions · {live.length}</p>
          {live.length ? (
            <>
              <p className="caption">
                Layout commits include parent updates and StrictMode replays. A
                notification alone does not confirm a commit.
              </p>
              <Readers items={live} />
            </>
          ) : (
            !query && (
              <Empty
                title="No traced readers"
                hint="Use matching development bindings and mount a component that calls useBloc."
              />
            )
          )}
        </>
      )}
    </div>
  );
}
