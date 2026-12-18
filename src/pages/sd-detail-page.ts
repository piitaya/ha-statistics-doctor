import {
  mdiChartBoxOutline,
  mdiDatabaseImportOutline,
  mdiDotsVertical,
  mdiMenuDown,
} from "@mdi/js";
import type { PropertyValues } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, query, state } from "lit/decorators";
import { listenMediaQuery } from "../../homeassistant-frontend/src/common/dom/media_query";
import "../../homeassistant-frontend/src/components/ha-alert";
import "../../homeassistant-frontend/src/components/ha-button";
import "../../homeassistant-frontend/src/components/chips/ha-assist-chip";
import "../../homeassistant-frontend/src/components/ha-dropdown";
import "../../homeassistant-frontend/src/components/ha-empty-state";
import "../../homeassistant-frontend/src/components/ha-icon-button";
import type { HaDropdownSelectEvent } from "../../homeassistant-frontend/src/components/ha-dropdown";
import "../../homeassistant-frontend/src/components/ha-dropdown-item";
import "../../homeassistant-frontend/src/components/ha-svg-icon";
import "../../homeassistant-frontend/src/components/ha-card";
import "../../homeassistant-frontend/src/components/ha-snap-bottom-sheet";
import "../../homeassistant-frontend/src/components/ha-spinner";
import type {
  Statistics,
  StatisticsMetaData,
  StatisticsValidationResult,
} from "../../homeassistant-frontend/src/data/recorder";
import {
  getStatisticMetadata,
  validateStatistics,
} from "../../homeassistant-frontend/src/data/recorder";
import "../../homeassistant-frontend/src/layouts/hass-subpage";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";
import "../components/sd-chart";
import type { ChartGrouping, ChartView } from "../components/sd-chart";
import "../components/sd-anomaly-list";
import "../components/sd-summary";
import type { SdChart } from "../components/sd-chart";
import "../components/sd-correction-panel";
import "../components/sd-date-range-nav";
import "../components/sd-import-panel";
import type { ImportPreview } from "../components/sd-import-panel";
import { NARROW_PANEL_WIDTH } from "../const";
import {
  detectAnomalies,
  rarelyDecreases,
  withNeighbors,
} from "../data/anomalies";
import { computeStatisticName } from "../data/naming";
import type { Preview } from "../data/preview";
import type { History } from "../data/summary";
import { applyPreview } from "../data/preview";
import type {
  Anomaly,
  HourRow,
  Operation,
  StatisticKind,
  TimeRange,
} from "../data/types";
import { ceilHour, DAY, floorHour, HOUR } from "../data/types";
import { localize } from "../localize";

const DEFAULT_DAYS = 5;
const MARGIN = 3 * DAY;
const PREVIEW_REACH = 4 * DAY;
const IMPORT_DAYS_AFTER = 3;

const VIEWS = ["hourly", "cumulative"] as const;

const GROUPINGS = ["auto", "hour", "day"] as const;

@customElement("sd-detail-page")
export class SdDetailPage extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property({ type: Boolean }) public narrow = false;

  @property({ attribute: false }) public backPath!: string;

  @property({ attribute: false }) public statisticId!: string;

  @state() private _metadata?: StatisticsMetaData | null;

  @state() private _issues: StatisticsValidationResult[] = [];

  @state() private _start!: number;

  @state() private _end!: number;

  @state() private _rows?: HourRow[];

  @state() private _anomalies: Anomaly[] = [];

  @state() private _history?: History;

  @state() private _totalAnomalies?: number;

  @state() private _view: ChartView = "hourly";

  @state() private _grouping: ChartGrouping = "auto";

  @state() private _daily = false;

  @state() private _selection?: TimeRange;

  @state() private _operation?: Operation;

  @state() private _importing = false;

  @state() private _importPreview?: ImportPreview;

  private _periodBeforeImport?: TimeRange;

  @state() private _error?: string;

  @state() private _narrowPanel = false;

  @state() private _sheetHeight = 0;

  @query(".chart") private _chartCard?: HTMLElement;

  @query("sd-chart") private _chart?: SdChart;

  private _preview?: Preview;

  private _chartAnomalies: Anomaly[] = [];

  private _increasing = false;

  private _rarelyDecreases = false;

  private _unsubMediaQuery?: () => void;

  private _request = 0;

  private _loaded?: TimeRange & { rows: HourRow[] };

  private _allRows?: HourRow[];

  private get _kind(): StatisticKind {
    return this._metadata?.has_sum ? "sum" : "mean";
  }

  public connectedCallback() {
    super.connectedCallback();
    this._unsubMediaQuery = listenMediaQuery(
      `(max-width: ${NARROW_PANEL_WIDTH}px)`,
      (matches) => {
        this._narrowPanel = matches;
      }
    );
  }

  public disconnectedCallback() {
    super.disconnectedCallback();
    this._unsubMediaQuery?.();
  }

  protected willUpdate(changedProps: PropertyValues) {
    if (
      changedProps.has("_rows") ||
      changedProps.has("_operation") ||
      changedProps.has("_anomalies") ||
      changedProps.has("_importPreview")
    ) {
      if (this._rows && this._importPreview) {
        const { rows, total } = this._importPreview;
        this._preview = {
          rows: [
            ...rows,
            ...this._rows.map((row) =>
              row.sum == null ? row : { ...row, sum: row.sum + total }
            ),
          ],
          touched: new Set(rows.map((row) => row.start)),
        };
        this._chartAnomalies = this._anomalies;
      } else {
        this._preview =
          this._rows && this._operation
            ? applyPreview(this._rows, this._kind, this._operation)
            : undefined;
        this._chartAnomalies = this._preview
          ? this._previewAnomalies(this._preview, this._operation!)
          : this._anomalies;
      }
    }
    if (changedProps.has("statisticId")) {
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      this._end = today.getTime() + DAY;
      this._start = this._end - DEFAULT_DAYS * DAY;
      this._selection = undefined;
      this._operation = undefined;
      this._importing = false;
      this._importPreview = undefined;
      this._rows = undefined;
      this._loaded = undefined;
      this._allRows = undefined;
      this._metadata = undefined;
      this._history = undefined;
      this._totalAnomalies = undefined;
      this._rarelyDecreases = false;
      this._loadMetadata();
    }
  }

  // Only the days around the change are checked again
  private _previewAnomalies(preview: Preview, operation: Operation): Anomaly[] {
    const starts =
      operation.action === "delete"
        ? [operation.start, operation.end - HOUR]
        : operation.rows.map((row) => row.start);
    const from = Math.min(...starts) - PREVIEW_REACH;
    const to = Math.max(...starts) + HOUR + PREVIEW_REACH;
    const near = (anomaly: Anomaly) => anomaly.end > from && anomaly.start < to;
    return [
      ...this._anomalies.filter((anomaly) => !near(anomaly)),
      ...detectAnomalies(
        preview.rows.filter(
          (row) =>
            row.start >= from - PREVIEW_REACH && row.start < to + PREVIEW_REACH
        ),
        this._kind,
        { increasing: this._increasing }
      ).filter(
        (anomaly) =>
          near(anomaly) &&
          anomaly.start < this._end &&
          anomaly.end > this._start
      ),
    ].sort((a, b) => a.start - b.start);
  }

  protected firstUpdated(changedProps: PropertyValues<this>) {
    super.firstUpdated(changedProps);
    this.hass.loadFragmentTranslation("config");
  }

  private async _loadMetadata() {
    const statisticId = this.statisticId;
    try {
      const [metadata, issues] = await Promise.all([
        getStatisticMetadata(this.hass.callWS, [statisticId]),
        validateStatistics(this.hass).catch(() => ({})),
      ]);
      if (statisticId !== this.statisticId) {
        return;
      }
      this._metadata = metadata[0] ?? null;
      this._issues = issues[statisticId] ?? [];
      if (this._metadata) {
        this._loadRows();
        this._loadHistory();
      }
    } catch (err: any) {
      this._error = err.message;
    }
  }

  private async _loadHistory() {
    const metadata = this._metadata!;
    const unit = metadata.statistics_unit_of_measurement;
    this._allRows = undefined;
    try {
      const history = await this.hass.callWS<History>({
        type: "statistics_doctor/summary",
        statistic_id: metadata.statistic_id,
      });
      if (metadata !== this._metadata) {
        return;
      }
      this._history = history;
      if (history.first === null || history.last === null) {
        this._totalAnomalies = 0;
        return;
      }
      const result = await this.hass.callWS<Statistics>({
        type: "recorder/statistics_during_period",
        start_time: new Date(history.first).toISOString(),
        end_time: new Date(history.last + HOUR).toISOString(),
        statistic_ids: [metadata.statistic_id],
        period: "hour",
        types: metadata.has_sum ? ["change", "sum"] : ["mean", "min", "max"],
        units:
          metadata.unit_class && unit
            ? { [metadata.unit_class]: unit }
            : undefined,
      });
      if (metadata === this._metadata) {
        const rows: HourRow[] = result[metadata.statistic_id] ?? [];
        this._allRows = rows;
        this._setRows();
        this._rarelyDecreases = metadata.has_sum && rarelyDecreases(rows);
        this._totalAnomalies = detectAnomalies(rows, this._kind, {
          increasing: this._isIncreasing(metadata),
        }).length;
        this._detect();
      }
    } catch (err: any) {
      if (metadata !== this._metadata) {
        return;
      }
      // Listed by the recorder before its first hour is stored
      const unrecorded = err.code === "unknown_statistic_id";
      this._history = unrecorded
        ? { first: null, last: null, count: 0 }
        : undefined;
      this._totalAnomalies = unrecorded ? 0 : undefined;
    }
  }

  private get _unrecorded(): boolean {
    return this._history?.count === 0 && !this._rows?.length;
  }

  private _isIncreasing(metadata: StatisticsMetaData): boolean {
    return (
      this._rarelyDecreases ||
      this.hass.states[metadata.statistic_id]?.attributes.state_class ===
        "total_increasing"
    );
  }

  private _detect() {
    if (!this._rows || !this._metadata) {
      return;
    }
    this._increasing = this._isIncreasing(this._metadata);
    this._anomalies = detectAnomalies(this._rows, this._kind, {
      increasing: this._increasing,
    }).filter(
      (anomaly) => anomaly.start < this._end && anomaly.end > this._start
    );
  }

  private async _loadRows() {
    const metadata = this._metadata!;
    const request = ++this._request;
    const unit = metadata.statistics_unit_of_measurement;
    const start = this._start - MARGIN;
    const end = this._end + MARGIN;
    try {
      const result = await this.hass.callWS<Statistics>({
        type: "recorder/statistics_during_period",
        start_time: new Date(start).toISOString(),
        end_time: new Date(end).toISOString(),
        statistic_ids: [metadata.statistic_id],
        period: "hour",
        types: metadata.has_sum
          ? ["change", "sum", "state"]
          : ["mean", "min", "max"],
        units:
          metadata.unit_class && unit
            ? { [metadata.unit_class]: unit }
            : undefined,
      });
      if (request !== this._request) {
        return;
      }
      this._error = undefined;
      this._loaded = { start, end, rows: result[metadata.statistic_id] ?? [] };
      this._setRows();
      this._detect();
    } catch (err: any) {
      if (request === this._request) {
        this._error = localize(this.hass, "detail.load_error", {
          message: err.message,
        });
      }
    }
  }

  private _setRows() {
    if (!this._loaded) {
      return;
    }
    this._rows = this._allRows
      ? withNeighbors(this._loaded.rows, this._loaded, this._allRows)
      : this._loaded.rows;
  }

  protected render() {
    const name = computeStatisticName(
      this.hass,
      this.statisticId,
      this._metadata ?? undefined
    );
    const ready = this._metadata && this._rows;
    const first = this._history?.first;
    const panel =
      this._importing && ready && first != null
        ? html`
            <sd-import-panel
              .hass=${this.hass}
              .metadata=${this._metadata}
              .first=${first}
              @import-changed=${this._importChanged}
              @import-applied=${this._importApplied}
              @panel-closed=${this._closeImport}
            ></sd-import-panel>
          `
        : this._selection && ready
          ? html`
              <sd-correction-panel
                .hass=${this.hass}
                .metadata=${this._metadata}
                .name=${name.name}
                .rows=${this._rows}
                .selection=${this._selection}
                @operation-changed=${this._operationChanged}
                @operation-applied=${this._operationApplied}
                @range-selected=${this._rangeSelected}
                @panel-closed=${this._closePanel}
                @zoom-requested=${this._zoomSelection}
              ></sd-correction-panel>
            `
          : nothing;

    return html`
      <hass-subpage
        .hass=${this.hass}
        .narrow=${this.narrow}
        .backPath=${this.backPath}
      >
        <div slot="header" class="header">
          ${
            name.context
              ? html`<span class="context">${name.context}</span>`
              : nothing
          }
          <span class="name">${name.name}</span>
        </div>
        ${
          !ready || first == null
            ? nothing
            : this.narrow
              ? html`
                  <ha-dropdown
                    slot="toolbar-icon"
                    @wa-select=${this._startImport}
                  >
                    <ha-icon-button
                      slot="trigger"
                      .label=${this.hass.localize("ui.common.menu")}
                      .path=${mdiDotsVertical}
                    ></ha-icon-button>
                    <ha-dropdown-item value="import">
                      <ha-svg-icon
                        slot="icon"
                        .path=${mdiDatabaseImportOutline}
                      ></ha-svg-icon>
                      ${localize(this.hass, "import.title")}
                    </ha-dropdown-item>
                  </ha-dropdown>
                `
              : html`
                  <ha-button
                    slot="toolbar-icon"
                    appearance="plain"
                    size="small"
                    .disabled=${this._importing}
                    @click=${this._startImport}
                  >
                    <ha-svg-icon
                      slot="start"
                      .path=${mdiDatabaseImportOutline}
                    ></ha-svg-icon>
                    ${localize(this.hass, "import.title")}
                  </ha-button>
                `
        }
        <div class="layout">
          ${
            ready && !this._unrecorded && !this._narrowPanel
              ? html`<div class="top">${this._renderTop()}</div>`
              : nothing
          }
          <div class="columns">
            <div
              class="main"
              style=${
                this._narrowPanel && panel !== nothing
                  ? `padding-bottom: ${this._sheetHeight + 16}px`
                  : ""
              }
            >
              ${this._renderMain()}
            </div>
            ${
              ready && !this._unrecorded && !this._narrowPanel
                ? html`<div class="side">
                    ${
                      panel === nothing
                        ? this._renderCards()
                        : html`<ha-card outlined class="correction">
                            ${panel}
                          </ha-card>`
                    }
                  </div>`
                : nothing
            }
          </div>
        </div>
        ${
          panel !== nothing && this._narrowPanel
            ? html`
                <ha-snap-bottom-sheet
                  dismissable
                  .label=${localize(
                    this.hass,
                    this._importing ? "import.title" : "panel.label"
                  )}
                  @bottom-sheet-closed=${
                    this._importing ? this._closeImport : this._closePanel
                  }
                  @bottom-sheet-resized=${this._sheetResized}
                >
                  ${panel}
                </ha-snap-bottom-sheet>
              `
            : nothing
        }
      </hass-subpage>
    `;
  }

  private _renderCards() {
    const unit = this._metadata?.statistics_unit_of_measurement ?? undefined;
    return html`
      <ha-card outlined class="list">
        <sd-summary
          .hass=${this.hass}
          .kind=${this._kind}
          .rows=${this._rows}
          .history=${this._history}
          .start=${this._start}
          .end=${this._end}
          .unit=${unit}
        ></sd-summary>
      </ha-card>
      <ha-card outlined class="list">
        <sd-anomaly-list
          .hass=${this.hass}
          .anomalies=${this._anomalies}
          .rows=${this._rows}
          .unit=${unit}
          .total=${this._showsAll() ? undefined : this._totalAnomalies}
          @anomaly-selected=${this._anomalySelected}
          @show-all=${this._showAll}
        ></sd-anomaly-list>
      </ha-card>
    `;
  }

  private _renderMain() {
    if (this._metadata === null) {
      return html`<ha-alert alert-type="warning">
        ${localize(this.hass, "detail.not_found")}
      </ha-alert>`;
    }
    if (this._error && !this._rows) {
      return html`<ha-alert alert-type="error">${this._error}</ha-alert>`;
    }
    if (!this._metadata || !this._rows) {
      return html`<div class="loading"><ha-spinner></ha-spinner></div>`;
    }
    if (this._unrecorded) {
      return html`
        <ha-empty-state
          .icon=${mdiChartBoxOutline}
          .description=${localize(this.hass, "detail.unrecorded")}
        ></ha-empty-state>
      `;
    }
    const emptyPeriod =
      !this._anomalies.length &&
      !this._rows.some(
        (row) => row.start >= this._start && row.start < this._end
      );
    return html`
      ${this._narrowPanel ? this._renderTop() : nothing}
      <ha-card outlined class="chart">
        <sd-chart
          .hass=${this.hass}
          .kind=${this._kind}
          .view=${this._view}
          .grouping=${this._grouping}
          .rows=${this._rows}
          .preview=${this._preview}
          .anomalies=${this._chartAnomalies}
          .selection=${this._selection}
          .start=${this._start}
          .end=${this._end}
          .unit=${this._metadata.statistics_unit_of_measurement ?? undefined}
          .height=${this._narrowPanel ? "240px" : "340px"}
          @range-selected=${this._chartRangeSelected}
          @daily-changed=${this._dailyChanged}
        ></sd-chart>
        ${
          emptyPeriod
            ? html`<div class="no-data">
                ${localize(this.hass, "detail.empty_period")}
              </div>`
            : nothing
        }
      </ha-card>
      ${this._narrowPanel ? this._renderCards() : nothing}
    `;
  }

  private _renderTop() {
    return html`
      ${
        this._error
          ? html`<ha-alert alert-type="error">${this._error}</ha-alert>`
          : nothing
      }
      ${this._issues.map(
        (issue) => html`
          <ha-alert alert-type="warning">
            ${
              this.hass.localize(
                `ui.panel.config.tools.tabs.statistics.issues.${issue.type}`,
                issue.data
              ) || issue.type
            }
          </ha-alert>
        `
      )}
      <div class="toolbar">
        <sd-date-range-nav
          .startDate=${new Date(this._start)}
          .endDate=${new Date(this._end - 1)}
          .allStart=${this._history?.first ?? undefined}
          .allLabel=${localize(this.hass, "detail.all")}
          @value-changed=${this._periodChanged}
        ></sd-date-range-nav>
        ${
          this._kind === "sum"
            ? this._renderSelect(
                this._view,
                VIEWS.map((value) => ({
                  value,
                  label: localize(this.hass, `detail.view.${value}`),
                })),
                this._viewChanged
              )
            : nothing
        }
        ${this._renderSelect(
          this._grouping,
          GROUPINGS.map((value) => ({
            value,
            label: localize(this.hass, `detail.grouping.${value}`),
          })),
          this._groupingChanged,
          this._grouping === "auto"
            ? localize(
                this.hass,
                `detail.grouping.auto_${this._daily ? "day" : "hour"}`
              )
            : undefined
        )}
      </div>
    `;
  }

  private _renderSelect(
    value: string,
    options: { value: string; label: string }[],
    changed: (ev: HaDropdownSelectEvent) => void,
    label?: string
  ) {
    return html`
      <ha-dropdown @wa-select=${changed}>
        <ha-assist-chip
          slot="trigger"
          .label=${
            label ?? options.find((option) => option.value === value)?.label
          }
        >
          <ha-svg-icon slot="trailing-icon" .path=${mdiMenuDown}></ha-svg-icon>
        </ha-assist-chip>
        ${options.map(
          (option) => html`
            <ha-dropdown-item
              .value=${option.value}
              class=${option.value === value ? "selected" : ""}
            >
              ${option.label}
            </ha-dropdown-item>
          `
        )}
      </ha-dropdown>
    `;
  }

  private _startImport() {
    this._clearSelection();
    this._periodBeforeImport = undefined;
    this._importing = true;
  }

  private _importChanged(
    ev: CustomEvent<{ value: ImportPreview | undefined }>
  ) {
    const preview = ev.detail.value;
    this._importPreview = preview;
    const first = this._history?.first;
    if (!preview?.rows.length || first == null) {
      return;
    }
    const startDay = new Date(preview.rows[0].start);
    startDay.setHours(0, 0, 0, 0);
    const endDay = new Date(first);
    endDay.setHours(0, 0, 0, 0);
    endDay.setDate(endDay.getDate() + IMPORT_DAYS_AFTER);
    const start = startDay.getTime();
    const end = endDay.getTime();
    if (start === this._start && end === this._end) {
      return;
    }
    this._periodBeforeImport ??= { start: this._start, end: this._end };
    this._start = start;
    this._end = end;
    this._loadRows();
  }

  private _importApplied() {
    this._periodBeforeImport = undefined;
    this._closeImport();
    this._loadRows();
    this._loadHistory();
  }

  private _closeImport() {
    this._importing = false;
    this._importPreview = undefined;
    const before = this._periodBeforeImport;
    if (before) {
      this._periodBeforeImport = undefined;
      this._start = before.start;
      this._end = before.end;
      this._loadRows();
    }
  }

  private _anomalySelected(ev: CustomEvent<{ value: Anomaly }>) {
    if (this._importing) {
      return;
    }
    const { start, end } = ev.detail.value;
    this._selection = { start, end };
    this._chart?.focusRange(this._selection, true);
  }

  private _chartRangeSelected(
    ev: CustomEvent<{ value: TimeRange | undefined; single?: boolean }>
  ) {
    if (this._importing) {
      return;
    }
    const range = ev.detail.value;
    const hit =
      range && ev.detail.single
        ? this._anomalies
            .filter(
              (anomaly) =>
                anomaly.start < range.end && anomaly.end > range.start
            )
            .sort(
              (a, b) => Number(b.type === "gap") - Number(a.type === "gap")
            )[0]
        : undefined;
    this._selection = hit ? { start: hit.start, end: hit.end } : range;
    if (hit) {
      this._chart?.focusRange(hit);
    }
  }

  private _clearSelection() {
    this._selection = undefined;
    this._operation = undefined;
    this._chart?.restoreZoom();
  }

  private _showsAll(): boolean {
    const history = this._history;
    return (
      history?.first != null &&
      this._start <= history.first &&
      this._end >= history.last! + HOUR
    );
  }

  private _showAll() {
    const today = new Date();
    today.setHours(24, 0, 0, 0);
    this._setPeriod(floorHour(this._history!.first!), today.getTime());
  }

  private _setPeriod(start: number, end: number) {
    this._start = start;
    this._end = end;
    this._selection = undefined;
    this._operation = undefined;
    this._loadRows();
  }

  private _periodChanged(
    ev: CustomEvent<{ value: { startDate: Date; endDate: Date } }>
  ) {
    const start = floorHour(ev.detail.value.startDate.getTime());
    const end = ceilHour(ev.detail.value.endDate.getTime());
    this._setPeriod(start, Math.max(end, start + DAY));
  }

  private _viewChanged(ev: HaDropdownSelectEvent) {
    this._view = ev.detail.item.value as ChartView;
  }

  private _dailyChanged(ev: CustomEvent<{ value: boolean }>) {
    this._daily = ev.detail.value;
  }

  private _groupingChanged(ev: HaDropdownSelectEvent) {
    this._grouping = ev.detail.item.value as ChartGrouping;
  }

  private _rangeSelected(ev: CustomEvent<{ value: TimeRange | undefined }>) {
    this._selection = ev.detail.value;
    if (!this._selection) {
      this._operation = undefined;
    }
  }

  private _operationChanged(ev: CustomEvent<{ value: Operation | undefined }>) {
    this._operation = ev.detail.value;
  }

  private _operationApplied() {
    this._chart?.keepZoom();
    this._clearSelection();
    this._loadRows();
    this._loadHistory();
  }

  private _closePanel() {
    this._clearSelection();
  }

  private _zoomSelection() {
    if (this._selection) {
      this._chart?.focusRange(this._selection, true);
    }
  }

  private async _sheetResized(ev: CustomEvent<{ height: number }>) {
    this._sheetHeight = ev.detail.height;
    await this.updateComplete;
    this._chartCard?.scrollIntoView({ block: "start", behavior: "smooth" });
  }

  static styles = css`
    :host {
      display: block;
      height: 100%;
    }
    .header {
      display: flex;
      flex-direction: column;
      line-height: var(--ha-line-height-condensed);
      min-width: 0;
    }
    .header span {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .context {
      font-size: var(--ha-font-size-s);
      color: var(--secondary-text-color);
    }
    .layout {
      display: flex;
      flex-direction: column;
      height: 100%;
    }
    .top {
      display: flex;
      flex-direction: column;
      gap: var(--ha-space-4);
      padding: var(--ha-space-4) var(--ha-space-4) 0;
    }
    .columns {
      display: flex;
      flex: 1;
      min-height: 0;
    }
    .main {
      flex: 1;
      min-width: 0;
      overflow: auto;
      box-sizing: border-box;
      display: flex;
      flex-direction: column;
      gap: var(--ha-space-4);
      padding: var(--ha-space-4);
    }
    .side {
      display: flex;
      flex-direction: column;
      gap: var(--ha-space-4);
      width: 360px;
      flex-shrink: 0;
      box-sizing: border-box;
      padding: var(--ha-space-4);
      padding-inline-start: 0;
      overflow: auto;
    }
    .correction {
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      padding: 0;
      overflow: hidden;
    }
    .correction sd-correction-panel,
    .correction sd-import-panel {
      flex: 1;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ha-space-3);
    }
    ha-dropdown ha-assist-chip {
      --ha-assist-chip-trailing-space: 8px;
    }
    ha-dropdown-item.selected {
      border: 1px solid var(--primary-color);
      font-weight: var(--ha-font-weight-medium);
      color: var(--primary-color);
      background-color: var(--ha-color-fill-primary-quiet-resting);
    }
    ha-card {
      padding: var(--ha-space-3);
    }
    .chart {
      position: relative;
      scroll-margin-top: var(--ha-space-2);
    }
    .no-data {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      color: var(--secondary-text-color);
      pointer-events: none;
    }
    .list {
      padding: 0;
    }
    .side .list {
      flex-shrink: 0;
    }
    .loading {
      display: flex;
      justify-content: center;
      padding: var(--ha-space-8);
    }
    ha-snap-bottom-sheet sd-correction-panel,
    ha-snap-bottom-sheet sd-import-panel {
      height: 100%;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-detail-page": SdDetailPage;
  }
}
