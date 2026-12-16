import { readFileSync } from 'node:fs';

const [meta, ...records] = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map(JSON.parse);
const { rows, rounds, samples } = meta;
const libs = meta.libs ?? [
  'blac',
  'blac-select',
  'zustand',
  'rtk',
  'jotai',
  'jotai-rows',
  'mobx',
  'valtio',
];
const metrics = [
  'empty',
  'unrelated',
  'one',
  'onePercent',
  'tenPercent',
  'half',
  'all',
];
function percentile(values, q) {
  if (!values.length || !values.every(Number.isFinite))
    throw Error('Missing or invalid data');
  const sorted = values.toSorted((a, b) => a - b);
  const index = q * (sorted.length - 1);
  const low = Math.floor(index);
  return sorted[low] + (sorted[Math.ceil(index)] - sorted[low]) * (index - low);
}
const median = (values) => percentile(values, 0.5);
const fixed = (v) => Number(v.toFixed(2));
function group(lib, memory) {
  const data = records
    .filter((r) => r.lib === lib && !!r.cycles === memory)
    .sort((a, b) => a.round - b.round);
  if (
    data.length !== rounds ||
    data.some(
      (r, i) =>
        r.round !== i ||
        (memory
          ? r.cycles.length !== meta.cycles
          : metrics.some((k) => r.timings[k]?.length !== samples)),
    )
  )
    throw Error('Incomplete data for ' + lib);
  return data;
}
const control = group('none', true);
const delta = (r, a, b) => median(r.cycles.map((c) => c[a] - c[b]));
console.log(
  'Median JS heap bytes per mounted row. Excess subtracts the matching control mount.',
);
console.table(
  [...libs, 'none'].map((lib) => {
    const data = group(lib, true);
    const perRow = (fn) => Math.round(median(data.map(fn)) / rows);
    return {
      lib,
      store: perRow((r) => delta(r, 'store', 'base')),
      mount: perRow((r) => delta(r, 'mounted', 'store')),
      excess: perRow(
        (r, i) =>
          delta(r, 'mounted', 'store') - delta(control[i], 'mounted', 'store'),
      ),
      total: perRow((r) => delta(r, 'mounted', 'base')),
      afterUpdate: perRow((r) => delta(r, 'updated', 'base')),
      afterTeardown: perRow((r) => delta(r, 'end', 'base')),
    };
  }),
);

if (!meta.heapOnly) reportTimings();
function reportTimings() {
  const timing = libs.map((lib) => group(lib, false));
  function table(keys, fn) {
    console.table(
      libs.map((lib, i) => ({
        lib,
        ...Object.fromEntries(keys.map((k) => [k, fn(timing[i], k)])),
      })),
    );
  }
  console.log('Median µs per operation across round medians');
  const keys = [
    ...('coldMount' in timing[0][0] ? ['coldSetup', 'coldMount'] : []),
    'setup',
    'mount',
    ...metrics,
    'unmount',
  ];
  const value = (record, k) => record[k] ?? median(record.timings[k]);
  table(keys, (data, k) => fixed(1000 * median(data.map((r) => value(r, k)))));
  console.log('Pooled p95 µs');
  table(metrics, (data, k) =>
    fixed(
      1000 *
        percentile(
          data.flatMap((r) => r.timings[k]),
          0.95,
        ),
    ),
  );
  console.log('Paired median ratio to Zustand (lower is better)');
  const baseline = group('zustand', false);
  table(
    keys.filter((k) => k !== 'empty'),
    (data, k) => {
      const ratios = data.map((r, i) => value(r, k) / value(baseline[i], k));
      return ratios.every((v) => Number.isFinite(v) && v > 0)
        ? fixed(median(ratios))
        : 'below resolution';
    },
  );
  // Invert the two-sided sign test for the median paired ratio.
  function lowerRank(n) {
    let logMass = -n * Math.LN2;
    let tail = 0;
    let rank = 0;
    while (rank < n / 2 && tail + Math.exp(logMass) <= 0.025) {
      tail += Math.exp(logMass);
      logMass += Math.log((n - rank) / (rank + 1));
      rank++;
    }
    return rank - 1;
  }
  const rank = lowerRank(rounds);
  if (rank < 0)
    console.log(
      'At least six independent rounds are needed for finite 95% median intervals.',
    );
  else {
    console.log(
      'Pointwise 95% median ratio intervals assuming independent rounds',
    );
    table(
      keys.filter((k) => k !== 'empty'),
      (data, k) => {
        const ratios = data
          .map((r, i) => value(r, k) / value(baseline[i], k))
          .sort((a, b) => a - b);
        if (!ratios.every((v) => Number.isFinite(v) && v > 0))
          return 'below resolution';
        return fixed(ratios[rank]) + '–' + fixed(ratios[rounds - rank - 1]);
      },
    );
  }
}
