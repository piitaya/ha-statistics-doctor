import type { Anomaly, HourRow, StatisticKind, TimeRange } from "./types.ts";
import { DAY, HOUR } from "./types.ts";

const SPIKE_WINDOW = 3.5 * DAY;
const SPIKE_MIN_SAMPLES = 12;
const SPIKE_FACTOR = 10;
const PEAK_RANK = 3;
const PEAK_FACTOR = 3;
const MIN_CHANGES = 10;
const MAX_DROP_SHARE = 0.1;
const MIN_DROP_SHARE = 0.1;
const RECOVERY_REACH = 7 * DAY;
const RECOVERY_SHARE = 0.8;
const FLAT = 1e-6;
const MAX_FLAT_SHARE = 0.2;

const quantile = (sorted: number[], q: number): number => {
  const position = (sorted.length - 1) * q;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low);
};

const sortedCopy = (values: number[]) => [...values].sort((a, b) => a - b);

// A drop far smaller than the usual change is the sensor rounding its value
const dropLimit = (rows: HourRow[]): number => {
  const positive = sortedCopy(
    rows.filter((row) => (row.change ?? 0) > 0).map((row) => row.change!)
  );
  return positive.length ? quantile(positive, 0.5) * MIN_DROP_SHARE : 0;
};

const isDrop = (row: HourRow, limit: number): boolean =>
  row.change! < -Math.max(limit, 1e-6 * Math.max(1, Math.abs(row.sum ?? 0)));

const isFlat = (row: HourRow): boolean =>
  row.change != null && Math.abs(row.change) < FLAT;

// A total that goes down this rarely is one that should only go up
export const rarelyDecreases = (rows: HourRow[]): boolean => {
  const limit = dropLimit(rows);
  let up = 0;
  let down = 0;
  for (const row of rows) {
    if (row.change == null) {
      continue;
    }
    if (isDrop(row, limit)) {
      down++;
    } else if (row.change > 0) {
      up++;
    }
  }
  return up + down >= MIN_CHANGES && down <= (up + down) * MAX_DROP_SHARE;
};

// Hours without a row between two hours that have one
export const findGaps = (rows: HourRow[]): TimeRange[] => {
  const gaps: TimeRange[] = [];
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].start - rows[i - 1].start > HOUR) {
      gaps.push({ start: rows[i - 1].start + HOUR, end: rows[i].start });
    }
  }
  return gaps;
};

// A gap that runs past the loaded hours is only seen with the stored hour on
// its other side: adds it from the whole history when it is not the next hour
export const withNeighbors = (
  rows: HourRow[],
  range: TimeRange,
  all: HourRow[]
): HourRow[] => {
  let before: HourRow | undefined;
  let after: HourRow | undefined;
  for (const row of all) {
    if (row.start < range.start) {
      before = row;
    } else if (row.start >= range.end) {
      after = row;
      break;
    }
  }
  const first = rows.length ? rows[0].start : range.end;
  const last = rows.length ? rows[rows.length - 1].start : range.start - HOUR;
  const head = before && first - before.start > HOUR ? [before] : [];
  const tail = after && after.start - last > HOUR ? [after] : [];
  return head.length || tail.length ? [...head, ...rows, ...tail] : rows;
};

const mergeHours = (anomalies: Anomaly[]): Anomaly[] => {
  const merged: Anomaly[] = [];
  for (const anomaly of [...anomalies].sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.type === anomaly.type &&
      last.type !== "gap" &&
      last.end === anomaly.start
    ) {
      last.end = anomaly.end;
    } else {
      merged.push({ ...anomaly });
    }
  }
  return merged;
};

// catchUps: the hour after each gap, with the number of hours it stands for
const detectSum = (
  rows: HourRow[],
  catchUps: Map<number, number>,
  increasing: boolean
): Anomaly[] => {
  const anomalies: Anomaly[] = [];
  const usable = rows.filter(
    (row) => row.change != null && !catchUps.has(row.start)
  );
  const changed = rows.filter((row) => row.change != null);
  const flatHours = usable.filter(isFlat).length;
  const limit = dropLimit(changed);
  const recoveries = new Set<number>();
  // The hour that gives back what a drop took, when there is one
  const recoveryOf = (index: number): HourRow | undefined => {
    const drop = changed[index];
    for (let next = index + 1; next < changed.length; next++) {
      const row = changed[next];
      if (row.start > drop.start + RECOVERY_REACH || isDrop(row, limit)) {
        return undefined;
      }
      if (row.change! >= -drop.change! * RECOVERY_SHARE) {
        return row;
      }
    }
    return undefined;
  };
  let low = 0;
  let high = 0;
  for (const [index, row] of changed.entries()) {
    if (recoveries.has(row.start)) {
      continue;
    }
    while (
      high < usable.length &&
      usable[high].start <= row.start + SPIKE_WINDOW
    ) {
      high++;
    }
    while (low < high && usable[low].start < row.start - SPIKE_WINDOW) {
      low++;
    }
    const change = row.change! / (catchUps.get(row.start) ?? 1);
    if (isDrop(row, limit)) {
      if (increasing) {
        const recovery = recoveryOf(index);
        if (recovery) {
          recoveries.add(recovery.start);
        }
        anomalies.push({
          type: "negative",
          start: row.start,
          end: (recovery ?? row).start + HOUR,
        });
      }
      continue;
    }
    const around = sortedCopy(
      usable
        .slice(low, high)
        .filter((other) => other !== row && other.change! > 0)
        .map((other) => other.change!)
    );
    if (around.length < SPIKE_MIN_SAMPLES) {
      continue;
    }
    const reference = quantile(around, 0.95);
    // A peak that comes back, like a daily cycle, is not a spike: it also has
    // to stand well above the other peaks around it
    const peak = around[around.length - PEAK_RANK];
    if (
      reference > 0 &&
      change > SPIKE_FACTOR * reference &&
      change > PEAK_FACTOR * peak
    ) {
      let first = index;
      while (
        first > 0 &&
        isFlat(changed[first - 1]) &&
        changed[first].start - changed[first - 1].start === HOUR
      ) {
        first--;
      }
      // Hours at zero only belong to the spike when they are unusual for
      // this statistic
      const run = index - first;
      const unusual =
        flatHours - run <= (usable.length - run - 1) * MAX_FLAT_SHARE;
      anomalies.push({
        type: "spike",
        start: (unusual ? changed[first] : row).start,
        end: row.start + HOUR,
      });
    }
  }
  return anomalies;
};

export const detectAnomalies = (
  rows: HourRow[],
  kind: StatisticKind,
  options: { increasing?: boolean } = {}
): Anomaly[] => {
  const gaps = findGaps(rows);
  const anomalies: Anomaly[] = gaps.map((gap) => ({
    type: "gap",
    start: gap.start,
    end: kind === "sum" ? gap.end + HOUR : gap.end,
    missing: (gap.end - gap.start) / HOUR,
  }));
  if (kind === "sum") {
    anomalies.push(
      ...detectSum(
        rows,
        new Map(gaps.map((gap) => [gap.end, (gap.end - gap.start) / HOUR + 1])),
        options.increasing ?? false
      )
    );
  }
  return mergeHours(anomalies);
};
