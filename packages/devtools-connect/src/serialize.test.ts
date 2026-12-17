import { describe, it, expect } from 'vite-plus/test';
import { serialize } from './serialize';

describe('serialize', () => {
  it('uses the intrinsic values of built-ins with overridden accessors', () => {
    let reads = 0;
    const trap = { get: () => ++reads };
    const pattern = Object.defineProperties(/a+/gi, {
      source: trap,
      global: trap,
    });
    const data = Object.defineProperties(new Uint16Array(3), {
      constructor: trap,
      byteLength: trap,
    });
    const node = Object.defineProperty(
      document.createElement('p'),
      'nodeName',
      trap,
    );
    const result = serialize([pattern, data, node]);
    expect(reads).toBe(0);
    expect(result).toEqual([
      { __type: 'RegExp', value: '/a+/gi' },
      { __type: 'TypedArray', name: 'Uint16Array', length: 6 },
      { __type: 'DOMNode', nodeName: 'P' },
    ]);
  });

  it('does not execute custom collection accessors or serialize raw error fields', () => {
    let reads = 0;
    const map = new Map([['secret', 'private']]);
    Object.defineProperty(map, 'size', {
      get() {
        reads++;
        return 1;
      },
    });
    const error = new Error('failed');
    Object.defineProperty(error, 'name', { value: { secret: 'private' } });
    const wire = serialize({ map, error }, {}, new Set(['secret']));
    expect(reads).toBe(0);
    expect(JSON.stringify(wire)).not.toContain('private');
  });

  it('stops collecting wide arrays of primitives at the node limit', () => {
    const values = Array.from({ length: 64 }, () => Array(64).fill(123));
    const wire = JSON.stringify(serialize(values, { maxNodes: 20 }));
    expect(wire.match(/123/g)?.length).toBeLessThanOrEqual(20);
    expect(wire).toContain('Truncated');
  });

  it('skips accessors and preserves reserved keys as application data', () => {
    let reads = 0;
    const obj = {
      __type: 'Map',
      get count() {
        return ++reads;
      },
      ['__proto__']: 3,
    };
    expect(serialize(obj)).toEqual({
      __type: 'Object',
      fields: {
        __type: 'Map',
        count: { __type: 'Accessor' },
        ['__proto__']: 3,
      },
    });
    expect(reads).toBe(0);
  });
  it('tags non-JSON values', () => {
    const out = serialize({
      map: new Map([['a', 1]]),
      set: new Set([1]),
      date: new Date(0),
      undef: undefined,
      fn() {},
    });
    expect(out).toEqual({
      map: { __type: 'Map', entries: [['a', 1]] },
      set: { __type: 'Set', values: [1] },
      date: { __type: 'Date', value: '1970-01-01T00:00:00.000Z' },
      undef: { __type: 'undefined' },
      fn: { __type: 'Function', name: 'fn' },
    });
  });

  it('marks circular references', () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(serialize(a)).toEqual({ self: { __type: 'Circular' } });
  });

  it('does not traverse DOM nodes or React expandos', () => {
    const fiber: Record<string, unknown> = {};
    fiber.self = fiber;
    const node = { nodeType: 1, nodeName: 'DIV', ['__reactFiber$x']: fiber };
    expect(serialize({ node, ['__reactProps$x']: fiber, ok: 1 })).toEqual({
      node: { __type: 'DOMNode', nodeName: 'DIV' },
      ok: 1,
    });
  });

  it('caps breadth, strings, depth and total size', () => {
    const limits = { maxBreadth: 2, maxString: 3, maxDepth: 1, maxNodes: 100 };
    expect(serialize([1, 2, 3], limits)).toEqual([
      1,
      2,
      { __type: 'Truncated', total: 3 },
    ]);
    expect(serialize('abcdef', limits)).toBe('abc… [+3 chars]');
    expect(serialize({ a: { b: { c: 1 } } }, limits)).toEqual({
      a: { b: { __type: 'Truncated', total: 0 } },
    });
    const wide = Array.from({ length: 10 }, () => ({ x: 1 }));
    expect(serialize(wide, { maxNodes: 5, maxBreadth: 10 })).toEqual([
      { x: 1 },
      { x: 1 },
      { __type: 'Truncated', total: 10 },
    ]);
  });
});
