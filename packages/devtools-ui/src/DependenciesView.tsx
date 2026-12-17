import type {
  InstanceIdentity,
  InstanceMeta,
  InstanceStatus,
} from '@blac/devtools-connect/protocol';
import { ago, instanceKey, keyLabel, plural, refKind } from './format';
import { ClassMark, Icon, Notice } from './ui';

export function subscriptionLinks(
  selected: InstanceMeta,
  instances: InstanceMeta[],
) {
  const refs = new Set(selected.status?.refs);
  const tracks: InstanceIdentity[] = [];
  const trackedBy: InstanceIdentity[] = [];
  for (const other of instances) {
    if (other.id === selected.id || !other.status) continue;
    if (
      other.status.refs.some(
        (id) => refKind(id) === 'dependency' && refs.has(id.slice(0, -4)),
      )
    )
      tracks.push(other);
    if (
      other.status.refs.some(
        (id) => refKind(id) === 'component' && refs.has(id + ':dep'),
      )
    )
      trackedBy.push(other);
  }
  return { tracks, trackedBy };
}

export function DependenciesView({
  status,
  subscriptions,
  now,
  onOpen,
  onRefresh,
}: {
  status?: InstanceStatus;
  subscriptions: ReturnType<typeof subscriptionLinks>;
  now: number;
  onOpen: (target: InstanceIdentity) => void;
  onRefresh?: () => void;
}) {
  const links = status?.relationships;
  const injection = status?.lastInjection;
  const group = (title: string, items: InstanceIdentity[]) => (
    <>
      <p className="section-title">
        {title} · {items.length}
      </p>
      {items.length > 0 && (
        <div className="card">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              className="row"
              onClick={() => onOpen(item)}
            >
              <ClassMark className={item.className} />
              <span className="row-text">
                <span className="row-primary">
                  {item.className}{' '}
                  <span className="muted">· {keyLabel(instanceKey(item))}</span>
                </span>
              </span>
              <Icon name="chevronRight" />
            </button>
          ))}
        </div>
      )}
    </>
  );
  return (
    <div className="relations">
      {group('Tracks via React', subscriptions.tracks)}
      {group('Tracked via', subscriptions.trackedBy)}
      <p className="muted">
        These links follow current <code>.track()</code> subscriptions from
        components.
      </p>
      {!onRefresh ? (
        <Notice tone="info" title="Registry details unavailable">
          Update the app’s DevTools agent to inspect resolved dependencies.
        </Notice>
      ) : (
        <>
          <div className="reader-title">
            <span className="muted">Current registry snapshot</span>
            <button
              type="button"
              className="btn"
              data-variant="outline"
              onClick={onRefresh}
            >
              Refresh
            </button>
          </div>
          {links && (
            <>
              {group('Depends on', links.dependencies)}
              {group('Held by', links.dependents)}
              <p className="muted">
                Resolved <code>depend()</code> links can keep an instance alive
                without a React subscription.
              </p>
              <p className="section-title">
                Injected dependencies · {plural(links.injected.length, 'key')}
              </p>
              <p className="mono">
                {links.injected.join(', ') || 'No keys supplied'}
              </p>
              {injection && (
                <p className="muted">
                  Last change · {injection.keys.join(', ')} ·{' '}
                  {ago(injection.at, now)}
                </p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
