import type { PropertyValues, TemplateResult } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators";
import { fireEvent } from "../../homeassistant-frontend/src/common/dom/fire_event";
import { formatDateShort } from "../../homeassistant-frontend/src/common/datetime/format_date";
import { formatNumber } from "../../homeassistant-frontend/src/common/number/format_number";
import "../../homeassistant-frontend/src/components/chart/ha-chart-base";
import type {
  ChartTimeRange,
  HaChartBase,
} from "../../homeassistant-frontend/src/components/chart/ha-chart-base";
import type {
  HaECOption,
  HaECSeries,
} from "../../homeassistant-frontend/src/resources/echarts/echarts";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";
import { formatHourRange, formatValue } from "../data/format";
import type { Preview } from "../data/preview";
import type {
  Anomaly,
  AnomalyType,
  HourRow,
  StatisticKind,
  TimeRange,
} from "../data/types";
import { ceilHour, DAY, floorHour, HOUR, hoursBetween } from "../data/types";
import { localize } from "../localize";

export type ChartView = "hourly" | "cumulative";

export type ChartGrouping = "auto" | "hour" | "day";

interface Colors {
  primary: string;
  error: string;
  warning: string;
  success: string;
  muted: string;
}

const DAILY_SPAN = 45 * DAY;
const FOCUS_RATIO = 200;
// The axis is only cut for a value this far beyond the normal ones
const CUT_RATIO = 0.5;
const FOCUS_MARGIN = DAY;
const MAX_PREVIEW_DOTS = 12;

const startOfDay = (time: number): number => {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
};

const nextDay = (dayStart: number): number => {
  const date = new Date(dayStart);
  date.setDate(date.getDate() + 1);
  return date.getTime();
};

const aggregateDays = (rows: HourRow[], kind: StatisticKind): HourRow[] => {
  const days: HourRow[] = [];
  let day: HourRow | undefined;
  let dayEnd = -Infinity;
  let means = 0;
  for (const row of rows) {
    if (row.start >= dayEnd) {
      const start = startOfDay(row.start);
      dayEnd = nextDay(start);
      day = { start };
      means = 0;
      days.push(day);
    }
    if (kind === "sum") {
      if (row.change != null) {
        day!.change = (day!.change ?? 0) + row.change;
      }
      if (row.sum != null) {
        day!.sum = row.sum;
      }
    } else if (row.mean != null) {
      day!.mean = ((day!.mean ?? 0) * means + row.mean) / (means + 1);
      means++;
      day!.min = Math.min(day!.min ?? Infinity, row.min ?? row.mean);
      day!.max = Math.max(day!.max ?? -Infinity, row.max ?? row.mean);
    }
  }
  return days;
};

@customElement("sd-chart")
export class SdChart extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property() public kind: StatisticKind = "sum";

  @property() public view: ChartView = "hourly";

  @property({ attribute: false }) public rows: HourRow[] = [];

  @property({ attribute: false }) public preview?: Preview;

  @property({ attribute: false }) public anomalies: Anomaly[] = [];

  @property({ attribute: false }) public selection?: TimeRange;

  @property({ type: Number }) public start!: number;

  @property({ type: Number }) public end!: number;

  @property() public unit?: string;

  @property() public grouping: ChartGrouping = "auto";

  @property() public height = "320px";

  @state() private _series: HaECSeries = [];

  @state() private _options?: HaECOption;

  @query("ha-chart-base") private _chart?: HaChartBase;

  private _zoom: [number, number] = [0, 100];

  private _previousZoom?: [number, number];

  private _daily = false;

  // Hours drawn while zoomed in, wider than what is visible
  private _built?: TimeRange;

  private _step = HOUR;

  private _before: HourRow[] = [];

  private _shown: HourRow[] = [];

  private _beforeByStart = new Map<number, HourRow>();

  private _shownByStart = new Map<number, HourRow>();

  private _touched = new Set<number>();

  private _flagged = new Map<number, AnomalyType>();

  // Zooms on a range with room around it, until restoreZoom is called.
  // Unless always is set, only when the range is too small to be seen.
  public focusRange(range: TimeRange, always = false) {
    const visible = this._visible();
    const span = visible.end - visible.start;
    const length = range.end - range.start;
    const inside = range.start >= visible.start && range.end <= visible.end;
    const margin = Math.max(FOCUS_MARGIN, length);
    const target = {
      start: Math.max(this.start, range.start - margin),
      end: Math.min(this.end, range.end + margin),
    };
    if (
      inside &&
      (always
        ? target.end - target.start >= span * 0.8
        : length * FOCUS_RATIO >= span)
    ) {
      return;
    }
    this._previousZoom ??= this._zoom;
    this._chart?.zoom(this._percent(target.start), this._percent(target.end));
  }

  public keepZoom() {
    this._previousZoom = undefined;
  }

  public restoreZoom() {
    if (this._previousZoom) {
      this._chart?.zoom(...this._previousZoom);
      this._previousZoom = undefined;
    }
  }

  private _percent(time: number): number {
    return Math.min(
      100,
      Math.max(0, ((time - this.start) / (this.end - this.start)) * 100)
    );
  }

  private _visible(): TimeRange {
    const span = this.end - this.start;
    return {
      start: this.start + (span * this._zoom[0]) / 100,
      end: this.start + (span * this._zoom[1]) / 100,
    };
  }

  protected willUpdate(changedProps: PropertyValues<this>) {
    const periodChanged = changedProps.has("start") || changedProps.has("end");
    if (periodChanged) {
      this._zoom = [0, 100];
      this._previousZoom = undefined;
    }
    if (
      !this._options ||
      periodChanged ||
      changedProps.has("rows") ||
      changedProps.has("preview") ||
      changedProps.has("anomalies") ||
      changedProps.has("unit") ||
      changedProps.has("view") ||
      changedProps.has("grouping") ||
      changedProps.has("kind") ||
      (changedProps.has("hass") &&
        changedProps.get("hass")?.themes !== this.hass.themes)
    ) {
      this._build();
    }
  }

  protected updated(changedProps: PropertyValues<this>) {
    if (
      (changedProps.has("start") && changedProps.get("start") !== undefined) ||
      (changedProps.has("end") && changedProps.get("end") !== undefined)
    ) {
      this._chart?.zoom(0, 100, true);
    }
  }

  protected render() {
    return html`
      <ha-chart-base
        .data=${this._series}
        .options=${this._options}
        .height=${this.height}
        .highlight=${this.selection}
        .snapSelection=${this._snapSelection}
        select-mode="range"
        zoom-slider="always"
        @chart-select=${this._chartSelect}
        @chart-zoom=${this._zoomChanged}
      ></ha-chart-base>
    `;
  }

  private _zoomChanged(ev: CustomEvent<{ start: number; end: number }>) {
    this._zoom = [ev.detail.start, ev.detail.end];
    const visible = this._visible();
    const daily = this._isDaily(visible.end - visible.start);
    if (
      daily !== this._daily ||
      (!daily &&
        this._built &&
        (visible.start < this._built.start || visible.end > this._built.end))
    ) {
      this._build();
    }
  }

  private _isDaily(span: number): boolean {
    return (
      this.grouping === "day" || (this.grouping === "auto" && span > DAILY_SPAN)
    );
  }

  private _build() {
    const visible = this._visible();
    const span = visible.end - visible.start;
    const daily = this._isDaily(span);
    if (daily !== this._daily) {
      this._daily = daily;
      fireEvent(this, "daily-changed", { value: daily });
    }
    this._step = this._daily ? DAY : HOUR;
    const after = this.preview?.rows ?? this.rows;
    this._touched = new Set<number>();
    this._flagged = new Map<number, AnomalyType>();
    const key = this._daily ? startOfDay : (hour: number) => hour;

    if (this._daily) {
      this._built = undefined;
      this._before = aggregateDays(this.rows, this.kind);
      this._shown = this.preview
        ? aggregateDays(after, this.kind)
        : this._before;
    } else {
      const built = { start: visible.start - span, end: visible.end + span };
      const inBuilt = (row: HourRow) =>
        row.start >= built.start && row.start < built.end;
      this._built = built;
      this._before = this.rows.filter(inBuilt);
      this._shown = this.preview ? after.filter(inBuilt) : this._before;
    }
    this._beforeByStart = new Map(this._before.map((row) => [row.start, row]));
    this._shownByStart = this.preview
      ? new Map(this._shown.map((row) => [row.start, row]))
      : this._beforeByStart;
    this.preview?.touched.forEach((hour) => this._touched.add(key(hour)));
    for (const anomaly of this.anomalies) {
      if (anomaly.type === "gap") {
        const catchUp = key(anomaly.end - HOUR);
        if (this.kind === "sum" && !this._flagged.has(catchUp)) {
          this._flagged.set(catchUp, "gap");
        }
        continue;
      }
      for (const hour of hoursBetween(anomaly.start, anomaly.end)) {
        this._flagged.set(key(hour), anomaly.type);
      }
    }
    this._series = this._buildSeries();
    this._options = this._buildOptions();
  }

  private _snapSelection = (range: ChartTimeRange): ChartTimeRange => {
    if (this._daily) {
      const start = startOfDay(range.start);
      const lastDay = startOfDay(range.end);
      return {
        start,
        end: Math.max(
          nextDay(start),
          lastDay === range.end ? lastDay : nextDay(lastDay)
        ),
      };
    }
    const start = floorHour(range.start);
    return {
      start,
      end: Math.max(start + HOUR, ceilHour(range.end)),
    };
  };

  private _chartSelect(ev: CustomEvent<ChartTimeRange>) {
    ev.stopPropagation();
    const { start, end } = ev.detail;
    fireEvent(this, "range-selected", {
      value: ev.detail,
      single: end === (this._daily ? nextDay(start) : start + HOUR),
    });
  }

  private _colors(): Colors {
    const style = getComputedStyle(this);
    const read = (name: string) => style.getPropertyValue(name).trim();
    return {
      primary: read("--primary-color"),
      error: read("--error-color"),
      warning: read("--warning-color"),
      success: read("--success-color"),
      muted: read("--secondary-text-color"),
    };
  }

  private _buildSeries(): HaECSeries {
    const colors = this._colors();
    const shown = this._shown;
    const flagColor = (hour: number) => {
      if (this._touched.has(hour)) {
        return colors.success;
      }
      const type = this._flagged.get(hour);
      return type === undefined
        ? undefined
        : type === "gap"
          ? colors.warning
          : colors.error;
    };

    const series =
      this.kind === "mean"
        ? this._meanSeries(shown, colors, flagColor)
        : this.view === "cumulative"
          ? this._cumulativeSeries(shown, colors)
          : this._hourlySeries(shown, colors, flagColor);

    series.push({
      id: "gaps",
      type: "line",
      data: [],
      silent: true,
      markArea: {
        silent: true,
        itemStyle: { color: colors.warning, opacity: 0.18 },
        data: this.anomalies
          .filter((anomaly) => anomaly.type === "gap")
          .map((gap) => [
            { xAxis: gap.start },
            { xAxis: gap.start + (gap.missing ?? 0) * HOUR },
          ]),
      },
    });
    return series;
  }

  private _hourlySeries(
    shown: HourRow[],
    colors: Colors,
    flagColor: (hour: number) => string | undefined
  ): HaECSeries {
    const shownByStart = this._shownByStart;
    const half = this._step / 2;
    const ghosts = this.preview
      ? this._before.filter((row) => {
          const after = shownByStart.get(row.start);
          return (
            row.change != null &&
            (!after || Math.abs((after.change ?? 0) - row.change) > 1e-9)
          );
        })
      : [];

    const bounds = this._yBounds();
    const bar = (row: HourRow, color: string, labelled: boolean) => ({
      id: String(row.start),
      value: [row.start + half, this._clamp(row.change!, bounds)],
      label: labelled ? this._cutLabel(row.change!, bounds, color) : undefined,
    });

    const series: unknown[] = [
      {
        id: "main",
        type: "bar",
        name: localize(this.hass, "detail.series.change"),
        barMaxWidth: 28,
        z: 2,
        itemStyle: { borderRadius: [2, 2, 0, 0] },
        data: shown
          .filter((row) => row.change != null)
          .map((row) => {
            const color = flagColor(row.start) ?? colors.primary;
            return { ...bar(row, color, true), itemStyle: { color } };
          }),
      },
      {
        id: "before",
        type: "bar",
        barMaxWidth: 28,
        barGap: "-100%",
        silent: true,
        z: 1,
        itemStyle: { borderRadius: [2, 2, 0, 0] },
        data: ghosts.map((row) => {
          const after = shownByStart.get(row.start)?.change;
          return {
            ...bar(
              row,
              colors.muted,
              after == null || this._clamp(after, bounds) === after
            ),
            itemStyle: {
              color: after === undefined ? colors.error : colors.muted,
              opacity: 0.3,
            },
          };
        }),
      },
    ];
    return series as HaECSeries;
  }

  private _clamp(value: number, bounds: { min?: number; max?: number }) {
    return Math.min(
      bounds.max ?? Infinity,
      Math.max(bounds.min ?? -Infinity, value)
    );
  }

  // Real value of a bar or point that the axis cuts
  private _cutLabel(
    value: number,
    bounds: { min?: number; max?: number },
    color: string
  ) {
    const above = bounds.max !== undefined && value > bounds.max;
    const below = bounds.min !== undefined && value < bounds.min;
    if (!above && !below) {
      return undefined;
    }
    return {
      show: true,
      position: above ? "top" : "bottom",
      distance: 4,
      color,
      fontSize: 12,
      formatter: () =>
        `${above ? "↑" : "↓"} ${formatValue(this.hass, value, this.unit)}`,
    };
  }

  private _cumulativeSeries(shown: HourRow[], colors: Colors): HaECSeries {
    const points = (rows: HourRow[]) =>
      rows
        .filter((row) => row.sum != null)
        .map((row) => ({
          id: String(row.start),
          value: [row.start + this._step, row.sum!],
        }));
    const series: unknown[] = [
      {
        id: "main",
        type: "line",
        name: localize(this.hass, "detail.series.sum"),
        showSymbol: false,
        z: 2,
        lineStyle: { width: 2, color: colors.primary },
        itemStyle: { color: colors.primary },
        data: points(shown),
      },
      {
        id: "before",
        type: "line",
        showSymbol: false,
        silent: true,
        z: 1,
        lineStyle: { width: 1.5, type: "dashed", color: colors.muted },
        itemStyle: { color: colors.muted },
        data: this.preview ? points(this._before) : [],
      },
    ];
    return series as HaECSeries;
  }

  private _meanSeries(
    shown: HourRow[],
    colors: Colors,
    flagColor: (hour: number) => string | undefined
  ): HaECSeries {
    const step = this._step;
    const half = step / 2;
    const line = (rows: HourRow[], read: (row: HourRow) => number | null) => {
      const points: { id: string; value: [number, number | null] }[] = [];
      rows.forEach((row, index) => {
        if (index > 0 && row.start - rows[index - 1].start > step * 1.2) {
          const before = rows[index - 1].start;
          points.push({ id: `gap-${before}`, value: [before + step, null] });
        }
        points.push({
          id: String(row.start),
          value: [row.start + half, read(row)],
        });
      });
      return points;
    };
    const usable = shown.filter((row) => row.mean != null);
    const bounds = this._yBounds();
    const touched = usable.filter((row) => this._touched.has(row.start));
    const dotted = (row: HourRow) =>
      touched.length <= MAX_PREVIEW_DOTS ||
      !this._touched.has(row.start) ||
      (!this._touched.has(row.start - step) &&
        !this._touched.has(row.start + step));
    const band = {
      type: "line",
      stack: "band",
      silent: true,
      showSymbol: false,
      lineStyle: { opacity: 0 },
      z: 1,
    };

    const series: unknown[] = [
      {
        id: "main",
        type: "line",
        name: localize(this.hass, "detail.series.mean"),
        showSymbol: false,
        z: 3,
        lineStyle: { width: 2, color: colors.primary },
        itemStyle: { color: colors.primary },
        data: line(usable, (row) => row.mean!),
      },
      {
        ...band,
        id: "min",
        data: line(usable, (row) => row.min ?? row.mean!),
      },
      {
        ...band,
        id: "max",
        areaStyle: { color: colors.primary, opacity: 0.15 },
        data: line(
          usable,
          (row) => (row.max ?? row.mean!) - (row.min ?? row.mean!)
        ),
      },
      {
        id: "before",
        type: "line",
        showSymbol: false,
        silent: true,
        z: 2,
        lineStyle: { width: 1.5, type: "dashed", color: colors.muted },
        itemStyle: { color: colors.muted },
        data: this.preview
          ? line(
              this._before.filter((row) => row.mean != null),
              (row) => row.mean!
            )
          : [],
      },
      {
        id: "preview",
        type: "line",
        showSymbol: false,
        silent: true,
        z: 4,
        lineStyle: { width: 2, color: colors.success },
        itemStyle: { color: colors.success },
        data: line(touched, (row) => row.mean!),
      },
      {
        id: "marks",
        type: "line",
        silent: true,
        z: 5,
        lineStyle: { width: 0 },
        symbol: "circle",
        symbolSize: 7,
        showSymbol: true,
        showAllSymbol: true,
        data: usable
          .filter((row) => flagColor(row.start))
          .flatMap((row) => {
            const color = flagColor(row.start);
            const cut = [row.max ?? row.mean!, row.min ?? row.mean!]
              .map((value) => ({
                value,
                label: this._cutLabel(value, bounds, color!),
              }))
              .filter((item) => item.label);
            return [
              {
                id: String(row.start),
                value: [row.start + half, this._clamp(row.mean!, bounds)],
                itemStyle: { color },
                ...(dotted(row) ? {} : { symbolSize: 0 }),
              },
              ...cut.map((item, index) => ({
                id: `${row.start}-${index}`,
                value: [row.start + half, this._clamp(item.value, bounds)],
                symbolSize: 0,
                label: item.label,
              })),
            ];
          }),
      },
    ];
    return series as HaECSeries;
  }

  // Keeps the normal values readable when a spike is in the period: the axis
  // stops just above them and the spike is cut at the top.
  private _yBounds(): { min?: number; max?: number } {
    if (this.kind === "sum" && this.view === "cumulative") {
      return {};
    }
    const isOff = (hour: number) => this._flagged.has(hour);
    const shown = this._shown;
    const read = (row: HourRow): number[] =>
      this.kind === "sum"
        ? row.change != null
          ? [row.change]
          : []
        : row.mean != null
          ? [row.min ?? row.mean, row.max ?? row.mean]
          : [];
    const normal = shown.filter((row) => !isOff(row.start)).flatMap(read);
    const replaced = this.preview
      ? this._before.filter((row) => {
          const after = this._shownByStart.get(row.start);
          return !after || read(after).join() !== read(row).join();
        })
      : [];
    const off = [
      ...shown.filter((row) => isOff(row.start)),
      ...replaced,
    ].flatMap(read);
    if (!normal.length || !off.length) {
      return {};
    }
    const low =
      this.kind === "sum" ? Math.min(0, ...normal) : Math.min(...normal);
    const high = Math.max(...normal);
    const rough = (high - low || Math.abs(high) || 1) / 5;
    const magnitude = 10 ** Math.floor(Math.log10(rough));
    const step =
      magnitude *
      ([1, 2, 5].find((factor) => factor * magnitude >= rough) ?? 10);
    const bounds: { min?: number; max?: number } = {};
    const reach = (high - low) * CUT_RATIO;
    if (Math.max(...off) > high + reach) {
      bounds.max = (Math.floor(high / step) + 1) * step;
    }
    if (Math.min(...off) < low - reach) {
      bounds.min = (Math.ceil(low / step) - 1) * step;
    }
    return bounds;
  }

  private _buildOptions(): HaECOption {
    const baseline = this.kind === "sum" && this.view === "hourly";
    const bounds = this._yBounds();
    return {
      xAxis: {
        id: "xAxis",
        type: "time",
        min: this.start,
        max: this.end,
      },
      yAxis: {
        type: "value",
        name: this.unit,
        nameGap: 2,
        nameTextStyle: { align: "left" },
        scale: !baseline,
        min: bounds.min,
        max: bounds.max,
        splitLine: { show: true },
        axisLabel: {
          formatter: (value: number) =>
            formatNumber(value, this.hass.locale, {
              maximumFractionDigits: 2,
            }),
        },
      },
      grid: { top: 24, left: 1, right: 1, bottom: 0, containLabel: true },
      tooltip: {
        trigger: "axis",
        confine: true,
        formatter: this._renderTooltip,
      },
    };
  }

  private _renderTooltip = (params: any): TemplateResult | typeof nothing => {
    const point = (Array.isArray(params) ? params : [params]).find(
      (item) => item.seriesId === "main" || item.seriesId === "before"
    );
    const time = point?.value?.[0] ?? point?.data?.value?.[0];
    if (typeof time !== "number") {
      return nothing;
    }
    const cumulative = this.kind === "sum" && this.view === "cumulative";
    const hour = this._daily
      ? startOfDay(cumulative ? time - DAY / 2 : time)
      : cumulative
        ? time - HOUR
        : floorHour(time);
    const before = this._beforeByStart.get(hour);
    const after = this._shownByStart.get(hour);
    const type = this._flagged.get(hour);
    const value = (row: HourRow | undefined, field: keyof HourRow) =>
      row?.[field] == null
        ? "–"
        : formatValue(this.hass, row[field]!, this.unit);
    const changed = (field: keyof HourRow) =>
      this.preview !== undefined &&
      Math.abs((before?.[field] ?? NaN) - (after?.[field] ?? NaN)) > 1e-9;
    const line = (label: string, field: keyof HourRow) => html`
      <div>
        ${label}:
        ${
          changed(field) || (this.preview && !before !== !after)
            ? html`<s>${value(before, field)}</s> `
            : nothing
        }<b>${value(after, field)}</b>
      </div>
    `;

    return html`
      <div>
        <b>
          ${
            this._daily
              ? formatDateShort(
                  new Date(hour),
                  this.hass.locale,
                  this.hass.config
                )
              : formatHourRange(this.hass, hour, hour + HOUR)
          }
        </b>
      </div>
      ${
        this.kind === "sum"
          ? html`
              ${line(localize(this.hass, "detail.series.change"), "change")}
              ${line(localize(this.hass, "detail.series.sum"), "sum")}
            `
          : html`
              ${line(localize(this.hass, "detail.series.mean"), "mean")}
              ${line(localize(this.hass, "panel.min"), "min")}
              ${line(localize(this.hass, "panel.max"), "max")}
            `
      }
      ${
        type
          ? html`<div>
              ${localize(this.hass, `detail.anomalies.type.${type}`)}
            </div>`
          : nothing
      }
    `;
  };

  static styles = css`
    :host {
      display: block;
    }
    ha-chart-base {
      --chart-max-height: none;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-chart": SdChart;
  }
  interface HASSDomEvents {
    "range-selected": { value: TimeRange | undefined; single?: boolean };
    "daily-changed": { value: boolean };
  }
}
