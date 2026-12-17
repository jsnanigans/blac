import type { ClientState } from '@blac/devtools-connect/client';
import { Kbd, read, write } from './ui';

const key = 'blac-devtools-code-size';
const sizes = [11, 12, 13, 14, 16];

export function readSize() {
  const size = Number(read(key));
  return sizes.includes(size) ? size : 12;
}

const shortcuts = [
  ['1 / 2 / 3', 'Instances, Timeline, Issues'],
  ['/', 'Focus the filter'],
  ['j / k', 'Move in a focused list'],
  ['s / c', 'State, Changes'],
  ['u / d / i', 'Consumers, Deps, Info'],
  ['h', 'Toggle version history'],
  ['[ / ]', 'Previous or next version'],
  ['l', 'Back to latest'],
  ['? / Esc', 'Toggle settings or go back'],
];

export function Preferences({
  state,
  size,
  onSize,
}: {
  state: ClientState;
  size: number;
  onSize: (value: number) => void;
}) {
  const { recording } = state;
  return (
    <section className="scroll preferences" aria-label="Settings and shortcuts">
      <div>
        <h2 className="section-title">Display</h2>
        <label className="reader-title">
          State and Changes text
          <select
            value={size}
            onChange={(e) => {
              write(key, e.target.value);
              onSize(Number(e.target.value));
            }}
          >
            {sizes.map((value) => (
              <option key={value} value={value}>
                {value} px
              </option>
            ))}
          </select>
        </label>
        <h2 className="section-title">Recording</h2>
        {recording ? (
          <>
            <dl className="facts">
              <dt>Per instance</dt>
              <dd>{recording.historySize} versions</dd>
              <dt>Per history page</dt>
              <dd>{Math.floor(recording.maxHistoryBytes / 1024)} KiB</dd>
              <dt>Field redaction</dt>
              <dd>{recording.redacting ? 'On' : 'Off'}</dd>
              <dt>Consumer tracing</dt>
              <dd>{state.traceConsumers ? 'On while selected' : 'Off'}</dd>
              <dt>Live $bloc</dt>
              <dd>{state.consoleEnabled ? 'On · unredacted' : 'Off'}</dd>
            </dl>
            <p className="muted">
              Configure capture in <code>createDevToolsAgent()</code>. The
              inspected page can read recorded data. Pause freezes the timeline
              display only.
            </p>
          </>
        ) : (
          <p className="muted">
            This agent does not report recording settings.
          </p>
        )}
      </div>
      <div>
        <h2 className="section-title">Keyboard shortcuts</h2>
        {shortcuts.map(([keys, label]) => (
          <div className="reader-title shortcut" key={keys}>
            <span>{label}</span>
            <Kbd>{keys}</Kbd>
          </div>
        ))}
      </div>
    </section>
  );
}
