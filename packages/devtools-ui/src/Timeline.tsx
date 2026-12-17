import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LogEntry } from '@blac/devtools-connect/client';
import {
  ago,
  clock,
  instanceKey,
  keyLabel,
  logRows,
  type LogRow,
} from './format';
import { ClassMark, Empty, Icon, Kbd, Segmented } from './ui';
import type { VersionRange } from './History';

interface Props {
  active: boolean;
  now: number;
  gapAfter?: number;
  log: LogEntry[];
  onOpen: (entry: LogEntry, range?: VersionRange) => void;
  onClear: () => void;
}

type Kind = 'all' | 'lifecycle' | 'changes';

const KINDS: readonly Kind[] = ['all', 'lifecycle', 'changes'];
const KIND_LABEL: Record<Kind, string> = {
  all: 'All',
  lifecycle: 'Lifecycle',
  changes: 'Changes',
};
const PAGE = 100;

function meta({ entry, count, first }: LogRow): string {
  if (entry.kind === 'created')
    return entry.existing
      ? `present on connect · v${entry.version}`
      : 'created';
  if (entry.kind === 'disposed') return 'disposed';
  const paths =
    entry.paths === 'all' ? 'whole state' : (entry.paths ?? []).join(', ');
  if (count === 1) return `v${entry.version} · ${paths}`;
  const ms = entry.at - first;
  const duration = ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)}s`;
  return `v${(entry.version ?? count) - count + 1}–v${entry.version} · ${count} versions in ${duration}`;
}

export function Timeline({
  active,
  log,
  now,
  gapAfter,
  onOpen,
  onClear,
}: Props) {
  const [filter, setFilter] = useState('');
  const [kind, setKind] = useState<Kind>('all');
  const [limit, setLimit] = useState(PAGE);
  const [paused, setPaused] = useState<{
    log: LogEntry[];
    last: number;
    now: number;
  }>();
  const scroll = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  const selected = useRef<number | null>(null);
  const displayed = paused?.log ?? log;
  const last = log[log.length - 1]?.key ?? 0;
  const pending = paused ? last - paused.last : 0;
  const gap =
    gapAfter === undefined
      ? undefined
      : displayed.find((e) => e.key === gapAfter);
  const query = filter.trim().toLowerCase();

  useLayoutEffect(() => {
    const node = scroll.current;
    if (!active || !node) return;
    node.scrollTop = position.current;
    if (selected.current !== null) {
      node
        .querySelector<HTMLElement>(`[data-event="${selected.current}"]`)
        ?.focus({ preventScroll: true });
    }
  }, [active]);

  const rows = useMemo(
    () =>
      !active
        ? []
        : logRows(
            displayed.filter(
              (e) =>
                (kind === 'all' ||
                  (kind === 'changes') === (e.kind === 'changed')) &&
                (!query ||
                  [
                    e.className,
                    e.name,
                    e.id,
                    ...(Array.isArray(e.paths) ? e.paths : []),
                  ].some((text) => text.toLowerCase().includes(query))),
            ),
            gapAfter,
          ),
    [active, displayed, kind, query, gapAfter],
  );

  if (!active) return null;
  const open = (entry: LogEntry, range?: VersionRange) => {
    selected.current = entry.key;
    onOpen(entry, range);
  };
  return (
    <div className="pane main-pane timeline">
      <div className="toolbar">
        <label className="search">
          <Icon name="search" size={13} />
          <input
            type="search"
            placeholder="Class, key or path"
            aria-label="Filter timeline"
            data-filter
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && filter) {
                e.stopPropagation();
                setFilter('');
              }
            }}
          />
          <Kbd>/</Kbd>
        </label>
        <Segmented
          label="Event kind"
          options={KINDS}
          value={kind}
          onChange={setKind}
          render={(k) => KIND_LABEL[k]}
        />
        <button
          type="button"
          className="btn"
          data-variant="outline"
          aria-pressed={!!paused}
          disabled={!paused && log.length === 0}
          title="Pause the timeline display. Recording continues."
          onClick={() => setPaused(paused ? undefined : { log, now, last })}
        >
          <Icon name={paused ? 'play' : 'pause'} size={12} />
          {paused ? 'Resume' : 'Pause'}
        </button>
        <button
          type="button"
          className="icon-btn"
          title="Clear timeline"
          aria-label="Clear timeline"
          onClick={onClear}
          disabled={!!paused || log.length === 0}
        >
          <Icon name="clear" />
        </button>
      </div>
      {paused && (
        <p className="timeline-note" role="status">
          Display paused · {pending} new {pending === 1 ? 'event' : 'events'}
          {pending > log.length ? ' · Older events have expired' : ''}
        </p>
      )}
      {gapAfter !== undefined && (gap || !displayed.length) && (
        <p className="timeline-note" role="status">
          Resynchronized · Some events may be missing
          {gap ? ` after ${clock(gap.at)}` : ''}.
        </p>
      )}
      <div
        className="scroll"
        ref={scroll}
        onScroll={(e) => {
          position.current = e.currentTarget.scrollTop;
        }}
      >
        {rows.length === 0 ? (
          <Empty
            title={displayed.length === 0 ? 'No events yet' : 'No events match'}
            hint={
              displayed.length === 0
                ? 'Lifecycle events and state changes appear here as the app runs.'
                : 'Try another filter or event kind.'
            }
          />
        ) : (
          <div className="card" data-list>
            {rows.slice(0, limit).map((row) => {
              const { entry } = row;
              const { version } = entry;
              const key = instanceKey(entry);
              return (
                <div className="line" key={entry.key}>
                  <button
                    type="button"
                    className="row"
                    data-row
                    data-event={entry.key}
                    aria-pressed={entry.key === selected.current}
                    data-disposed={entry.kind === 'disposed' ? '' : undefined}
                    title="Open in inspector"
                    onClick={() => open(entry)}
                  >
                    <span className="row-icon" data-kind={entry.kind}>
                      <Icon
                        name={entry.kind === 'changed' ? 'dot' : entry.kind}
                        size={14}
                      />
                    </span>
                    <ClassMark className={entry.className} />
                    <span className="row-text">
                      <span className="row-primary">
                        {entry.className}
                        <span className="muted"> · {keyLabel(key)}</span>
                      </span>
                      <span className="row-meta mono" title={meta(row)}>
                        {meta(row)}
                      </span>
                    </span>
                    <span className="row-end" title={clock(entry.at)}>
                      {ago(entry.at, paused?.now ?? now)}
                    </span>
                  </button>
                  {row.count > 1 && version !== undefined && (
                    <button
                      type="button"
                      className="btn burst"
                      title="Browse recorded versions"
                      onClick={() =>
                        open(entry, {
                          from: version - row.count + 1,
                          to: version,
                        })
                      }
                    >
                      Versions <Icon name="chevronRight" size={12} />
                    </button>
                  )}
                </div>
              );
            })}
            {rows.length > limit && (
              <button
                className="btn more"
                type="button"
                onClick={() => setLimit(limit + PAGE)}
              >
                Show more · {rows.length - limit} remaining
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
