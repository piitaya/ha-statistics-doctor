import { mdiClose, mdiMagnifyPlusOutline } from "@mdi/js";
import type { PropertyValues, TemplateResult } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import { fireEvent } from "../../homeassistant-frontend/src/common/dom/fire_event";
import { formatNumber } from "../../homeassistant-frontend/src/common/number/format_number";
import "../../homeassistant-frontend/src/components/ha-alert";
import "../../homeassistant-frontend/src/components/ha-button";
import "../../homeassistant-frontend/src/components/ha-checkbox";
import "../../homeassistant-frontend/src/components/ha-icon-button";
import "../../homeassistant-frontend/src/components/ha-icon-button-next";
import "../../homeassistant-frontend/src/components/ha-icon-button-prev";
import "../../homeassistant-frontend/src/components/ha-select";
import type { HaSelectSelectEvent } from "../../homeassistant-frontend/src/components/ha-select";
import "../../homeassistant-frontend/src/components/ha-tab-group";
import "../../homeassistant-frontend/src/components/ha-tab-group-tab";
import "../../homeassistant-frontend/src/components/input/ha-input";
import { getStatisticIds } from "../../homeassistant-frontend/src/data/recorder_statistic_ids";
import type {
  Statistics,
  StatisticsMetaData,
} from "../../homeassistant-frontend/src/data/recorder";
import { StatisticMeanType } from "../../homeassistant-frontend/src/data/recorder";
import { showConfirmationDialog } from "../../homeassistant-frontend/src/dialogs/generic/show-dialog-box";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";
import { showToast } from "../../homeassistant-frontend/src/util/toast";
import type { MeanMethod, Scope, SumMethod } from "../data/correct";
import {
  computeMeanCorrection,
  computeSumCorrection,
  LOOK_BACK,
  OFFSET_REACH,
  selectionScope,
  sumTotal,
} from "../data/correct";
import {
  formatHour,
  formatHourRange,
  formatShare,
  formatValue,
} from "../data/format";
import type { Suggestion } from "../data/suggest";
import {
  followsTarget,
  SUGGEST_REACH,
  suggestStatistics,
} from "../data/suggest";
import { summarize } from "../data/summary";
import type {
  HourRow,
  Operation,
  StatisticKind,
  TimeRange,
} from "../data/types";
import { HOUR } from "../data/types";
import { localize } from "../localize";
import "./sd-statistic-picker";

type Tab = "correct" | "delete";
type Method = SumMethod | MeanMethod;

const MAX_CANDIDATES = 200;

interface Draft {
  operation?: Operation;
  // Why nothing can be applied, as a string key
  empty?: string;
  skipped?: number;
  count?: number;
  noReference?: boolean;
  noNeighbors?: boolean;
}

const parse = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
};

const round = (value: number) => String(Number(value.toPrecision(8)));

@customElement("sd-correction-panel")
export class SdCorrectionPanel extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property({ attribute: false }) public metadata!: StatisticsMetaData;

  @property() public name = "";

  @property({ attribute: false }) public rows: HourRow[] = [];

  @property({ attribute: false }) public selection!: TimeRange;

  @state() private _tab: Tab = "correct";

  @state() private _method: Method = "interpolate";

  @state() private _onlyMissing = false;

  @state() private _adjust = false;

  @state() private _total?: string;

  @state() private _mean?: string;

  @state() private _min?: string;

  @state() private _max?: string;

  @state() private _otherId?: string;

  @state() private _otherRows?: Map<number, HourRow>;

  @state() private _otherFollows?: boolean;

  @state() private _earlierChanges?: Map<number, number>;

  @state() private _statistics?: StatisticsMetaData[];

  @state() private _suggestions?: Suggestion[];

  // Why there is no suggestion, as a string key
  @state() private _noSuggestion?: string;

  @state() private _draft: Draft = {};

  @state() private _applying = false;

  @state() private _error?: string;

  private _scope: Scope = { existing: [], missing: [], gaps: [] };

  // The method last picked for a gap of a sum
  private _gapMethod: SumMethod = "spread";

  private get _kind(): StatisticKind {
    return this.metadata.has_sum ? "sum" : "mean";
  }

  private _renderSummary() {
    const summary = summarize(this.rows, this._kind, this.selection);
    const value = (number: number) =>
      formatValue(this.hass, number, this._unit);
    const row = (label: string, text: string) => html`
      <div class="summary-row">
        <dt>${localize(this.hass, label)}</dt>
        <dd>${text}</dd>
      </div>
    `;
    return html`
      <dl class="summary">
        ${row(
          "summary.hours",
          formatShare(this.hass, summary.hours, summary.expected)
        )}
        ${row(
          "summary.hours_total",
          formatNumber(summary.expected, this.hass.locale)
        )}
        ${
          summary.total !== undefined
            ? row("summary.total", value(summary.total))
            : nothing
        }
        ${
          summary.mean !== undefined
            ? html`
                ${row("panel.min", value(summary.min!))}
                ${row("panel.mean", value(summary.mean))}
                ${row("panel.max", value(summary.max!))}
              `
            : nothing
        }
      </dl>
    `;
  }

  private get _unit() {
    return this.metadata.statistics_unit_of_measurement;
  }

  private get _methods(): Method[] {
    if (this._kind === "mean") {
      return ["interpolate", "previous", "fixed", "other"];
    }
    return this._scope.missing.length
      ? ["spread", "previous_day", "other"]
      : ["keep", "spread", "previous_day", "other"];
  }

  private get _selected(): HourRow[] {
    return this._scope.existing;
  }

  // Hours a correction can write, as the choices stand
  private get _hours(): number[] {
    const { existing, missing } = this._scope;
    return this._onlyMissing
      ? missing
      : [...existing.map((row) => row.start), ...missing].sort((a, b) => a - b);
  }

  // Stored hours that the correction can either replace or leave alone
  private get _canKeepStored(): boolean {
    const { existing, missing, gaps } = this._scope;
    if (!missing.length) {
      return false;
    }
    if (this._kind === "mean") {
      return existing.length > 0;
    }
    const afterGap = new Set(gaps.map((gap) => gap.end));
    return existing.some((row) => !afterGap.has(row.start));
  }

  // Everything a correction reads: the selection, its gaps whole and the
  // stored hour on each side
  private get _span(): TimeRange {
    const { gaps } = this._scope;
    return {
      start:
        Math.min(this.selection.start, ...gaps.map((gap) => gap.start)) - HOUR,
      end:
        Math.max(this.selection.end, ...gaps.map((gap) => gap.end + HOUR)) +
        HOUR,
    };
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (changedProps.has("selection") || changedProps.has("rows")) {
      this._scope = selectionScope(this.rows, this.selection);
      const previous = changedProps.get("selection") as TimeRange | undefined;
      if (
        changedProps.has("rows") ||
        previous?.start !== this.selection.start ||
        previous?.end !== this.selection.end
      ) {
        this._resetForSelection();
      }
    }
    if (
      changedProps.has("selection") ||
      changedProps.has("rows") ||
      changedProps.has("_tab") ||
      changedProps.has("_method") ||
      changedProps.has("_onlyMissing") ||
      changedProps.has("_adjust") ||
      changedProps.has("_total") ||
      changedProps.has("_mean") ||
      changedProps.has("_min") ||
      changedProps.has("_max") ||
      changedProps.has("_otherRows") ||
      changedProps.has("_earlierChanges")
    ) {
      this._draft = this._computeDraft();
    }
  }

  protected updated(changedProps: PropertyValues) {
    if (changedProps.has("_draft")) {
      fireEvent(this, "operation-changed", { value: this._draft.operation });
    }
  }

  private _resetForSelection() {
    const { existing, missing } = this._scope;
    this._onlyMissing = missing.length > 0;
    if (this._kind === "sum") {
      this._method = missing.length ? this._gapMethod : "keep";
    } else if (!this._methods.includes(this._method)) {
      this._method = "interpolate";
    }
    this._error = undefined;
    this._otherRows = undefined;
    this._otherFollows = undefined;
    this._earlierChanges = undefined;
    this._suggestions = undefined;
    if (this._kind === "sum") {
      this._total = round(sumTotal(this.rows, this.selection));
    } else {
      const single = existing.length === 1 ? existing[0] : undefined;
      this._mean = single?.mean != null ? round(single.mean) : undefined;
      this._min = single?.min != null ? round(single.min) : undefined;
      this._max = single?.max != null ? round(single.max) : undefined;
    }
    this._loadForMethod();
  }

  private _loadForMethod() {
    if (this._method === "previous_day" && !this._earlierChanges) {
      this._loadEarlier();
    }
    if (this._method === "other") {
      if (!this._statistics) {
        this._loadStatistics();
      } else if (this._kind === "mean" && !this._suggestions) {
        this._loadSuggestions();
      }
      if (this._otherId && !this._otherRows) {
        this._loadOther();
      }
    }
  }

  private _computeDraft(): Draft {
    if (this._tab === "delete") {
      const count = this._selected.length;
      return count
        ? {
            count,
            operation: {
              action: "delete",
              start: this.selection.start,
              end: this.selection.end,
            },
          }
        : { empty: "nothing_to_delete" };
    }
    if (this.metadata.mean_type === StatisticMeanType.CIRCULAR) {
      return { empty: "circular_unsupported" };
    }
    const { existing, missing } = this._scope;
    if (!existing.length && !missing.length) {
      return { empty: "nothing_to_correct" };
    }
    if (this._method === "other" && !this._otherRows) {
      return {};
    }
    const correction =
      this._kind === "sum" ? this._correctSum() : this._correctMean();
    if (!correction) {
      return {};
    }
    const { rows, ...notes } = correction;
    return rows.length
      ? { operation: { action: "write", rows }, ...notes }
      : notes;
  }

  private _correctSum() {
    const method = this._method as SumMethod;
    const total = parse(this._total);
    if (
      total === undefined ||
      (method === "previous_day" && !this._earlierChanges)
    ) {
      return undefined;
    }
    const current = sumTotal(this.rows, this.selection);
    return computeSumCorrection({
      rows: this.rows,
      selection: this.selection,
      onlyMissing: this._onlyMissing,
      method,
      total: round(total) === round(current) ? undefined : total,
      earlier: this._earlierChanges,
      reference: new Map(
        [...(this._otherRows ?? new Map<number, HourRow>())]
          .filter(([, row]) => row.change != null)
          .map(([start, row]) => [start, row.change!])
      ),
    });
  }

  private _correctMean() {
    const method = this._method as MeanMethod;
    const mean = parse(this._mean);
    if (method === "fixed" && mean === undefined) {
      return undefined;
    }
    const single = this._hours.length === 1;
    return computeMeanCorrection({
      rows: this.rows,
      selection: this.selection,
      onlyMissing: this._onlyMissing,
      method,
      fixed:
        mean === undefined
          ? undefined
          : {
              mean,
              min: single ? parse(this._min) : undefined,
              max: single ? parse(this._max) : undefined,
            },
      reference: this._otherRows,
      adjust: this._adjust,
      limits: this._unit === "%" ? { min: 0, max: 100 } : undefined,
    });
  }

  protected render() {
    return html`
      <div class="header">
        <div class="range">
          ${formatHourRange(this.hass, this.selection.start, this.selection.end)}
        </div>
        <div class="header-actions">
          <ha-icon-button
            .label=${localize(this.hass, "panel.zoom")}
            .path=${mdiMagnifyPlusOutline}
            @click=${this._zoom}
          ></ha-icon-button>
          <ha-icon-button
            .label=${this.hass.localize("ui.common.close")}
            .path=${mdiClose}
            @click=${this._close}
          ></ha-icon-button>
        </div>
      </div>
      <div class="steppers">
        ${this._renderStepper("start")} ${this._renderStepper("end")}
      </div>
      ${this._renderSummary()}
      <ha-tab-group @wa-tab-show=${this._tabChanged}>
        ${(["correct", "delete"] as const).map(
          (tab) => html`
            <ha-tab-group-tab
              slot="nav"
              .panel=${tab}
              .active=${this._tab === tab}
            >
              ${localize(this.hass, `panel.tabs.${tab}`)}
            </ha-tab-group-tab>
          `
        )}
      </ha-tab-group>
      <div class="content">
        ${
          this._draft.empty
            ? html`<p class="secondary">
                ${localize(this.hass, `panel.${this._draft.empty}`)}
              </p>`
            : this._tab === "correct"
              ? this._renderCorrect()
              : this._renderDelete()
        }
        ${this._renderRows()}
        ${
          this._error
            ? html`<ha-alert alert-type="error">${this._error}</ha-alert>`
            : nothing
        }
      </div>
      <div class="actions">
        <ha-button appearance="plain" @click=${this._close}>
          ${this.hass.localize("ui.common.cancel")}
        </ha-button>
        <ha-button
          .variant=${this._tab === "delete" ? "danger" : "brand"}
          .disabled=${!this._draft.operation}
          .loading=${this._applying}
          @click=${this._apply}
        >
          ${
            this._tab === "delete"
              ? this.hass.localize("ui.common.delete")
              : this.hass.localize("ui.common.apply")
          }
        </ha-button>
      </div>
    `;
  }

  private _renderStepper(edge: "start" | "end") {
    const time = this.selection[edge];
    return html`
      <div class="stepper">
        <span class="secondary">${localize(this.hass, `panel.${edge}`)}</span>
        <div class="stepper-control">
          <ha-icon-button-prev
            .label=${localize(this.hass, "panel.earlier")}
            .edge=${edge}
            .delta=${-HOUR}
            @click=${this._step}
          ></ha-icon-button-prev>
          <span>${formatHour(this.hass, time)}</span>
          <ha-icon-button-next
            .label=${localize(this.hass, "panel.later")}
            .edge=${edge}
            .delta=${HOUR}
            @click=${this._step}
          ></ha-icon-button-next>
        </div>
      </div>
    `;
  }

  private _renderCorrect(): TemplateResult {
    const method = this._method;
    const single = this._hours.length === 1;
    const stored = this._selected.length === 1 ? this._selected[0] : undefined;
    return html`
      ${
        this._kind === "sum" && single
          ? nothing
          : html`
              <ha-select
                .label=${localize(this.hass, "panel.method")}
                .value=${method}
                .options=${this._methods.map((value) => ({
                  value,
                  label: localize(this.hass, `panel.methods.${value}`),
                }))}
                @selected=${this._methodChanged}
              ></ha-select>
            `
      }
      ${
        method === "fixed"
          ? (single
              ? (["mean", "min", "max"] as const)
              : (["mean"] as const)
            ).map(
              (field) => html`
                <ha-input
                  type="number"
                  step="any"
                  .label=${localize(
                    this.hass,
                    single ? `panel.${field}` : "panel.value_per_hour"
                  )}
                  .value=${this[`_${field}`] ?? ""}
                  .inputSuffix=${this._unit ?? undefined}
                  .hint=${
                    single && stored?.[field] != null
                      ? this._beforeHint(stored[field]!)
                      : ""
                  }
                  .field=${`_${field}`}
                  @input=${this._fieldChanged}
                ></ha-input>
              `
            )
          : nothing
      }
      ${
        method === "other"
          ? html`
              <sd-statistic-picker
                .hass=${this.hass}
                .label=${localize(this.hass, "panel.statistic")}
                .value=${this._otherId}
                .statistics=${this._statistics}
                .suggestions=${this._suggestions}
                @value-changed=${this._otherChanged}
              ></sd-statistic-picker>
              ${this._renderNoSuggestion()}
              ${
                this._kind === "mean"
                  ? html`
                      <ha-checkbox
                        .checked=${this._adjust}
                        @change=${this._adjustChanged}
                      >
                        ${localize(this.hass, "panel.adjust")}
                      </ha-checkbox>
                    `
                  : nothing
              }
            `
          : nothing
      }
      ${
        this._kind === "sum"
          ? html`
              <ha-input
                type="number"
                step="any"
                .label=${localize(
                  this.hass,
                  single ? "panel.change" : "panel.total_change"
                )}
                .value=${this._total ?? ""}
                .inputSuffix=${this._unit ?? undefined}
                .hint=${this._beforeHint(sumTotal(this.rows, this.selection))}
                .field=${"_total"}
                @input=${this._fieldChanged}
              ></ha-input>
            `
          : nothing
      }
      ${
        this._canKeepStored
          ? html`
              <ha-checkbox
                .checked=${this._onlyMissing}
                @change=${this._onlyMissingChanged}
              >
                ${localize(this.hass, "panel.only_missing")}
              </ha-checkbox>
            `
          : nothing
      }
      ${
        this._draft.noReference
          ? html`<ha-alert alert-type="info">
              ${localize(this.hass, "panel.no_reference")}
            </ha-alert>`
          : nothing
      }
      ${
        this._draft.noNeighbors
          ? html`<ha-alert alert-type="info">
              ${localize(this.hass, "panel.no_neighbors")}
            </ha-alert>`
          : nothing
      }
      ${
        method === "other" && this._otherId && this._otherFollows === false
          ? html`<ha-alert alert-type="warning">
              ${localize(this.hass, "panel.other_differs")}
            </ha-alert>`
          : nothing
      }
      ${
        method === "other" && this._draft.skipped
          ? html`<ha-alert alert-type="info">
              ${localize(this.hass, "panel.skipped", {
                count: this._draft.skipped,
              })}
            </ha-alert>`
          : nothing
      }
    `;
  }

  private _renderDelete(): TemplateResult {
    return html`
      <p>
        ${localize(this.hass, "panel.delete_summary", {
          count: this._draft.count ?? 0,
        })}
      </p>
      ${
        this._kind === "sum"
          ? html`<p class="secondary">
              ${localize(this.hass, "panel.delete_sum_note")}
            </p>`
          : nothing
      }
    `;
  }

  private _renderRows() {
    const operation = this._draft.operation;
    if (!operation || operation.action === "delete") {
      return nothing;
    }
    const field = this._kind === "sum" ? "change" : "mean";
    return html`
      <div class="rows">
        <div class="row head">
          <span>${localize(this.hass, "panel.hour")}</span>
          <span>${localize(this.hass, `panel.${field}`)}</span>
        </div>
        ${operation.rows.map(
          (row) => html`
            <div class="row">
              <span>${formatHour(this.hass, row.start)}</span>
              <span>${formatValue(this.hass, row[field]!, this._unit)}</span>
            </div>
          `
        )}
      </div>
    `;
  }

  private _beforeHint(value: number) {
    return localize(this.hass, "panel.before", {
      value: formatValue(this.hass, value, this._unit),
    });
  }

  private _close() {
    fireEvent(this, "panel-closed");
  }

  private _zoom() {
    fireEvent(this, "zoom-requested");
  }

  private _step(ev: Event) {
    const target = ev.currentTarget as HTMLElement & {
      edge: "start" | "end";
      delta: number;
    };
    const range = { ...this.selection };
    range[target.edge] += target.delta;
    if (range.end - range.start < HOUR) {
      return;
    }
    fireEvent(this, "range-selected", { value: range });
  }

  private _tabChanged(ev: CustomEvent<{ name: Tab }>) {
    this._tab = ev.detail.name;
    this._error = undefined;
  }

  private _fieldChanged(ev: Event) {
    const target = ev.currentTarget as HTMLElement & {
      field: "_total" | "_mean" | "_min" | "_max";
      value?: string;
    };
    this[target.field] = target.value;
  }

  private _methodChanged(ev: HaSelectSelectEvent<Method>) {
    this._method = ev.detail.value;
    if (this._kind === "sum" && this._method !== "keep") {
      this._gapMethod = this._method as SumMethod;
    }
    this._loadForMethod();
  }

  private _adjustChanged(ev: Event) {
    this._adjust = (ev.currentTarget as HTMLInputElement).checked;
  }

  private _onlyMissingChanged(ev: Event) {
    this._onlyMissing = (ev.currentTarget as HTMLInputElement).checked;
    this._suggestions = undefined;
    this._loadForMethod();
  }

  private async _loadStatistics() {
    const { statistic_id: ownId, unit_class: unitClass } = this.metadata;
    const unit = this._unit;
    const deviceClass = this.hass.states[ownId]?.attributes.device_class;
    let statistics: StatisticsMetaData[] = [];
    try {
      statistics = await getStatisticIds(this.hass, this._kind);
    } catch (_err) {
      // The picker then shows that there is no statistic
    }
    this._statistics = statistics.filter(
      (other) =>
        other.statistic_id !== ownId &&
        (unitClass
          ? other.unit_class === unitClass
          : other.statistics_unit_of_measurement === unit) &&
        (!deviceClass ||
          !this.hass.states[other.statistic_id] ||
          this.hass.states[other.statistic_id].attributes.device_class ===
            deviceClass)
    );
    this._loadForMethod();
  }

  private async _loadSuggestions() {
    const hours = this._hours;
    if (!hours.length) {
      this._noSuggestion = undefined;
      this._suggestions = [];
      return;
    }
    const selection = this.selection;
    const onlyMissing = this._onlyMissing;
    const metadata = this.metadata;
    const ownId = metadata.statistic_id;
    const unit = this._unit;
    const candidates = (this._statistics ?? [])
      .filter((other) => !other.has_sum)
      .slice(0, MAX_CANDIDATES);
    if (!candidates.length) {
      this._noSuggestion = "none_covering";
      this._suggestions = [];
      return;
    }
    try {
      const result = await this.hass.callWS<Statistics>({
        type: "recorder/statistics_during_period",
        start_time: new Date(hours[0] - SUGGEST_REACH).toISOString(),
        end_time: new Date(
          hours[hours.length - 1] + SUGGEST_REACH + HOUR
        ).toISOString(),
        statistic_ids: [
          ownId,
          ...candidates.map((other) => other.statistic_id),
        ],
        period: "hour",
        types: ["mean"],
        units:
          metadata.unit_class && unit
            ? { [metadata.unit_class]: unit }
            : undefined,
      });
      if (
        selection.start !== this.selection.start ||
        selection.end !== this.selection.end ||
        onlyMissing !== this._onlyMissing
      ) {
        return;
      }
      const values = (statisticId: string) =>
        new Map(
          (result[statisticId] ?? [])
            .filter((row) => row.mean != null)
            .map((row) => [row.start, row.mean!])
        );
      const byCandidate = Object.fromEntries(
        candidates.map((other) => [
          other.statistic_id,
          values(other.statistic_id),
        ])
      );
      this._noSuggestion = Object.values(byCandidate).some((known) =>
        hours.some((hour) => known.has(hour))
      )
        ? "none_similar"
        : "none_covering";
      this._suggestions = suggestStatistics({
        hours,
        target: values(ownId),
        candidates: byCandidate,
      });
    } catch (_err) {
      this._noSuggestion = undefined;
      this._suggestions = [];
    }
  }

  private _renderNoSuggestion() {
    if (this._kind === "sum" || this._otherId || !this._statistics) {
      return nothing;
    }
    if (!this._suggestions) {
      return html`<div class="secondary">
        ${localize(this.hass, "panel.suggestions_loading")}
      </div>`;
    }
    return this._suggestions.length || !this._noSuggestion
      ? nothing
      : html`<div class="secondary">
          ${localize(this.hass, `panel.suggestions_${this._noSuggestion}`)}
        </div>`;
  }

  private async _loadEarlier() {
    const span = this._span;
    const selection = this.selection;
    const statisticId = this.metadata.statistic_id;
    const unit = this._unit;
    const unitClass = this.metadata.unit_class;
    try {
      const result = await this.hass.callWS<Statistics>({
        type: "recorder/statistics_during_period",
        start_time: new Date(span.start - LOOK_BACK).toISOString(),
        end_time: new Date(span.end).toISOString(),
        statistic_ids: [statisticId],
        period: "hour",
        types: ["change"],
        units: unitClass && unit ? { [unitClass]: unit } : undefined,
      });
      if (
        selection.start !== this.selection.start ||
        selection.end !== this.selection.end
      ) {
        return;
      }
      this._earlierChanges = new Map(
        (result[statisticId] ?? [])
          .filter((row) => row.change != null)
          .map((row) => [row.start, row.change!])
      );
    } catch (err: any) {
      this._error = err.message;
    }
  }

  private _otherChanged(ev: CustomEvent<{ value?: string }>) {
    ev.stopPropagation();
    this._otherId = ev.detail.value || undefined;
    this._otherRows = undefined;
    this._otherFollows = undefined;
    if (this._otherId) {
      this._loadOther();
    }
  }

  private async _loadOther() {
    const statisticId = this._otherId!;
    const selection = this.selection;
    const { start, end } = this._span;
    const reach = this._kind === "mean" ? OFFSET_REACH : 0;
    const unit = this._unit;
    const unitClass = this.metadata.unit_class;
    try {
      const result = await this.hass.callWS<Statistics>({
        type: "recorder/statistics_during_period",
        start_time: new Date(start - reach).toISOString(),
        end_time: new Date(end + reach).toISOString(),
        statistic_ids: [statisticId],
        period: "hour",
        types: this._kind === "sum" ? ["change"] : ["mean", "min", "max"],
        units: unitClass && unit ? { [unitClass]: unit } : undefined,
      });
      if (
        this._otherId !== statisticId ||
        selection.start !== this.selection.start ||
        selection.end !== this.selection.end
      ) {
        return;
      }
      this._otherRows = new Map(
        (result[statisticId] ?? []).map((row) => [row.start, row])
      );
    } catch (err: any) {
      this._error = err.message;
      return;
    }
    if (this._kind === "mean") {
      this._checkOther(statisticId);
    }
  }

  private async _checkOther(statisticId: string) {
    const hours = this._hours;
    if (!hours.length) {
      return;
    }
    const selection = this.selection;
    const ownId = this.metadata.statistic_id;
    const unit = this._unit;
    const unitClass = this.metadata.unit_class;
    try {
      const result = await this.hass.callWS<Statistics>({
        type: "recorder/statistics_during_period",
        start_time: new Date(hours[0] - SUGGEST_REACH).toISOString(),
        end_time: new Date(
          hours[hours.length - 1] + SUGGEST_REACH + HOUR
        ).toISOString(),
        statistic_ids: [ownId, statisticId],
        period: "hour",
        types: ["mean"],
        units: unitClass && unit ? { [unitClass]: unit } : undefined,
      });
      if (
        this._otherId !== statisticId ||
        selection.start !== this.selection.start ||
        selection.end !== this.selection.end
      ) {
        return;
      }
      const values = (id: string) =>
        new Map(
          (result[id] ?? [])
            .filter((row) => row.mean != null)
            .map((row) => [row.start, row.mean!])
        );
      this._otherFollows = followsTarget({
        hours,
        target: values(ownId),
        other: values(statisticId),
      });
    } catch (_err) {
      // No warning when the two statistics cannot be compared
    }
  }

  private async _apply() {
    const operation = this._draft.operation;
    if (!operation || this._applying) {
      return;
    }
    if (operation.action === "delete") {
      const confirmed = await showConfirmationDialog(this, {
        title: localize(this.hass, "panel.delete_confirm_title"),
        text: localize(this.hass, "panel.delete_confirm_text", {
          count: this._draft.count ?? 0,
          name: this.name,
          start: formatHour(this.hass, operation.start),
          end: formatHour(this.hass, operation.end),
        }),
        confirmText: this.hass.localize("ui.common.delete"),
        destructive: true,
      });
      if (!confirmed) {
        return;
      }
    }
    this._applying = true;
    this._error = undefined;
    try {
      await this.hass.callWS({
        type: "statistics_doctor/apply",
        statistic_id: this.metadata.statistic_id,
        action: operation.action,
        ...(operation.action === "delete"
          ? {
              start_time: new Date(operation.start).toISOString(),
              end_time: new Date(operation.end).toISOString(),
            }
          : {
              rows: operation.rows.map((row) => ({
                ...row,
                start: new Date(row.start).toISOString(),
              })),
            }),
      });
      showToast(this, {
        message: localize(this.hass, `panel.applied.${operation.action}`),
      });
      fireEvent(this, "operation-applied");
    } catch (err: any) {
      const key = `panel.errors.${err.code}`;
      const known = localize(this.hass, key);
      this._error =
        known !== key
          ? known
          : localize(this.hass, "panel.errors.unknown", {
              message: err.message ?? String(err.code),
            });
    } finally {
      this._applying = false;
    }
  }

  static styles = css`
    :host {
      display: flex;
      flex-direction: column;
      min-height: 0;
    }
    .header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: var(--ha-space-2) var(--ha-space-2) 0 var(--ha-space-4);
    }
    .header-actions {
      display: flex;
      flex: none;
    }
    .range {
      font-size: var(--ha-font-size-l);
      font-weight: var(--ha-font-weight-medium);
    }
    .secondary {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
    }
    ha-checkbox {
      align-self: flex-start;
    }
    .steppers {
      display: flex;
      flex-wrap: wrap;
      gap: var(--ha-space-2) var(--ha-space-4);
      padding: var(--ha-space-2) var(--ha-space-4);
    }
    .stepper {
      display: flex;
      flex-direction: column;
    }
    .stepper-control {
      display: flex;
      align-items: center;
      --ha-icon-button-size: 32px;
      --mdc-icon-size: 20px;
      margin-inline-start: -8px;
    }
    .summary {
      margin: 0;
      padding: 0 var(--ha-space-4) var(--ha-space-2);
    }
    .summary-row {
      display: flex;
      justify-content: space-between;
      gap: var(--ha-space-3);
      padding: var(--ha-space-1) 0;
    }
    dt {
      color: var(--secondary-text-color);
    }
    dd {
      margin: 0;
      font-variant-numeric: tabular-nums;
      text-align: end;
    }
    ha-tab-group {
      border-bottom: 1px solid var(--divider-color);
    }
    .content {
      flex: 1;
      min-height: 0;
      overflow: auto;
      display: flex;
      flex-direction: column;
      gap: var(--ha-space-4);
      padding: var(--ha-space-4);
    }
    p {
      margin: 0;
    }
    .rows {
      display: flex;
      flex-direction: column;
      font-size: var(--ha-font-size-s);
      font-variant-numeric: tabular-nums;
    }
    .row {
      display: flex;
      justify-content: space-between;
      padding: var(--ha-space-1) 0;
      border-bottom: 1px solid var(--divider-color);
    }
    .row.head {
      color: var(--secondary-text-color);
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: var(--ha-space-2);
      padding: var(--ha-space-3) var(--ha-space-4);
      border-top: 1px solid var(--divider-color);
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-correction-panel": SdCorrectionPanel;
  }
  interface HASSDomEvents {
    "operation-changed": { value: Operation | undefined };
    "operation-applied": undefined;
    "panel-closed": undefined;
    "zoom-requested": undefined;
  }
}
