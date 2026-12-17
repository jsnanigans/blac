import type { ReactNode } from 'react';
import type { ActivityBucket } from '@blac/devtools-connect/client';
import type {
  InstanceIdentity,
  InstanceMeta,
} from '@blac/devtools-connect/protocol';
import { ago, clock, histogram, plural, refKind, type RefKind } from './format';

const BINS = 30;
const BIN_MS = 2000;

const REF_GROUPS: ReadonlyArray<[RefKind, string]> = [
  ['component', 'Components'],
  ['dependency', 'Components, via .track()'],
  ['watch', 'watch()'],
  ['manual', 'Manual acquire'],
];

export const lifetimeLabel = (meta: InstanceMeta) =>
  meta.keepAlive ? 'keepAlive' : meta.isolated ? 'isolated' : 'shared';

const LIFETIME_HINT = {
  keepAlive: 'Never disposed automatically; stays alive without owners.',
  isolated: 'Each useBloc mount gets its own instance.',
  shared: 'Disposed when its last owner releases it.',
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  );
}

function Activity({
  times,
  now,
}: {
  times: readonly ActivityBucket[];
  now: number;
}) {
  const bins = histogram(times, now, BINS, BIN_MS);
  const max = Math.max(1, ...bins);
  const recent = bins.slice(-5).reduce((a, b) => a + b, 0);
  return (
    <span className="activity">
      <svg
        className="spark"
        viewBox={`0 0 ${BINS * 4} 16`}
        width={BINS * 4}
        height={16}
        role="img"
        aria-label={`${plural(
          bins.reduce((a, b) => a + b, 0),
          'version',
        )} observed over the last minute, grouped per 2s`}
      >
        {bins.map((count, i) => (
          <rect
            key={i}
            x={i * 4}
            y={16 - Math.max(1, (count / max) * 16)}
            width={3}
            height={Math.max(1, (count / max) * 16)}
            data-zero={count === 0 ? '' : undefined}
          />
        ))}
      </svg>
      <span className="num">{(recent / 10).toFixed(1)}/s</span>
    </span>
  );
}

/** Lifetime, ownership, hydration and activity of one instance. */
export function InfoView({
  meta,
  loadedVersions,
  loadedBytes,
  trackedBy,
  consoleEnabled,
  onDependencies,
  changes,
  now,
}: {
  meta: InstanceMeta;
  loadedVersions: number;
  loadedBytes: number;
  trackedBy: InstanceIdentity[];
  consoleEnabled?: boolean;
  onDependencies: () => void;
  changes: readonly ActivityBucket[];
  now: number;
}) {
  const { status } = meta;
  const lifetime = lifetimeLabel(meta);
  const refs = status?.refs ?? [];
  const names = new Map(
    status?.consumers?.map((reader) => [reader.id, reader.name]),
  );
  const owners = status?.relationships?.dependents ?? [];

  return (
    <div className="info">
      {status && (
        <div className="why">
          <p className="section-title">Why alive?</p>
          <p>
            {meta.keepAlive
              ? 'Kept alive by policy, even after the last release.'
              : status.active
                ? 'Owned by active references or other blocs.'
                : 'No active owners reported.'}
          </p>
          {owners.length > 0 && (
            <button className="btn" type="button" onClick={onDependencies}>
              Held by {owners.map((o) => o.className).join(', ')} →
            </button>
          )}
          {trackedBy.length > 0 && (
            <button className="btn" type="button" onClick={onDependencies}>
              Tracked via {trackedBy.map((o) => o.className).join(', ')} →
            </button>
          )}
        </div>
      )}
      <dl className="facts">
        {meta.args !== undefined && (
          <Fact label="Arguments">
            <span className="mono">{JSON.stringify(meta.args)}</span>
          </Fact>
        )}
        <Fact label="Lifetime">
          <span
            className="badge"
            data-tone={lifetime === 'shared' ? undefined : 'info'}
          >
            {lifetime}
          </span>{' '}
          <span className="muted">{LIFETIME_HINT[lifetime]}</span>
        </Fact>
        {status && (
          <Fact label="Owners">
            {status.active ? (
              plural(refs.length, 'ref')
            ) : (
              <>
                <span className="badge" data-tone="warn">
                  idle
                </span>{' '}
                <span className="muted">
                  {meta.keepAlive
                    ? 'No owners; kept alive.'
                    : 'Not acquired by anything.'}
                </span>
              </>
            )}
          </Fact>
        )}
        {status?.lastRelease && (
          <Fact label="Last release">
            <code>{status.lastRelease.id}</code> ·{' '}
            {ago(status.lastRelease.at, now)}
          </Fact>
        )}
        {status &&
          (status.hydration !== 'idle' || status.changedWhileHydrating) && (
            <Fact label="Hydration">
              <span
                className="badge"
                data-tone={
                  status.hydration === 'error'
                    ? 'danger'
                    : status.hydration === 'hydrating'
                      ? 'info'
                      : undefined
                }
              >
                {status.hydration}
              </span>
              {status.hydrationError && (
                <span className="mono"> {status.hydrationError}</span>
              )}
              {status.changedWhileHydrating && (
                <span className="muted">
                  {' '}
                  · changed while hydrating. Check local edits against restored
                  state.
                </span>
              )}
            </Fact>
          )}
        <Fact label="Created">
          <span className="num">{clock(meta.createdAt)}</span>{' '}
          <span className="muted">· {ago(meta.createdAt, now)}</span>
        </Fact>
        <Fact label="Updates">
          <span className="num">{meta.version}</span>
          {meta.version > 0 && (
            <span className="muted"> · last {ago(meta.updatedAt, now)}</span>
          )}
        </Fact>
        <Fact label="Activity">
          <Activity times={changes} now={now} />
        </Fact>
        <Fact label="History">
          {plural(loadedVersions, 'version')} loaded
          {loadedBytes > 0 &&
            ` · ${loadedBytes < 1024 ? `${loadedBytes} B` : `${Math.round(loadedBytes / 1024)} KiB`}`}
        </Fact>
        <Fact label="Console">
          <span className="muted">
            {consoleEnabled === undefined ? (
              'The agent does not report console access.'
            ) : consoleEnabled ? (
              <>
                The last selected live instance is <code>$bloc</code> in the
                page console.
              </>
            ) : (
              <>
                Enable <code>exposeToConsole</code> on the agent for unredacted
                access.
              </>
            )}
          </span>
        </Fact>
      </dl>

      {status && (
        <>
          <p className="caption">Refs · {refs.length}</p>
          {refs.length === 0 ? (
            <p className="muted">
              Nothing holds a ref
              {status.active ? '; owned by dependent blocs.' : '.'}
            </p>
          ) : (
            REF_GROUPS.map(([kind, label]) => {
              const ids = refs.filter((id) => refKind(id) === kind);
              if (ids.length === 0) return null;
              return (
                <div key={kind} className="card refs">
                  <p className="refs-head">
                    {label} <span className="num muted">{ids.length}</span>
                  </p>
                  {ids.map((id) => (
                    <p key={id} className="mono" title={id}>
                      {names.get(id) ?? id}
                    </p>
                  ))}
                </div>
              );
            })
          )}
        </>
      )}
    </div>
  );
}
