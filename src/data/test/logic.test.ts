import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectAnomalies,
  rarelyDecreases,
  withNeighbors,
} from "../anomalies.ts";
import { computeMeanCorrection, computeSumCorrection } from "../correct.ts";
import { applyPreview } from "../preview.ts";
import { followsTarget, suggestStatistics } from "../suggest.ts";
import type { HourRow } from "../types.ts";
import { HOUR } from "../types.ts";

const T0 = Date.UTC(2026, 11, 10);
const hour = (index: number) => T0 + index * HOUR;

const sumRows = (changes: (number | null)[]): HourRow[] => {
  const rows: HourRow[] = [];
  let sum = 100;
  let pending = 0;
  changes.forEach((change, index) => {
    if (change === null) {
      pending += 0.5;
      return;
    }
    sum += change + pending;
    rows.push({ start: hour(index), change: change + pending, sum });
    pending = 0;
  });
  return rows;
};

const closeTo = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test("a gap in a sum takes its catch-up hour and is not a spike", () => {
  const changes: (number | null)[] = Array.from({ length: 96 }, (_v, i) =>
    i % 24 < 6 ? 0 : 0.3 + (i % 5) / 10
  );
  for (let i = 40; i < 60; i++) {
    changes[i] = null;
  }
  changes[20] = 900;

  const anomalies = detectAnomalies(sumRows(changes), "sum", {
    increasing: true,
  });

  assert.deepEqual(anomalies, [
    { type: "spike", start: hour(20), end: hour(21) },
    { type: "gap", start: hour(40), end: hour(61), missing: 20 },
  ]);
});

test("the hour after a gap is a spike when it holds far more than the gap can explain", () => {
  const changes: (number | null)[] = Array.from({ length: 96 }, () => 0.5);
  changes[50] = null;
  const rows = sumRows(changes);
  rows.find((row) => row.start === hour(51))!.change = 640;

  assert.deepEqual(detectAnomalies(rows, "sum"), [
    { type: "gap", start: hour(50), end: hour(52), missing: 1 },
    { type: "spike", start: hour(51), end: hour(52) },
  ]);
});

test("a spike takes the hours at zero before it when zero is unusual", () => {
  const stalled = Array.from({ length: 120 }, (_v, i) => 0.3 + (i % 5) / 10);
  for (let i = 60; i < 80; i++) {
    stalled[i] = 0;
  }
  stalled[80] = 90;
  assert.deepEqual(detectAnomalies(sumRows(stalled), "sum"), [
    { type: "spike", start: hour(60), end: hour(81) },
  ]);

  const oftenOff = Array.from({ length: 120 }, (_v, i) =>
    i % 24 < 8 ? 0 : 0.3 + (i % 5) / 10
  );
  oftenOff[80] = 90;
  for (let i = 76; i < 80; i++) {
    oftenOff[i] = 0;
  }
  assert.deepEqual(detectAnomalies(sumRows(oftenOff), "sum"), [
    { type: "spike", start: hour(80), end: hour(81) },
  ]);
});

test("a peak that comes back every day is not a spike, one far above them is", () => {
  const changes = Array.from({ length: 240 }, (_v, i) =>
    i % 24 === 21 ? 0.36 + (i % 3) / 100 : 0.005 + (i % 4) / 1000
  );
  assert.deepEqual(detectAnomalies(sumRows(changes), "sum"), []);

  changes[100] = 4;
  assert.deepEqual(detectAnomalies(sumRows(changes), "sum"), [
    { type: "spike", start: hour(100), end: hour(101) },
  ]);
});

test("a water meter that is mostly at zero does not flag every use", () => {
  const changes = Array.from({ length: 168 }, (_v, i) =>
    i % 12 === 7 ? 40 + (i % 7) * 5 : 0
  );
  assert.deepEqual(detectAnomalies(sumRows(changes), "sum"), []);
});

test("a negative change is only reported for an increasing total", () => {
  const changes = Array.from({ length: 48 }, () => 1);
  changes[30] = -5;
  const rows = sumRows(changes);

  assert.deepEqual(detectAnomalies(rows, "sum"), []);
  assert.deepEqual(detectAnomalies(rows, "sum", { increasing: true }), [
    { type: "negative", start: hour(30), end: hour(31) },
  ]);
});

test("a sensor that rounds its total down a little is not a drop", () => {
  const changes = Array.from({ length: 96 }, (_v, i) =>
    i % 6 === 0 ? 1.2 + (i % 5) / 10 : 0
  );
  changes[40] = -0.0015;
  const rows = sumRows(changes);

  assert.equal(rarelyDecreases(rows), true);
  assert.deepEqual(detectAnomalies(rows, "sum", { increasing: true }), []);
});

test("a drop is reported with the hour that gives the total back", () => {
  const changes: number[] = Array.from({ length: 240 }, (_v, i) =>
    i % 24 === 7 ? 30 : 0
  );
  changes[40] = -400;
  changes[60] = 420;
  const rows = sumRows(changes);

  assert.equal(rarelyDecreases(rows), true);
  assert.deepEqual(detectAnomalies(rows, "sum", { increasing: true }), [
    { type: "negative", start: hour(40), end: hour(61) },
  ]);
});

test("a total that often goes down is not one that should only go up", () => {
  const rows = sumRows(Array.from({ length: 48 }, (_v, i) => (i % 3 ? 2 : -1)));

  assert.equal(rarelyDecreases(rows), false);
});

test("a mean only reports its gaps, not a value that looks wrong", () => {
  const rows: HourRow[] = Array.from({ length: 72 }, (_v, i) => {
    const mean = 20 + 2 * Math.sin(((i % 24) / 24) * 2 * Math.PI);
    return { start: hour(i), mean, min: mean - 0.3, max: mean + 0.3 };
  });
  rows[30].max = 85;
  rows.splice(50, 4);

  assert.deepEqual(detectAnomalies(rows, "mean"), [
    { type: "gap", start: hour(50), end: hour(54), missing: 4 },
  ]);
});

const changesOf = (rows: { start: number; change?: number }[]) =>
  new Map(rows.map((row) => [row.start, row.change!]));

test("filling a gap splits what the next hour holds", () => {
  const rows = sumRows([1, null, null, null, 1, 1]);
  const whole = computeSumCorrection({
    rows,
    selection: { start: hour(1), end: hour(5) },
    onlyMissing: true,
    method: "spread",
  });

  assert.deepEqual(
    whole.rows.map((row) => row.start),
    [hour(1), hour(2), hour(3), hour(4)]
  );
  whole.rows.forEach((row) => closeTo(row.change!, 2.5 / 4));

  const part = changesOf(
    computeSumCorrection({
      rows,
      selection: { start: hour(1), end: hour(3) },
      onlyMissing: true,
      method: "spread",
    }).rows
  );
  assert.deepEqual([...part.keys()], [hour(1), hour(2), hour(4)]);
  closeTo(part.get(hour(2))!, 2.5 / 4);
  closeTo(part.get(hour(4))!, 2.5 / 2);
});

test("a gap of several days repeats the last day before it", () => {
  const rows: HourRow[] = [
    { start: hour(-1), change: 1, sum: 10 },
    { start: hour(72), change: 100, sum: 110 },
    { start: hour(73), change: 1, sum: 111 },
  ];
  const earlier = new Map<number, number>();
  for (let i = -24; i < 0; i++) {
    earlier.set(hour(i), i % 24 === -12 ? 3 : 1);
  }
  earlier.set(hour(72), 100);
  const selection = { start: hour(0), end: hour(73) };
  const fill = computeSumCorrection({
    rows,
    selection,
    onlyMissing: true,
    method: "previous_day",
    earlier,
  });

  const filled = changesOf(fill.rows);
  const at = (index: number) => filled.get(hour(index))!;
  assert.equal(filled.size, 73);
  closeTo(at(12) / at(11), 3);
  closeTo(at(36) / at(35), 3);
  closeTo(at(60) / at(59), 3);
  closeTo(at(60), at(12));
  closeTo(at(72), at(0));
  closeTo(
    fill.rows.reduce((sum, row) => sum + row.change!, 0),
    100
  );
  assert.equal(fill.noReference, undefined);

  const alone = computeSumCorrection({
    rows,
    selection,
    onlyMissing: true,
    method: "previous_day",
    earlier: new Map(),
  });
  assert.equal(alone.noReference, true);
  closeTo(alone.rows[30]!.change!, 100 / 73);
});

test("another statistic fills only the hours it has, in its proportions", () => {
  const rows: HourRow[] = [
    { start: hour(8), change: 1, sum: 10 },
    { start: hour(12), change: 5, sum: 15 },
    { start: hour(13), change: 1, sum: 16 },
  ];
  const fill = computeSumCorrection({
    rows,
    selection: { start: hour(9), end: hour(13) },
    onlyMissing: true,
    method: "other",
    reference: new Map([
      [hour(9), 10],
      [hour(11), 30],
      [hour(12), 60],
    ]),
  });

  assert.deepEqual(
    fill.rows.map((row) => row.start),
    [hour(9), hour(11), hour(12)]
  );
  closeTo(fill.rows[0].change!, 0.5);
  closeTo(fill.rows[1].change!, 1.5);
  closeTo(fill.rows[2].change!, 3);
  assert.equal(fill.skipped, 1);
});

test("replacing stored hours keeps their total unless it is changed", () => {
  const rows = sumRows([1, 4, 0, 4, 1, 1]);
  const params = {
    rows,
    selection: { start: hour(1), end: hour(4) },
    onlyMissing: false,
    reference: new Map([
      [hour(1), 1],
      [hour(2), 2],
      [hour(3), 1],
    ]),
  };

  const sameTotal = computeSumCorrection({ ...params, method: "other" });
  assert.deepEqual(
    sameTotal.rows.map((row) => row.change),
    [2, 4, 2]
  );

  const halved = computeSumCorrection({ ...params, method: "other", total: 4 });
  assert.deepEqual(
    halved.rows.map((row) => row.change),
    [1, 2, 1]
  );

  const scaled = computeSumCorrection({ ...params, method: "keep", total: 4 });
  assert.deepEqual(scaled.rows, [
    { start: hour(1), change: 2 },
    { start: hour(3), change: 2 },
  ]);

  const untouched = computeSumCorrection({ ...params, method: "keep" });
  assert.deepEqual(untouched.rows, []);
});

test("with only the missing hours, each gap keeps its own amount", () => {
  const rows = sumRows([1, null, 1, 1, null, null, 1, 1]);
  const selection = { start: hour(0), end: hour(8) };

  const filled = changesOf(
    computeSumCorrection({
      rows,
      selection,
      onlyMissing: true,
      method: "spread",
    }).rows
  );
  assert.deepEqual(
    [...filled.keys()],
    [1, 2, 4, 5, 6].map((index) => hour(index))
  );
  closeTo(filled.get(hour(1))!, 0.75);
  closeTo(filled.get(hour(2))!, 0.75);
  closeTo(filled.get(hour(5))!, 2 / 3);
  closeTo(filled.get(hour(6))!, 2 / 3);

  const doubled = changesOf(
    computeSumCorrection({
      rows,
      selection,
      onlyMissing: true,
      method: "spread",
      total: 10,
    }).rows
  );
  assert.equal(doubled.has(hour(3)), false);
  closeTo(doubled.get(hour(1))!, 1.5);
  closeTo(doubled.get(hour(6))!, 4 / 3);

  const replaced = computeSumCorrection({
    rows,
    selection,
    onlyMissing: false,
    method: "spread",
  }).rows;
  assert.equal(replaced.length, 8);
  replaced.forEach((row) => closeTo(row.change!, 6.5 / 8));
});

test("another sensor is shifted to meet both edges of the gap", () => {
  const reference = new Map<number, HourRow>(
    [20, 21, 22, 23, 24].map((mean, index) => [
      hour(index),
      { start: hour(index), mean, min: mean - 1, max: mean + 1 },
    ])
  );
  reference.delete(hour(2));

  const fill = computeMeanCorrection({
    rows: [
      { start: hour(0), mean: 18 },
      { start: hour(4), mean: 26 },
    ],
    selection: { start: hour(1), end: hour(4) },
    onlyMissing: true,
    method: "other",
    reference,
  });

  assert.deepEqual(
    fill.rows.map((row) => row.start),
    [hour(1), hour(3)]
  );
  closeTo(fill.rows[0].mean!, 21 - 2 + 4 * 0.25);
  closeTo(fill.rows[1].mean!, 23 - 2 + 4 * 0.75);
  closeTo(fill.rows[1].max! - fill.rows[1].mean!, 1);
  assert.equal(fill.skipped, 1);
});

test("another sensor is copied as it is, or shifted within a percentage", () => {
  const rows: HourRow[] = [
    { start: hour(0), mean: 95 },
    { start: hour(4), mean: 95 },
  ];
  const params = {
    rows,
    selection: { start: hour(1), end: hour(4) },
    onlyMissing: true,
    method: "other" as const,
    reference: new Map<number, HourRow>(
      [80, 82, 90, 84, 80].map((mean, index) => [
        hour(index),
        { start: hour(index), mean, min: mean - 2, max: mean + 2 },
      ])
    ),
  };
  const means = (correction: { rows: { mean?: number }[] }) =>
    correction.rows.map((row) => row.mean);

  assert.deepEqual(means(computeMeanCorrection(params)), [97, 105, 99]);
  assert.deepEqual(
    means(computeMeanCorrection({ ...params, adjust: false })),
    [82, 90, 84]
  );

  const limited = computeMeanCorrection({
    ...params,
    limits: { min: 0, max: 100 },
  });
  assert.deepEqual(means(limited), [97, 100, 99]);
  assert.deepEqual(
    limited.rows.map((row) => row.max),
    [99, 100, 100]
  );
});

test("the shift to another sensor does not hang on the hour at the edge", () => {
  const own = [50, 50, 50, 50, 50, 58, 0, 0, 50, 50, 50];
  const rows: HourRow[] = own.map((mean, index) => ({
    start: hour(index),
    mean,
  }));
  const reference = new Map<number, HourRow>(
    own.map((_mean, index) => [hour(index), { start: hour(index), mean: 40 }])
  );
  const means = (start: number) =>
    computeMeanCorrection({
      rows,
      selection: { start: hour(start), end: hour(8) },
      onlyMissing: false,
      method: "other",
      reference,
    }).rows.map((row) => Math.round(row.mean!));

  assert.deepEqual(means(6), [51, 50]);
  assert.deepEqual(means(5), [50, 50, 50]);
});

test("replacing stored hours of a mean leans on the hours around them", () => {
  const rows: HourRow[] = [20, 21, 40, 41, 21, 20].map((mean, index) => ({
    start: hour(index),
    mean,
    min: mean,
    max: mean,
  }));
  const params = {
    rows,
    selection: { start: hour(2), end: hour(4) },
    reference: new Map<number, HourRow>(
      [10, 11, 12, 13, 11, 10].map((mean, index) => [
        hour(index),
        { start: hour(index), mean },
      ])
    ),
  };

  const interpolated = computeMeanCorrection({
    ...params,
    onlyMissing: false,
    method: "interpolate",
  });
  assert.deepEqual(
    interpolated.rows.map((row) => row.mean),
    [21, 21]
  );

  const other = computeMeanCorrection({
    ...params,
    onlyMissing: false,
    method: "other",
  });
  assert.deepEqual(
    other.rows.map((row) => row.mean),
    [22, 23]
  );

  const nothingMissing = computeMeanCorrection({
    ...params,
    onlyMissing: true,
    method: "interpolate",
  });
  assert.deepEqual(nothingMissing.rows, []);
});

test("the preview of a fixed spike shifts every later sum", () => {
  const rows = sumRows([1, 1, 500, 1, 1]);
  const preview = applyPreview(rows, "sum", {
    action: "write",
    rows: [{ start: hour(2), change: 1 }],
  });

  assert.deepEqual(
    preview.rows.map((row) => row.sum),
    [101, 102, 103, 104, 105]
  );
  assert.deepEqual(
    preview.rows.map((row) => row.change),
    [1, 1, 1, 1, 1]
  );
});

test("the preview of a filled gap leaves the sums after it alone", () => {
  const rows = sumRows([1, null, null, 1, 1]);
  const { rows: written } = computeSumCorrection({
    rows,
    selection: { start: hour(1), end: hour(4) },
    onlyMissing: true,
    method: "spread",
  });
  const preview = applyPreview(rows, "sum", { action: "write", rows: written });

  assert.deepEqual(
    preview.rows.map((row) => row.start),
    [0, 1, 2, 3, 4].map((index) => hour(index))
  );
  preview.rows.slice(1, 4).forEach((row) => closeTo(row.change!, 2 / 3));
  closeTo(preview.rows[3].sum!, rows[1].sum!);
  closeTo(preview.rows[4].sum!, rows[2].sum!);
  assert.equal(preview.rows[4].change, 1);
});

test("the suggested statistic follows the target, even with one glitch, and has data in the gap", () => {
  const cycle = (index: number) => Math.sin((index / 24) * 2 * Math.PI);
  const series = (value: (index: number) => number, skip = false) =>
    new Map(
      Array.from({ length: 240 }, (_v, i) => i)
        .filter((i) => !skip || i < 100 || i >= 130)
        .map((i): [number, number] => [hour(i), value(i)])
    );

  const suggestions = suggestStatistics({
    hours: Array.from({ length: 30 }, (_v, i) => hour(100 + i)),
    target: series((i) => 20 + 2 * cycle(i), true),
    candidates: {
      shifted: series((i) =>
        i === 60 ? 85 : 17 + 3 * cycle(i) + (i % 5) / 20
      ),
      opposite: series((i) => 20 - 2 * cycle(i)),
      unrelated: series((i) => 20 + ((i * 7919) % 13) / 13),
      same_gap: series((i) => 20 + 2 * cycle(i), true),
    },
  });

  assert.deepEqual(
    suggestions.map((suggestion) => suggestion.statisticId),
    ["shifted"]
  );
  assert.equal(suggestions[0]!.covered, 30);
  assert.ok(suggestions[0]!.score > 0.95);

  const hours = Array.from({ length: 30 }, (_v, i) => hour(100 + i));
  const target = series((i) => 20 + 2 * cycle(i), true);
  assert.equal(
    followsTarget({ hours, target, other: series((i) => 17 + 3 * cycle(i)) }),
    true
  );
  assert.equal(
    followsTarget({ hours, target, other: series((i) => 55 - i / 40) }),
    false
  );
});

test("keeping the split writes nothing, also for a total that goes down", () => {
  const rows = sumRows([1, 5, -2, 3, 1]);
  const params = {
    rows,
    selection: { start: hour(1), end: hour(4) },
    onlyMissing: false,
    method: "keep" as const,
  };

  assert.deepEqual(computeSumCorrection(params).rows, []);
  assert.deepEqual(
    computeSumCorrection({ ...params, total: 12 }).rows.map(
      (row) => row.change
    ),
    [10, -4, 6]
  );
});

test("a gap that starts before the loaded hours is found with the hour before it", () => {
  const all = sumRows([1, 1, ...Array(30).fill(null), 16, 1, 1, 1]);
  const range = { start: hour(10), end: hour(40) };
  const loaded = all.filter((row) => row.start >= range.start);

  assert.deepEqual(
    detectAnomalies(loaded, "sum").filter((anomaly) => anomaly.type === "gap"),
    []
  );
  assert.deepEqual(detectAnomalies(withNeighbors(loaded, range, all), "sum"), [
    { type: "gap", start: hour(2), end: hour(33), missing: 30 },
  ]);

  const next = all.slice(1);
  assert.equal(
    withNeighbors(next, { start: hour(1), end: hour(40) }, all),
    next
  );
});
