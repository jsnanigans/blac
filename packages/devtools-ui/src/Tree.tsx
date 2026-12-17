import { useMemo, useState, type ReactNode } from 'react';
import type { Wire } from '@blac/devtools-connect/protocol';
import { childPath, type Change } from './diff';
import { children, scalar, summary } from './format';
import { CopyButton, Empty, Icon } from './ui';

const PAGE = 150;

interface Row {
  label: string;
  path: string;
  depth: number;
  value: Wire | undefined;
  open?: boolean;
  mark?: Change['kind'];
  inside?: boolean;
}

interface Expansion {
  depth: number;
  overrides: Map<string, boolean>;
}

export function useTreeState() {
  const [query, setQuery] = useState('');
  const [changed, setChanged] = useState(false);
  const [pins, setPins] = useState<Set<string>>(() => new Set());
  const [limit, setLimit] = useState(PAGE);
  const [expansion, setExpansion] = useState<Expansion>({
    depth: 1,
    overrides: new Map(),
  });
  return {
    query,
    setQuery,
    changed,
    setChanged,
    pins,
    setPins,
    limit,
    setLimit,
    expansion,
    setExpansion,
  };
}

type TreeState = ReturnType<typeof useTreeState>;

function visibleRows(
  value: Wire,
  changes: Change[],
  state: Pick<TreeState, 'query' | 'changed' | 'pins' | 'limit' | 'expansion'>,
) {
  const { query, changed, pins, expansion, limit } = state;
  const search = query.trim().toLowerCase();
  const matches = (path: string, v: Wire | undefined) =>
    !search ||
    path.toLowerCase().includes(search) ||
    summary(v).toLowerCase().includes(search);
  const rows: Row[] = [];
  const pinned = new Map<string, Row>();
  const marks = new Map(changes.map((c) => [c.path, c.kind]));
  if (changed) {
    for (const c of changes) {
      if (pins.has(c.path) && c.kind !== 'removed') continue;
      if (
        matches(c.path, c.after) ||
        (c.kind !== 'added' && matches(c.path, c.before))
      ) {
        rows.push({
          label: c.path || '(root)',
          path: c.path,
          value: c.kind === 'removed' ? c.before : c.after,
          mark: c.kind,
          depth: 0,
        });
      }
    }
  }

  function visit(
    v: Wire,
    label: string,
    path: string,
    depth: number,
    visible: boolean,
  ) {
    const leaf = scalar(v);
    const items = leaf ? [] : children(v);
    const open =
      !!items.length &&
      (expansion.overrides.get(path) ?? depth < expansion.depth);
    const mark = marks.get(path);
    if (pins.has(path))
      pinned.set(path, {
        label: path || '(root)',
        path,
        value: v,
        depth: 0,
        mark,
      });
    if (!changed && visible && matches(path, v) && rows.length <= limit) {
      const inside =
        !leaf &&
        !open &&
        changes.some(
          (c) => c.path.startsWith(path + '.') || c.path.startsWith(path + '['),
        );
      rows.push({
        value: v,
        label: search ? path : label,
        path,
        depth: search ? 0 : depth,
        open: !items.length || search ? undefined : open,
        mark,
        inside,
      });
    }
    const show = visible && (open || !!search);
    if (leaf || (!show && pinned.size === pins.size)) return;
    for (const [key, child] of items) {
      if (rows.length > limit && pinned.size === pins.size) break;
      visit(child, key, childPath(path, key), depth + 1, show);
    }
  }

  if (!changed || pins.size) {
    const items = children(value);
    if (!items.length) visit(value, '', '', 0, !changed);
    for (const [key, child] of items)
      visit(child, key, childPath('', key), 0, !changed);
  }
  return {
    rows,
    pinned: [...pins].map(
      (path) =>
        pinned.get(path) ?? { label: path, path, depth: 0, value: undefined },
    ),
  };
}

function Property({
  row,
  state,
  fixed,
}: {
  row: Row;
  state: TreeState;
  fixed?: boolean;
}) {
  const { path, label, value, mark, open, inside } = row;
  const leaf = scalar(value);
  const pinned = state.pins.has(path);
  const togglePin = () => {
    const next = new Set(state.pins);
    if (!next.delete(path)) next.add(path);
    state.setPins(next);
  };
  const toggle = () => {
    const overrides = new Map(state.expansion.overrides);
    overrides.set(path, !open);
    state.setExpansion({ ...state.expansion, overrides });
  };
  const text = value === undefined ? 'Unavailable' : summary(value);
  const content = (
    <>
      {label && (
        <>
          <span className="key" title={path}>
            {label}
          </span>
          <span className="sep">: </span>
        </>
      )}
      {!open && (
        <span className={leaf ? `val ${leaf.kind}` : 'muted'}>{text}</span>
      )}
    </>
  );
  return (
    <div
      className="property"
      style={{ paddingLeft: row.depth * 14 }}
      data-mark={mark}
      data-path={path}
    >
      {open === undefined ? (
        <div className="leaf" title={text}>
          {content}
        </div>
      ) : (
        <button
          type="button"
          className={inside ? 'node inside' : 'node'}
          aria-expanded={open}
          onClick={toggle}
        >
          <Icon name="chevronRight" size={12} className="caret" />
          {content}
        </button>
      )}
      <span className="property-actions" data-fixed={fixed ? '' : undefined}>
        <CopyButton text={() => path} label={`Copy path ${path}`} icon="path" />
        {value !== undefined && (
          <CopyButton
            text={() => JSON.stringify(value, null, 2)}
            label={`Copy value ${path}`}
          />
        )}
        <button
          type="button"
          className="icon-btn"
          aria-pressed={pinned}
          title={pinned ? 'Unpin property' : 'Pin property'}
          aria-label={`${pinned ? 'Unpin' : 'Pin'} ${path}`}
          onClick={togglePin}
        >
          <Icon name="pin" size={13} />
        </button>
      </span>
    </div>
  );
}

export function Tree({
  value,
  previousVersion,
  missingComparison,
  changes,
  state,
  limited,
  partial,
}: {
  value: Wire;
  previousVersion?: number;
  missingComparison: ReactNode;
  changes: Change[];
  state: TreeState;
  limited: boolean;
  partial: boolean;
}) {
  const {
    query,
    setQuery,
    changed,
    setChanged,
    pins,
    limit,
    setLimit,
    expansion,
    setExpansion,
  } = state;
  const { rows, pinned } = useMemo(
    () =>
      visibleRows(value, changes, { query, changed, pins, limit, expansion }),
    [value, changes, query, changed, pins, limit, expansion],
  );
  return (
    <>
      <div className="tree-tools">
        <label className="search">
          <Icon name="search" size={13} />
          <input
            type="search"
            placeholder="Find a key or value"
            aria-label="Search state"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && query) {
                e.stopPropagation();
                setQuery('');
              }
            }}
          />
        </label>
        <button
          type="button"
          className="icon-btn"
          title="Changed properties only"
          aria-label="Changed properties only"
          aria-pressed={changed}
          onClick={() => setChanged(!changed)}
        >
          <Icon name="filter" />
        </button>
        {(
          [
            ['expand', 'Expand all', Infinity],
            ['collapse', 'Collapse all', 0],
          ] as const
        ).map(([name, label, depth]) => (
          <button
            key={name}
            type="button"
            className="icon-btn"
            title={label}
            aria-label={label}
            disabled={changed || !!query.trim()}
            onClick={() => setExpansion({ depth, overrides: new Map() })}
          >
            <Icon name={name} />
          </button>
        ))}
      </div>
      {partial && !changed && (
        <p className="caption">Some values are omitted, masked or truncated.</p>
      )}
      {changed && !missingComparison && (
        <p className="caption">
          Changed properties · {changes.length}
          {previousVersion !== undefined && ` vs v${previousVersion}`}
          {limited ? ' shown · more omitted' : ''}
          {partial ? ' · Incomplete snapshots' : ''}
        </p>
      )}
      <div className="tree">
        {pinned.length > 0 && (
          <div
            className="pinned-props"
            role="group"
            aria-label="Pinned properties"
          >
            {pinned.map((row) => (
              <Property key={row.path} row={row} state={state} fixed />
            ))}
          </div>
        )}
        {rows.slice(0, limit).map((row) => (
          <Property key={row.path} row={row} state={state} />
        ))}
        {rows.length > limit && (
          <button
            className="btn more"
            type="button"
            onClick={() => setLimit(limit + PAGE)}
          >
            Show more properties
          </button>
        )}
      </div>
      {changed && missingComparison
        ? missingComparison
        : !rows.length &&
          !(changed && pinned.some((row) => row.mark)) && (
            <Empty
              title={changed ? 'No matching changes' : 'No matching properties'}
              hint={
                changed
                  ? 'Try another version or turn off the change filter.'
                  : 'Try another key or value.'
              }
            />
          )}
    </>
  );
}
