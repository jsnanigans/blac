import { isTagged, type Wire } from '@blac/devtools-connect/protocol';

export interface Change {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: Wire;
  after?: Wire;
}

const MAX_CHANGES = 100;

export function childPath(parent: string, key: string) {
  if (!key || /[.[\]\\]/.test(key)) return `${parent}[${JSON.stringify(key)}]`;
  return parent ? `${parent}.${key}` : key;
}

function fields(value: Wire): Record<string, Wire> | undefined {
  if (typeof value !== 'object' || value === null) return;
  if (!isTagged(value)) return value as Record<string, Wire>;
  if (value.__type === 'Object') return value.fields as Record<string, Wire>;
}

export function incomplete(value: Wire): boolean {
  if (typeof value === 'string') return /… \[\+\d+ chars\]$/.test(value);
  if (!value || typeof value !== 'object') return false;
  if (isTagged(value)) {
    switch (value.__type) {
      case 'Date':
      case 'Number':
      case 'undefined':
        return false;
      case 'RegExp':
      case 'BigInt':
        return incomplete(value.value);
      case 'Object':
        return Object.values(fields(value) ?? {}).some(incomplete);
      case 'Map':
      case 'Set':
      case 'Error':
        if (value.truncated) return true;
        break;
      default:
        return true;
    }
  }
  return Object.values(value).some(incomplete);
}

export function compare(before: Wire, after: Wire) {
  const changes: Change[] = [];
  const walk = (path: string, a: Wire, b: Wire) => {
    if (a === b) return;
    const left = fields(a);
    const right = fields(b);
    if (left && right && Array.isArray(a) === Array.isArray(b)) {
      for (const key of new Set([
        ...Object.keys(left),
        ...Object.keys(right),
      ])) {
        const next = childPath(path, key);
        if (!Object.prototype.hasOwnProperty.call(left, key)) {
          changes.push({ path: next, kind: 'added', after: right[key] });
        } else if (!Object.prototype.hasOwnProperty.call(right, key)) {
          changes.push({ path: next, kind: 'removed', before: left[key] });
        } else {
          walk(next, left[key], right[key]);
        }
        if (changes.length > MAX_CHANGES) return;
      }
    } else if (JSON.stringify(a) !== JSON.stringify(b)) {
      changes.push({ path, kind: 'changed', before: a, after: b });
    }
  };

  walk('', before, after);
  const limited = changes.length > MAX_CHANGES;
  if (limited) changes.pop();
  return { changes, limited, partial: incomplete(before) || incomplete(after) };
}
