import { DAY, HOUR } from "./types.ts";

export const SUGGEST_REACH = 7 * DAY;
const MIN_COMMON_HOURS = 24;
const MIN_SCORE = 0.8;
const MAX_SUGGESTIONS = 3;

export interface Suggestion {
  statisticId: string;
  // How closely it moves with the statistic to fill, from 0 to 1
  score: number;
  // Hours to correct it has a value for
  covered: number;
  missing: number;
}

const ranks = (values: number[]): number[] => {
  const order = values
    .map((value, index) => ({ value, index }))
    .sort((a, b) => a.value - b.value);
  const result = new Array<number>(values.length);
  let from = 0;
  while (from < order.length) {
    let to = from;
    while (to + 1 < order.length && order[to + 1].value === order[from].value) {
      to++;
    }
    for (let i = from; i <= to; i++) {
      result[order[i].index] = (from + to) / 2;
    }
    from = to + 1;
  }
  return result;
};

// Compares the order of the values, not the values: one hour that is far off
// in either statistic then barely changes the result.
const correlation = (values: [number, number][]): number | undefined => {
  const ranksA = ranks(values.map((pair) => pair[0]));
  const ranksB = ranks(values.map((pair) => pair[1]));
  const pairs = ranksA.map((rank, index): [number, number] => [
    rank,
    ranksB[index],
  ]);
  const count = pairs.length;
  const meanA = pairs.reduce((sum, pair) => sum + pair[0], 0) / count;
  const meanB = pairs.reduce((sum, pair) => sum + pair[1], 0) / count;
  let both = 0;
  let spreadA = 0;
  let spreadB = 0;
  for (const [a, b] of pairs) {
    both += (a - meanA) * (b - meanB);
    spreadA += (a - meanA) ** 2;
    spreadB += (b - meanB) ** 2;
  }
  return spreadA > 0 && spreadB > 0
    ? both / Math.sqrt(spreadA * spreadB)
    : undefined;
};

const comparedHours = (
  hours: number[],
  target: Map<number, number>
): [number, number][] => {
  const corrected = new Set(hours);
  const start = Math.min(...hours) - SUGGEST_REACH;
  const end = Math.max(...hours) + SUGGEST_REACH + HOUR;
  return [...target].filter(
    ([hour]) => hour >= start && hour < end && !corrected.has(hour)
  );
};

const scoreOf = (
  compared: [number, number][],
  values: Map<number, number>
): number | undefined => {
  const pairs = compared
    .filter(([hour]) => values.has(hour))
    .map(([hour, value]): [number, number] => [value, values.get(hour)!]);
  return pairs.length >= MIN_COMMON_HOURS ? correlation(pairs) : undefined;
};

// Whether another statistic moves with the target around the hours to
// correct. Undefined when they share too few hours to tell.
export const followsTarget = (params: {
  hours: number[];
  target: Map<number, number>;
  other: Map<number, number>;
}): boolean | undefined => {
  if (!params.hours.length) {
    return undefined;
  }
  const score = scoreOf(
    comparedHours(params.hours, params.target),
    params.other
  );
  return score === undefined ? undefined : score >= MIN_SCORE;
};

// Ranks other statistics by how they move with the target around the hours
// to correct. Values are hourly means.
export const suggestStatistics = (params: {
  // Hours to correct: the target is not compared on them
  hours: number[];
  target: Map<number, number>;
  candidates: Record<string, Map<number, number>>;
}): Suggestion[] => {
  const { hours, target, candidates } = params;
  if (!hours.length) {
    return [];
  }
  const compared = comparedHours(hours, target);

  return Object.entries(candidates)
    .map(([statisticId, values]) => {
      const covered = hours.filter((hour) => values.has(hour)).length;
      const score = scoreOf(compared, values);
      return {
        statisticId,
        score: score ?? 0,
        covered,
        missing: hours.length,
      };
    })
    .filter((suggestion) => suggestion.covered && suggestion.score >= MIN_SCORE)
    .sort(
      (a, b) => b.score * b.covered - a.score * a.covered || b.score - a.score
    )
    .slice(0, MAX_SUGGESTIONS);
};
