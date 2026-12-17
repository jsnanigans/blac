export const PROTOCOL_VERSION = 1;

declare const __BLAC_CONNECT_VERSION__: string | undefined;

/**
 * This `@blac/devtools-connect` package version, injected at build time;
 * `'dev'` when built from source.
 */
export const CONNECT_VERSION: string =
  typeof __BLAC_CONNECT_VERSION__ === 'string'
    ? __BLAC_CONNECT_VERSION__
    : 'dev';

/** `window.postMessage` envelope tags used by the page <-> content-script hop. */
export const WINDOW_AGENT_SOURCE = 'blac-devtools-agent';
export const WINDOW_CLIENT_SOURCE = 'blac-devtools-client';

/** Where the agent publishes its in-page endpoint (see `AgentHook`). */
export const AGENT_HOOK = Symbol.for('blac.devtools');

/**
 * JSON-safe serialized value. Non-JSON values are tagged objects
 * (`{ __type: 'Map' | 'Set' | 'Date' | 'Error' | 'Circular' | 'Truncated' | … }`).
 */
export type Wire =
  | null
  | boolean
  | number
  | string
  | Wire[]
  | { [key: string]: Wire };

/** Decoded dotted paths that changed; `'all'` when the change spans everything. */
export type Paths = string[] | 'all';

export type HydrationStatus = 'idle' | 'hydrating' | 'hydrated' | 'error';

export interface ConsumerInfo {
  id: string;
  name?: string;
  mode: 'track' | 'select' | 'dependency';
  paths: Paths;
  commits: number;
  notifications: number;
}

export interface ConsumerTrace extends ConsumerInfo {
  outcome: 'notified' | 'skipped' | 'unaffected' | 'unknown';
  matched: string[];
}

export interface Relationships {
  dependencies: InstanceIdentity[];
  dependents: InstanceIdentity[];
  injected: string[];
}

/** Ownership and hydration; resent as `status` whenever it changes. */
export interface InstanceStatus {
  /** Held by refs or dependents. A keepAlive instance survives inactive. */
  active: boolean;
  /** Ref ids holding the instance, e.g. `useBloc@useBloc-3`. */
  refs: string[];
  /** `'idle'` unless a plugin (e.g. persist) hydrates the instance. */
  hydration: HydrationStatus;
  hydrationError?: string;
  changedWhileHydrating?: boolean;
  lastRelease?: { id: string; at: number };
  heldSince?: Record<string, number>;
  lastInjection?: { keys: string[]; at: number };
  consumers?: ConsumerInfo[];
  relationships?: Relationships;
}

export interface InstanceIdentity {
  id: string;
  /** Unique within a session, even for a key recreated in the same tick. */
  generation?: number;
  className: string;
  name: string;
}

export interface InstanceMeta extends InstanceIdentity {
  createdAt: number;
  updatedAt: number;
  /** Number of recorded changes since creation. */
  version: number;
  args?: Wire;
  /** The fields below are missing from agents before 2.0.27. */
  keepAlive?: boolean;
  isolated?: boolean;
  status?: InstanceStatus;
}

export interface HistoryEntry {
  /** UTF-8 bytes for the serialized entry, excluding this field. */
  bytes?: number;
  version: number;
  at: number;
  paths: Paths;
  state: Wire;
  consumers?: ConsumerTrace[];
}

export interface Recording {
  historySize: number;
  maxHistoryBytes: number;
  redacting: boolean;
}

export type ClientMsg =
  | { t: 'hello'; protocol: number }
  /** Stream new history entries of this instance (one at a time). */
  | { t: 'watch'; id: string | null; generation?: number }
  | { t: 'history'; id: string; generation?: number; before?: number }
  | { t: 'relationships'; id: string; generation?: number }
  | { t: 'snapshot' }
  | { t: 'bye' };

interface Sequenced {
  session: string;
  seq: number;
}

/**
 * `welcome` keeps this exact shape across protocol versions so a client can
 * always report a version mismatch.
 */
export type AgentMsg =
  | { t: 'ready'; protocol: number }
  | { t: 'bye' }
  | (Sequenced & {
      t: 'welcome';
      protocol: number;
      /** `CONNECT_VERSION`; missing from agents before 2.0.26. */
      version?: string;
      consoleEnabled?: boolean;
      traceConsumers?: boolean;
      relationships?: boolean;
      recording?: Recording;
      instances: InstanceMeta[];
    })
  | (Sequenced & { t: 'snapshot'; instances: InstanceMeta[] })
  | (Sequenced & { t: 'created'; meta: InstanceMeta })
  | (Sequenced & {
      t: 'changed';
      id: string;
      firstVersion?: number;
      firstAt?: number;
      version: number;
      at: number;
      /** Union of the paths of every change since the last `changed`. */
      paths: Paths;
    })
  | (Sequenced & { t: 'status'; id: string; status: InstanceStatus })
  | (Sequenced & { t: 'disposed'; id: string; at: number })
  /**
   * Instances per class created and disposed between two flushes, so never
   * sent as `created`.
   */
  | (Sequenced & { t: 'ephemeral'; at: number; counts: Record<string, number> })
  /** Sent only by older agents, which kept disposed instances listed. */
  | (Sequenced & { t: 'removed'; id: string })
  /**
   * Recorded changes, oldest first. Request an earlier page using the
   * first received version as the exclusive upper bound.
   */
  | (Sequenced & {
      t: 'history';
      id: string;
      generation?: number;
      oldestVersion?: number;
      entries: HistoryEntry[];
    });

export type SequencedAgentMsg = Extract<AgentMsg, { seq: number }>;

export function isTagged(value: Wire | undefined): value is {
  __type: string;
  [key: string]: Wire;
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.__type === 'string'
  );
}
