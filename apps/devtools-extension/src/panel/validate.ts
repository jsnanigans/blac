import type { AgentMsg } from '@blac/devtools-connect/protocol';

type Check = (v: unknown) => boolean;
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const text: Check = (v) => typeof v === 'string';
const flag: Check = (v) => typeof v === 'boolean';
const count: Check = (v) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const time: Check = (v) =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 8.64e15;
const optional =
  (check: Check): Check =>
  (v) =>
    v === undefined || check(v);
const list =
  (check: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(check);
const fields = (schema: Record<string, Check>): Check => {
  const keys = Object.keys(schema);
  return (v) => object(v) && keys.every((k) => schema[k](v[k]));
};
const oneOf =
  (...choices: string[]): Check =>
  (v) =>
    typeof v === 'string' && choices.includes(v);
const strings = list(text);
const paths: Check = (v) => v === 'all' || strings(v);

function wire(value: unknown, depth = 0): boolean {
  if (depth > 128) return false;
  if (value === null || typeof value !== 'object')
    return (
      value === null || text(value) || flag(value) || Number.isFinite(value)
    );
  const child = (v: unknown) => wire(v, depth + 1);
  if (Array.isArray(value)) return value.every(child);
  if (!object(value)) return false;
  if (value.__type === 'Object')
    return object(value.fields) && Object.values(value.fields).every(child);
  if (
    value.__type === 'Map' &&
    (!Array.isArray(value.entries) ||
      !value.entries.every((v) => Array.isArray(v) && v.length === 2))
  )
    return false;
  if (value.__type === 'Set' && !Array.isArray(value.values)) return false;
  return Object.values(value).every(child);
}

const identity = {
  id: text,
  name: text,
  className: text,
  generation: optional(count),
};
const reader = {
  id: text,
  name: optional(text),
  paths,
  mode: oneOf('track', 'select', 'dependency'),
  commits: count,
  notifications: count,
};
const trace = fields({
  ...reader,
  outcome: oneOf('notified', 'skipped', 'unaffected', 'unknown'),
  matched: strings,
});
const peers = list(fields(identity));
const status = fields({
  active: flag,
  refs: strings,
  hydration: oneOf('idle', 'hydrating', 'hydrated', 'error'),
  hydrationError: optional(text),
  changedWhileHydrating: optional(flag),
  lastRelease: optional(fields({ id: text, at: time })),
  heldSince: optional((v) => object(v) && Object.values(v).every(time)),
  lastInjection: optional(fields({ keys: strings, at: time })),
  consumers: optional(list(fields(reader))),
  relationships: optional(
    fields({ dependencies: peers, dependents: peers, injected: strings }),
  ),
});
const meta = fields({
  ...identity,
  createdAt: time,
  updatedAt: time,
  version: count,
  args: optional(wire),
  status: optional(status),
  keepAlive: optional(flag),
  isolated: optional(flag),
});
const snapshot = fields({
  version: count,
  at: time,
  paths,
  state: wire,
  bytes: optional(count),
  consumers: optional(list(trace)),
});
const checks: Record<Exclude<AgentMsg['t'], 'ready' | 'bye'>, Check> = {
  welcome: fields({
    protocol: count,
    version: optional(text),
    instances: list(meta),
    consoleEnabled: optional(flag),
    traceConsumers: optional(flag),
    relationships: optional(flag),
    recording: optional(
      fields({ historySize: count, maxHistoryBytes: count, redacting: flag }),
    ),
  }),
  snapshot: fields({ instances: list(meta) }),
  created: fields({ meta }),
  changed: fields({
    id: text,
    version: count,
    firstVersion: optional(count),
    at: time,
    firstAt: optional(time),
    paths,
  }),
  disposed: fields({ id: text, at: time }),
  ephemeral: fields({
    at: time,
    counts: (v) => object(v) && Object.values(v).every(count),
  }),
  removed: fields({ id: text }),
  status: fields({ id: text, status }),
  history: fields({
    id: text,
    generation: optional(count),
    oldestVersion: optional(count),
    entries: list(snapshot),
  }),
};

// Page messages reach the panel through a content-script relay.
export function isAgentMessage(msg: unknown): msg is AgentMsg {
  if (!object(msg) || typeof msg.t !== 'string') return false;
  if (msg.t === 'ready') return count(msg.protocol);
  if (msg.t === 'bye') return true;
  return (
    text(msg.session) &&
    count(msg.seq) &&
    Object.prototype.hasOwnProperty.call(checks, msg.t) &&
    checks[msg.t as keyof typeof checks](msg)
  );
}
