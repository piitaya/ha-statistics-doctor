import type { HourRow, StatisticKind, TimeRange } from "./types";
import { HOUR } from "./types";

export interface History {
  first: number | null;
  last: number | null;
  count: number;
}

export interface Summary {
  hours: number;
  expected: number;
  total?: number;
  min?: number;
  mean?: number;
  max?: number;
}

// Hours before the first data or after the last one are not expected, so a
// period that runs into the future does not look like it has missing hours.
export const summarize = (
  rows: HourRow[],
  kind: StatisticKind,
  range: TimeRange,
  history?: History
): Summary => {
  const start = Math.max(range.start, history?.first ?? range.start);
  const end = Math.min(
    range.end,
    history?.last != null ? history.last + HOUR : range.end
  );
  const inside = rows.filter(
    (row) =>
      row.start >= range.start &&
      row.start < range.end &&
      (kind === "sum" ? row.change != null : row.mean != null)
  );
  const summary: Summary = {
    hours: inside.length,
    expected: Math.max(inside.length, Math.round((end - start) / HOUR)),
  };
  if (!inside.length) {
    return summary;
  }
  if (kind === "sum") {
    summary.total = inside.reduce((total, row) => total + row.change!, 0);
    return summary;
  }
  summary.mean =
    inside.reduce((total, row) => total + row.mean!, 0) / inside.length;
  summary.min = Math.min(...inside.map((row) => row.min ?? row.mean!));
  summary.max = Math.max(...inside.map((row) => row.max ?? row.mean!));
  return summary;
};
