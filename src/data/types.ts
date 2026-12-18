export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export type StatisticKind = "sum" | "mean";

export interface HourRow {
  start: number;
  change?: number | null;
  sum?: number | null;
  state?: number | null;
  mean?: number | null;
  min?: number | null;
  max?: number | null;
}

export interface TimeRange {
  start: number;
  end: number;
}

export type AnomalyType = "gap" | "negative" | "spike";

export interface Anomaly extends TimeRange {
  type: AnomalyType;
  // Missing hours of a gap. For a sum the range also holds the hour after
  // them, which carries everything used during the gap.
  missing?: number;
}

export interface WriteRow {
  start: number;
  change?: number;
  mean?: number;
  min?: number;
  max?: number;
}

// Each hour of a write gets these values, whether it has statistics or not
export type Operation =
  | { action: "write"; rows: WriteRow[] }
  | { action: "delete"; start: number; end: number };

export const floorHour = (time: number) => Math.floor(time / HOUR) * HOUR;

export const ceilHour = (time: number) => Math.ceil(time / HOUR) * HOUR;

export const hoursBetween = (start: number, end: number): number[] => {
  const hours: number[] = [];
  for (let time = start; time < end; time += HOUR) {
    hours.push(time);
  }
  return hours;
};
