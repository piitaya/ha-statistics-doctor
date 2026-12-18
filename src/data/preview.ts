import type { HourRow, Operation, StatisticKind } from "./types.ts";

export interface Preview {
  rows: HourRow[];
  touched: Set<number>;
}

// The rows as they will be once the operation is applied
export const applyPreview = (
  rows: HourRow[],
  kind: StatisticKind,
  operation: Operation
): Preview => {
  const touched = new Set<number>();

  if (operation.action === "delete") {
    const kept = rows
      .filter(
        (row) => row.start < operation.start || row.start >= operation.end
      )
      .map((row) => ({ ...row }));
    if (kind === "sum") {
      recomputeChanges(kept);
    }
    return { rows: kept, touched };
  }

  const byStart = new Map(rows.map((row) => [row.start, { ...row }]));
  const writes = [...operation.rows].sort((a, b) => a.start - b.start);

  if (kind === "mean") {
    for (const write of writes) {
      touched.add(write.start);
      byStart.set(write.start, {
        ...byStart.get(write.start),
        start: write.start,
        mean: write.mean,
        min: write.min ?? write.mean,
        max: write.max ?? write.mean,
      });
    }
    return { rows: sorted(byStart), touched };
  }

  const changes = new Map(writes.map((write) => [write.start, write.change!]));
  const result: HourRow[] = [];
  let shift = 0;
  let storedSum = 0;
  for (const start of [...new Set([...byStart.keys(), ...changes.keys()])].sort(
    (a, b) => a - b
  )) {
    const row = byStart.get(start);
    const change = changes.get(start);
    if (change !== undefined) {
      touched.add(start);
      shift += change - (row?.change ?? 0);
    }
    if (!row) {
      result.push({ start, change, sum: storedSum + shift });
      continue;
    }
    storedSum = row.sum ?? storedSum;
    result.push({
      ...row,
      change: change ?? row.change,
      sum: row.sum == null ? row.sum : row.sum + shift,
    });
  }
  return { rows: result, touched };
};

const sorted = (byStart: Map<number, HourRow>) =>
  [...byStart.values()].sort((a, b) => a.start - b.start);

const recomputeChanges = (rows: HourRow[]) => {
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].sum != null && rows[i - 1].sum != null) {
      rows[i].change = rows[i].sum! - rows[i - 1].sum!;
    }
  }
};
