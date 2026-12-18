import { findGaps } from "./anomalies.ts";
import type { HourRow, TimeRange, WriteRow } from "./types.ts";
import { DAY, HOUR, hoursBetween } from "./types.ts";

export type SumMethod = "keep" | "spread" | "previous_day" | "other";
export type MeanMethod = "interpolate" | "previous" | "fixed" | "other";

// How far before a correction the same hour of an earlier day is looked for
export const LOOK_BACK = 7 * DAY;
// Hours on each side of a correction that give the gap to another sensor
export const OFFSET_REACH = DAY;

export interface Scope {
  // Stored hours of the selection
  existing: HourRow[];
  // Hours of the selection without statistics, between stored hours
  missing: number[];
  // Gaps the selection reaches into, whole
  gaps: TimeRange[];
}

export const selectionScope = (
  rows: HourRow[],
  selection: TimeRange
): Scope => {
  const inside = (start: number) =>
    start >= selection.start && start < selection.end;
  const gaps = findGaps(rows).filter(
    (gap) => gap.start < selection.end && gap.end > selection.start
  );
  return {
    existing: rows.filter((row) => inside(row.start)),
    missing: gaps
      .flatMap((gap) => hoursBetween(gap.start, gap.end))
      .filter(inside),
    gaps,
  };
};

const unchanged = (value: number, stored: number) =>
  Math.abs(value - stored) <= 1e-9 * Math.max(1, Math.abs(stored));

// A sum is corrected on the selection and on the hour after each of its
// gaps, which holds everything used during the gap.
const sumRows = (rows: HourRow[], scope: Scope): HourRow[] => {
  const starts = new Set([
    ...scope.existing.map((row) => row.start),
    ...scope.gaps.map((gap) => gap.end),
  ]);
  return rows.filter((row) => starts.has(row.start));
};

export const sumTotal = (rows: HourRow[], selection: TimeRange): number =>
  sumRows(rows, selectionScope(rows, selection)).reduce(
    (sum, row) => sum + (row.change ?? 0),
    0
  );

export interface SumCorrection {
  // Each hour listed gets this change, every other hour keeps its own
  rows: WriteRow[];
  // Missing hours of the selection left empty
  skipped: number;
  // No earlier day had data, so the total was split evenly
  noReference?: boolean;
}

export const computeSumCorrection = (params: {
  rows: HourRow[];
  selection: TimeRange;
  // Stored hours keep their change, apart from the hour after each gap
  onlyMissing: boolean;
  method: SumMethod;
  // New total of the corrected hours, when it changes
  total?: number;
  // Change by hour of this statistic over the days before
  earlier?: Map<number, number>;
  // Change by hour of the other statistic
  reference?: Map<number, number>;
}): SumCorrection => {
  const { rows, selection, method } = params;
  const scope = selectionScope(rows, selection);
  const inside = (start: number) =>
    start >= selection.start && start < selection.end;
  const stored = new Map(
    sumRows(rows, scope).map((row) => [row.start, row.change ?? 0])
  );
  const catchUpOf = new Map<number, number>();
  for (const gap of scope.gaps) {
    for (const hour of hoursBetween(gap.start, gap.end)) {
      catchUpOf.set(hour, gap.end);
    }
  }
  const catchUps = new Set(catchUpOf.values());
  const hours = [...stored.keys(), ...catchUpOf.keys()].sort((a, b) => a - b);
  if (!hours.length || (method === "keep" && params.total === undefined)) {
    return { rows: [], skipped: scope.missing.length };
  }

  const weights = new Map<number, number | undefined>();
  let noReference = false;
  if (method === "previous_day") {
    const corrected = new Set(hours);
    const found = hours.map((hour) => {
      for (let back = hour - DAY; back >= hours[0] - LOOK_BACK; back -= DAY) {
        const change = corrected.has(back)
          ? undefined
          : params.earlier?.get(back);
        if (change !== undefined) {
          return Math.max(0, change);
        }
      }
      return undefined;
    });
    const known = found.filter((value) => value !== undefined);
    noReference = !known.length;
    const fallback = known.length
      ? known.reduce((sum, value) => sum + value, 0) / known.length
      : 1;
    hours.forEach((hour, index) => weights.set(hour, found[index] ?? fallback));
  } else {
    for (const hour of hours) {
      const value =
        method === "spread"
          ? 1
          : method === "keep"
            ? stored.get(hour)
            : params.reference?.get(hour);
      weights.set(
        hour,
        value === undefined || method === "keep" ? value : Math.max(0, value)
      );
    }
  }

  // Hours that share one amount. A stored hour without a weight keeps its
  // change, a missing one stays empty.
  const pools = (
    params.onlyMissing
      ? scope.gaps.map((gap) => [...hoursBetween(gap.start, gap.end), gap.end])
      : [hours]
  ).map((pool) => {
    const members = pool.filter(
      (hour) => catchUps.has(hour) || weights.get(hour) !== undefined
    );
    return {
      members,
      weight: members.reduce((sum, hour) => sum + (weights.get(hour) ?? 0), 0),
      total: members.reduce((sum, hour) => sum + (stored.get(hour) ?? 0), 0),
    };
  });

  const pooled = pools.reduce((sum, pool) => sum + pool.total, 0);
  const current = [...stored.values()].reduce((sum, value) => sum + value, 0);
  const wanted =
    params.total === undefined ? pooled : params.total - (current - pooled);
  const allWeight = pools.reduce((sum, pool) => sum + pool.weight, 0);
  const allMembers = pools.reduce((sum, pool) => sum + pool.members.length, 0);

  const changes = new Map<number, number>();
  for (const pool of pools) {
    const total =
      params.total === undefined
        ? pool.total
        : Math.abs(pooled) > 1e-9
          ? (pool.total * wanted) / pooled
          : allWeight > 0
            ? (wanted * pool.weight) / allWeight
            : (wanted * pool.members.length) / allMembers;
    for (const hour of pool.members) {
      const amount =
        Math.abs(pool.weight) > 1e-9
          ? (total * (weights.get(hour) ?? 0)) / pool.weight
          : total / pool.members.length;
      // A missing hour outside the selection stays in the hour after its gap
      const target =
        stored.has(hour) || inside(hour) ? hour : catchUpOf.get(hour)!;
      changes.set(target, (changes.get(target) ?? 0) + amount);
    }
  }

  const written = [...changes]
    .filter(
      ([hour, change]) =>
        !stored.has(hour) || !unchanged(change, stored.get(hour)!)
    )
    .sort((a, b) => a[0] - b[0])
    .map(([start, change]) => ({ start, change }));
  return {
    rows: written,
    skipped: scope.missing.filter((hour) => !changes.has(hour)).length,
    ...(noReference && written.length ? { noReference } : {}),
  };
};

export interface MeanCorrection {
  rows: WriteRow[];
  // Missing hours of the selection left empty
  skipped: number;
  // The method needs a stored hour before or after, and there is none
  noNeighbors?: boolean;
}

export const computeMeanCorrection = (params: {
  rows: HourRow[];
  selection: TimeRange;
  // Stored hours are left as they are
  onlyMissing: boolean;
  method: MeanMethod;
  fixed?: { mean: number; min?: number; max?: number };
  reference?: Map<number, HourRow>;
  // Shifts the reference by its mean gap to the stored hours around, on by default
  adjust?: boolean;
  // Range the values copied from the reference stay in, a percentage for example
  limits?: { min: number; max: number };
}): MeanCorrection => {
  const { rows, selection, method, fixed } = params;
  const scope = selectionScope(rows, selection);
  const known = rows.filter((row) => row.mean != null);
  const byStart = new Map(known.map((row) => [row.start, row]));
  const inside = (start: number) =>
    start >= selection.start && start < selection.end;

  const blocks = params.onlyMissing
    ? scope.gaps.map((gap) => ({
        hours: hoursBetween(gap.start, gap.end).filter(inside),
        before: byStart.get(gap.start - HOUR),
        after: byStart.get(gap.end),
      }))
    : [
        {
          hours: [
            ...scope.existing.map((row) => row.start),
            ...scope.missing,
          ].sort((a, b) => a - b),
          before: known.filter((row) => row.start < selection.start).pop(),
          after: known.find((row) => row.start >= selection.end),
        },
      ];

  const low = known.reduce(
    (value, row) => Math.min(value, row.min ?? row.mean!),
    params.limits?.min ?? -Infinity
  );
  const high = known.reduce(
    (value, row) => Math.max(value, row.max ?? row.mean!),
    params.limits?.max ?? Infinity
  );
  const limit = (value: number) =>
    params.limits ? Math.min(high, Math.max(low, value)) : value;

  const offsetFrom = (edge: HourRow | undefined, step: number) => {
    if (params.adjust === false) {
      return 0;
    }
    let total = 0;
    let count = 0;
    for (let reach = 0; edge && reach < OFFSET_REACH; reach += HOUR) {
      const start = edge.start + step * reach;
      const own = byStart.get(start)?.mean;
      const other = params.reference?.get(start)?.mean;
      if (own != null && other != null) {
        total += own - other;
        count++;
      }
    }
    return count ? total / count : undefined;
  };

  const written: WriteRow[] = [];
  let noNeighbors = false;
  for (const { hours, before, after } of blocks) {
    const progress = (hour: number) =>
      before && after
        ? (hour - before.start) / (after.start - before.start)
        : 0;
    if (
      hours.length &&
      ((method === "previous" && !before) ||
        (method === "interpolate" && !(before && after)))
    ) {
      noNeighbors = true;
      continue;
    }
    const offsetBefore = offsetFrom(before, -1) ?? offsetFrom(after, 1) ?? 0;
    const offsetAfter = offsetFrom(after, 1) ?? offsetBefore;
    for (const start of hours) {
      if (method === "fixed") {
        if (fixed) {
          written.push({
            start,
            mean: fixed.mean,
            min: Math.min(fixed.min ?? fixed.mean, fixed.mean),
            max: Math.max(fixed.max ?? fixed.mean, fixed.mean),
          });
        }
      } else if (method === "previous") {
        written.push({ start, mean: before!.mean! });
      } else if (method === "interpolate") {
        written.push({
          start,
          mean:
            before!.mean! + (after!.mean! - before!.mean!) * progress(start),
        });
      } else {
        const other = params.reference?.get(start);
        if (other?.mean == null) {
          continue;
        }
        const offset =
          offsetBefore + (offsetAfter - offsetBefore) * progress(start);
        written.push({
          start,
          mean: limit(other.mean + offset),
          min: limit((other.min ?? other.mean) + offset),
          max: limit((other.max ?? other.mean) + offset),
        });
      }
    }
  }

  const hours = new Set(written.map((row) => row.start));
  return {
    rows: written.filter((row) => {
      const stored = byStart.get(row.start);
      return (
        !stored ||
        !unchanged(row.mean!, stored.mean!) ||
        !unchanged(row.min ?? row.mean!, stored.min ?? stored.mean!) ||
        !unchanged(row.max ?? row.mean!, stored.max ?? stored.mean!)
      );
    }),
    skipped: scope.missing.filter((hour) => !hours.has(hour)).length,
    ...(noNeighbors ? { noNeighbors } : {}),
  };
};
