import { useState } from 'react';
import type { Wire } from '@blac/devtools-connect/protocol';
import type { Change } from './diff';
import { summary } from './format';
import { CopyButton, Icon } from './ui';

function preview(value: Wire | undefined) {
  const text = summary(value);
  return text.length > 80 ? text.slice(0, 80) + '…' : text;
}

function Details({ change }: { change: Change }) {
  const { path, before, after } = change;
  const value = (label: string, data: Wire) => (
    <div>
      <div className="reader-title">
        <span className="muted">{label}</span>
        <CopyButton
          label={`Copy ${label.toLowerCase()} value ${path}`}
          text={() => JSON.stringify(data, null, 2)}
        />
      </div>
      <pre>{JSON.stringify(data, null, 2)}</pre>
    </div>
  );
  return (
    <div className="change-details">
      {path && (
        <div className="reader-title">
          <span>{path}</span>
          <CopyButton
            label={`Copy path ${path}`}
            icon="path"
            text={() => path}
          />
        </div>
      )}
      {before !== undefined && value('Before', before)}
      {after !== undefined && value('After', after)}
    </div>
  );
}

export function ChangesView({ changes }: { changes: Change[] }) {
  const [expanded, setExpanded] = useState<string>();
  return (
    <ul className="changes">
      {changes.map((change) => {
        const { path, kind, before, after } = change;
        const open = expanded === path;
        return (
          <li key={path} data-kind={kind}>
            <button
              type="button"
              className="change-row"
              aria-expanded={open}
              title="Inspect full values"
              onClick={() => setExpanded(open ? undefined : path)}
            >
              <span className="sign" aria-label={kind}>
                {kind === 'added' ? '+' : kind === 'removed' ? '−' : '~'}
              </span>
              <span className="path" title={path}>
                {path || '(root)'}
              </span>
              <span className="vals">
                {before !== undefined && <del>{preview(before)}</del>}
                {after !== undefined && <ins>{preview(after)}</ins>}
              </span>
              <Icon name="chevronRight" size={12} />
            </button>
            {open && <Details change={change} />}
          </li>
        );
      })}
    </ul>
  );
}
