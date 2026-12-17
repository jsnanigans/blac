import type { Wire } from './protocol';

export interface SerializeLimits {
  maxDepth: number;
  maxBreadth: number;
  maxString: number;
  maxNodes: number;
}

const DEFAULT_LIMITS: SerializeLimits = {
  maxDepth: 20,
  maxBreadth: 100,
  maxString: 10_000,
  maxNodes: 10_000,
};

const truncated = (total: number): Wire => ({ __type: 'Truncated', total });
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const regexpFlags = {
  hasIndices: 'd',
  global: 'g',
  ignoreCase: 'i',
  multiline: 'm',
  dotAll: 's',
  unicode: 'u',
  unicodeSets: 'v',
  sticky: 'y',
};

/**
 * Turn any value into JSON-safe `Wire`. Never throws and never walks an
 * unbounded graph: depth, breadth, string length and total node count are all
 * capped, and cut-offs become `Truncated` markers.
 */
export function serialize(
  data: unknown,
  limits: Partial<SerializeLimits> = {},
  redact?: ReadonlySet<string>,
): Wire {
  const limit = (key: keyof SerializeLimits) => {
    const n = limits[key];
    return n !== undefined && Number.isFinite(n)
      ? Math.max(0, Math.floor(n))
      : DEFAULT_LIMITS[key];
  };
  const maxDepth = limit('maxDepth');
  const maxBreadth = limit('maxBreadth');
  const maxString = limit('maxString');
  const maxNodes = limit('maxNodes');
  const ancestors = new WeakSet<object>();
  let nodes = 0;
  let chars = 1_000_000;

  const field = (obj: object, key: string, depth: number): Wire => {
    if (redact?.has(key)) {
      nodes++;
      return { __type: 'Redacted' };
    }
    const descriptor = Object.getOwnPropertyDescriptor(obj, key);
    if (descriptor && 'value' in descriptor)
      return walk(descriptor.value, depth);
    nodes++;
    return { __type: descriptor ? 'Accessor' : 'undefined' };
  };

  const walk = (value: unknown, depth: number): Wire => {
    if (++nodes > maxNodes) return truncated(0);
    if (value === null) return null;
    switch (typeof value) {
      case 'boolean':
        return value;
      case 'number':
        return Number.isFinite(value)
          ? value
          : { __type: 'Number', value: String(value) };
      case 'string':
        chars -= Math.min(value.length, maxString);
        if (chars < 0) return truncated(value.length);
        return value.length > maxString
          ? `${value.slice(0, maxString)}… [+${value.length - maxString} chars]`
          : value;
      case 'undefined':
        return { __type: 'undefined' };
      case 'function': {
        const name = Object.getOwnPropertyDescriptor(value, 'name')?.value;
        return {
          __type: 'Function',
          name:
            typeof name === 'string' && name
              ? walk(name, depth + 1)
              : 'anonymous',
        };
      }
      case 'symbol':
        return {
          __type: 'Symbol',
          description: walk(value.description ?? '', depth + 1),
        };
      case 'bigint':
        return { __type: 'BigInt', value: walk(value.toString(), depth + 1) };
      case 'object':
        break;
      default:
        return { __type: 'Unknown' };
    }

    const obj = value as Record<string, unknown>;
    if (ancestors.has(obj)) return { __type: 'Circular' };
    if (depth > maxDepth) return truncated(0);

    // DOM nodes are never traversed: React stores its fiber as an own property
    // on them, so walking one serializes the whole (circular) fiber tree.
    if (typeof Node !== 'undefined' && value instanceof Node) {
      return {
        __type: 'DOMNode',
        nodeName: Reflect.get(Node.prototype, 'nodeName', value),
      };
    }
    if (
      typeof Object.getOwnPropertyDescriptor(obj, 'nodeType')?.value ===
      'number'
    ) {
      const nodeName = Object.getOwnPropertyDescriptor(obj, 'nodeName')?.value;
      if (typeof nodeName === 'string') return { __type: 'DOMNode', nodeName };
    }
    if (typeof window !== 'undefined' && value === window) {
      return { __type: 'Window' };
    }
    if (value instanceof Error) {
      const name = Object.getOwnPropertyDescriptor(value, 'name')?.value;
      return {
        __type: 'Error',
        name:
          typeof name === 'string' ? field(value, 'name', depth + 1) : 'Error',
        message: field(value, 'message', depth + 1),
        stack:
          redact?.has('message') || redact?.has('name')
            ? { __type: 'Redacted' }
            : field(value, 'stack', depth + 1),
      };
    }
    if (value instanceof Date) {
      return {
        __type: 'Date',
        value: Number.isNaN(Date.prototype.getTime.call(value))
          ? 'Invalid'
          : Date.prototype.toISOString.call(value),
      };
    }
    if (value instanceof RegExp) {
      // RegExp.prototype.toString and .flags both read overridable properties.
      const source = Reflect.get(RegExp.prototype, 'source', value);
      const flags = Object.entries(regexpFlags)
        .filter(([key]) => Reflect.get(RegExp.prototype, key, value))
        .map(([, flag]) => flag)
        .join('');
      return {
        __type: 'RegExp',
        value: walk(`/${source}/${flags}`, depth + 1),
      };
    }
    if (ArrayBuffer.isView(value)) {
      const name = Reflect.get(typedArray, Symbol.toStringTag, value);
      return {
        __type: 'TypedArray',
        name: name ?? 'DataView',
        length: Reflect.get(
          name ? typedArray : DataView.prototype,
          'byteLength',
          value,
        ),
      };
    }

    ancestors.add(obj);
    try {
      if (value instanceof Map) {
        const entries: Wire[] = [];
        for (const [k, v] of Map.prototype.entries.call(value)) {
          if (entries.length >= maxBreadth || nodes >= maxNodes) break;
          entries.push([
            walk(k, depth + 1),
            typeof k === 'string' && redact?.has(k)
              ? { __type: 'Redacted' }
              : walk(v, depth + 1),
          ]);
        }
        const size = Reflect.get(Map.prototype, 'size', value);
        return {
          __type: 'Map',
          entries,
          ...(size > entries.length && { truncated: size }),
        };
      }
      if (value instanceof Set) {
        const values: Wire[] = [];
        for (const v of Set.prototype.values.call(value)) {
          if (values.length >= maxBreadth || nodes >= maxNodes) break;
          values.push(walk(v, depth + 1));
        }
        const size = Reflect.get(Set.prototype, 'size', value);
        return {
          __type: 'Set',
          values,
          ...(size > values.length && { truncated: size }),
        };
      }
      if (Array.isArray(value)) {
        const items: Wire[] = [];
        const count = Math.min(value.length, maxBreadth);
        for (let i = 0; i < count && nodes < maxNodes; i++)
          items.push(field(value, String(i), depth + 1));
        if (value.length > items.length) items.push(truncated(value.length));
        return items;
      }

      const result: { [key: string]: Wire } = Object.create(null);
      let count = 0;
      for (const key in obj) {
        if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
        // React expandos hang the whole fiber tree off host objects.
        if (key.startsWith('__react') && key.includes('$')) continue;
        chars -= key.length;
        if (++count > maxBreadth || chars < 0 || nodes >= maxNodes) {
          result.__truncated = truncated(Object.keys(obj).length);
          break;
        }
        try {
          result[key] = field(obj, key, depth + 1);
        } catch {
          result[key] = { __type: 'UnserializableValue' };
        }
      }
      return typeof result.__type === 'string'
        ? { __type: 'Object', fields: result }
        : result;
    } finally {
      ancestors.delete(obj);
    }
  };

  try {
    return walk(data, 0);
  } catch {
    return { __type: 'UnserializableValue' };
  }
}
