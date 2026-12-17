import type { HistoryEntry } from '@blac/devtools-connect/protocol';
import { ago, clock, plural } from './format';
import { Icon } from './ui';

export interface VersionRange {
  from: number;
  to: number;
}
export type Drawer = boolean | VersionRange;

interface Props {
  history: HistoryEntry[];
  onLoadEarlier?: () => void;
  index: number;
  picked: number | null;
  onPick: (version: number | null) => void;
  drawer: Drawer;
  onDrawer: (value: Drawer) => void;
  now: number;
}

export function History({
  history,
  onLoadEarlier,
  index,
  picked,
  onPick,
  drawer,
  onDrawer,
  now,
}: Props) {
  const range = typeof drawer === 'object' ? drawer : undefined;
  const rows = range
    ? history.filter((e) => e.version >= range.from && e.version <= range.to)
    : history;
  const missing = range ? range.to - range.from + 1 - rows.length : 0;
  const last = history.length - 1;
  const live = picked === null;
  const version = picked ?? history[last]?.version;
  return (
    <>
      {drawer && (
        <div
          className="history-drawer"
          role="region"
          aria-label="Recorded history"
        >
          {range && (
            <div className="range-note">
              <span>
                v{range.from}–v{range.to}
                {missing > 0 &&
                  ` · ${missing} ${onLoadEarlier ? 'missing' : 'unavailable'}`}
              </span>
              <button
                type="button"
                className="btn"
                onClick={() => onDrawer(true)}
              >
                All versions
              </button>
            </div>
          )}
          {onLoadEarlier && (
            <button type="button" className="btn more" onClick={onLoadEarlier}>
              Load earlier versions
            </button>
          )}
          {!range && !onLoadEarlier && history[0]?.version > 0 && (
            <p className="caption">
              Earlier versions unavailable · recording starts at v
              {history[0].version}
            </p>
          )}
          <div data-list="select">
            {[...rows].reverse().map((e) => {
              const paths =
                e.version === 0
                  ? 'Initial state'
                  : e.paths === 'all'
                    ? 'Whole state'
                    : e.paths.map((p) => p || '(root)').join(', ');
              return (
                <button
                  type="button"
                  className="row"
                  data-row
                  key={e.version}
                  aria-pressed={version === e.version}
                  onClick={() => onPick(e.version)}
                >
                  <span className="num version-label">v{e.version}</span>
                  <span className="row-text">
                    <span className="mono" title={paths}>
                      {paths}
                    </span>
                  </span>
                  <span className="row-end" title={clock(e.at)}>
                    {ago(e.at, now)}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div className="version-bar">
        <button
          type="button"
          className="btn"
          aria-expanded={!!drawer}
          title={`History (H) · ${plural(history.length, 'version')}`}
          onClick={() => onDrawer(!drawer)}
        >
          <Icon name="history" />
          History
        </button>
        <button
          type="button"
          className="icon-btn"
          aria-label="Previous version"
          title="Previous version ([)"
          disabled={index <= 0}
          onClick={() => onPick(history[index - 1].version)}
        >
          <Icon name="chevronLeft" />
        </button>
        <input
          aria-label="Recorded version"
          type="range"
          min={0}
          max={Math.max(0, last)}
          value={Math.max(0, index)}
          disabled={last < 1 || index < 0}
          aria-valuetext={version === undefined ? 'Loading' : `v${version}`}
          onChange={(e) =>
            onPick(history[e.currentTarget.valueAsNumber].version)
          }
        />
        <button
          type="button"
          className="icon-btn"
          aria-label="Next version"
          title="Next version (])"
          disabled={index < 0 || index >= last}
          onClick={() => onPick(history[index + 1].version)}
        >
          <Icon name="chevronRight" />
        </button>
        {live ? (
          <span className="live-label num">
            <Icon name="dot" size={12} /> Live
            {version !== undefined && ` v${version}`}
          </span>
        ) : (
          <button
            type="button"
            className="btn"
            data-variant="outline"
            title="Back to latest (L)"
            onClick={() => onPick(null)}
          >
            Back to latest
          </button>
        )}
      </div>
    </>
  );
}
