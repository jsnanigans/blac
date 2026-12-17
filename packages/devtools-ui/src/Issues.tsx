import { useState } from 'react';
import type { ClientState, LiveInstance } from '@blac/devtools-connect/client';
import type { HistoryEntry } from '@blac/devtools-connect/protocol';
import { incomplete } from './diff';
import { ago, instanceKey, keyLabel, plural } from './format';
import { churning } from './InstanceList';
import type { View } from './Inspector';
import { Empty, Icon } from './ui';

interface Issue {
  title: string;
  evidence: string;
  hint: string;
  target?: LiveInstance;
  view?: View;
  error?: boolean;
}

export function historyIssues(history: HistoryEntry[]) {
  const size = history.reduce((sum, e) => sum + (e.bytes ?? 0), 0);
  const recent = history.slice(-4);
  const same =
    recent.length === 4 &&
    recent.every(
      (e, i) =>
        e.version === recent[0].version + i &&
        (e.bytes ?? 0) < 64 * 1024 &&
        !incomplete(e.state),
    ) &&
    new Set(recent.map((e) => JSON.stringify(e.state))).size === 1;
  return { size, same };
}

export function issuesFor(
  state: ClientState,
  now: number,
  history: ReturnType<typeof historyIssues>,
): Issue[] {
  const issues: Issue[] = [];
  for (const [name, count] of churning(state.churn, now)) {
    issues.push({
      title: 'Frequent recreation',
      evidence: `${name} · ${count} instances lived under 1s in the last 10s.`,
      hint: 'Check key stability and mounting conditions. StrictMode can also cause short lifetimes.',
      target: state.instances.find((i) => i.className === name),
      view: 'info',
    });
  }
  for (const target of state.instances) {
    const { status } = target;
    if (status?.hydration === 'error')
      issues.push({
        title: 'Hydration failed',
        evidence:
          status.hydrationError || 'The persistence plugin reported an error.',
        hint: 'Inspect the stored value and hydration handler.',
        target,
        view: 'info',
        error: true,
      });
    if (status?.changedWhileHydrating)
      issues.push({
        title: 'Update during hydration',
        evidence: 'Local state changed before hydration finished.',
        hint: 'Check the order of local edits and restored data.',
        target,
        view: 'info',
      });
    const count =
      target.activity?.reduce(
        (sum, b) => (now - b.at < 10000 ? sum + b.count : sum),
        0,
      ) ?? 0;
    if (count >= 100)
      issues.push({
        title: 'High update rate',
        evidence: `${count} recorded versions in 10s.`,
        hint: 'Check the timeline for repeated writes or an intentional high-frequency source.',
        target,
        view: 'changes',
      });
    const held = Object.entries(status?.heldSince ?? {}).filter(
      ([id, at]) => now - at >= 60000 && status?.refs.includes(id),
    );
    if (held.length && !target.keepAlive)
      issues.push({
        title: 'Long-lived manual ownership',
        evidence: `${held[0][0]} was acquired ${ago(held[0][1], now)}.`,
        hint: 'If this owner is finished, check that its release runs.',
        target,
        view: 'info',
      });
    if (target.id !== state.selectedId || state.unavailable) continue;
    const broad =
      status?.consumers?.filter(
        (c) =>
          c.mode !== 'select' && (c.paths === 'all' || c.paths.includes('')),
      ) ?? [];
    if (broad.length)
      issues.push({
        title: 'Whole-state subscription',
        evidence: `${plural(broad.length, 'reader')} watching every change · ${broad.map((r) => r.name ?? r.id).join(', ')}.`,
        hint: 'If narrower updates are intended, read specific fields or use a selector.',
        target,
        view: 'consumers',
      });
    if (history.size >= 512 * 1024)
      issues.push({
        title: 'Large recorded history',
        evidence: `${Math.round(history.size / 1024)} KiB of serialized history in this panel.`,
        hint: 'Consider reducing historySize or excluding large fields.',
        target,
        view: 'info',
      });
    if (history.same)
      issues.push({
        title: 'Repeated snapshots',
        evidence: 'The last four recorded versions look identical.',
        hint: 'Check equality and redundant writes. The wire representation may omit differences.',
        target,
        view: 'changes',
      });
  }
  return issues.sort((a, b) => Number(!!b.error) - Number(!!a.error));
}

export function Issues({
  items,
  onOpen,
}: {
  items: Issue[];
  onOpen: (target: LiveInstance, view: View) => void;
}) {
  const [limit, setLimit] = useState(50);
  return (
    <div className="scroll issues">
      <p className="muted">
        Activity and lifetime checks cover the session. Reader and history
        checks cover the selected instance.
      </p>
      {!items.length && (
        <Empty
          title="No issues detected"
          hint="Use the app while connected to collect activity."
        />
      )}
      {items
        .slice(0, limit)
        .map(({ target, title, evidence, hint, view, error }) => (
          <section
            key={title + (target?.id ?? evidence)}
            className="card issue"
          >
            <div className="reader-title">
              <strong>
                <Icon name="info" />
                {title}
              </strong>
              <span className="badge" data-tone={error ? 'danger' : 'warn'}>
                {error ? 'Error' : 'Review'}
              </span>
            </div>
            {target && (
              <button
                className="btn"
                type="button"
                onClick={() => onOpen(target, view ?? 'info')}
              >
                {target.className} · {keyLabel(instanceKey(target))}{' '}
                <Icon name="chevronRight" size={12} />
              </button>
            )}
            <p>{evidence}</p>
            <p className="muted">{hint}</p>
          </section>
        ))}
      {items.length > limit && (
        <button
          className="btn more"
          type="button"
          onClick={() => setLimit(limit + 50)}
        >
          Show more issues · {items.length - limit} remaining
        </button>
      )}
    </div>
  );
}
