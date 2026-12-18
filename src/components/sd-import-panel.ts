import { mdiClose } from "@mdi/js";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import { fireEvent } from "../../homeassistant-frontend/src/common/dom/fire_event";
import { formatNumber } from "../../homeassistant-frontend/src/common/number/format_number";
import "../../homeassistant-frontend/src/components/ha-alert";
import "../../homeassistant-frontend/src/components/ha-button";
import "../../homeassistant-frontend/src/components/ha-date-input";
import "../../homeassistant-frontend/src/components/ha-icon-button";
import type {
  Statistics,
  StatisticsMetaData,
} from "../../homeassistant-frontend/src/data/recorder";
import { getStatisticIds } from "../../homeassistant-frontend/src/data/recorder_statistic_ids";
import { showConfirmationDialog } from "../../homeassistant-frontend/src/dialogs/generic/show-dialog-box";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";
import { showToast } from "../../homeassistant-frontend/src/util/toast";
import { formatHour } from "../data/format";
import { computeStatisticName } from "../data/naming";
import type { History } from "../data/summary";
import type { HourRow } from "../data/types";
import { localize } from "../localize";
import "./sd-statistic-picker";

export interface ImportPreview {
  rows: HourRow[];
  // What the stored sums go up by
  total: number;
}

const dateValue = (time: number): string => {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

@customElement("sd-import-panel")
export class SdImportPanel extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property({ attribute: false }) public metadata!: StatisticsMetaData;

  @property({ type: Number }) public first!: number;

  @state() private _statistics?: StatisticsMetaData[];

  @state() private _sourceId?: string;

  @state() private _sourceFirst?: number | null;

  @state() private _start?: number;

  @state() private _rows?: HourRow[];

  @state() private _error?: string;

  @state() private _applying = false;

  protected firstUpdated() {
    this._loadStatistics();
  }

  private async _loadStatistics() {
    const {
      statistic_id: ownId,
      unit_class: unitClass,
      statistics_unit_of_measurement: unit,
      has_sum: hasSum,
    } = this.metadata;
    let statistics: StatisticsMetaData[] = [];
    try {
      statistics = await getStatisticIds(this.hass, hasSum ? "sum" : "mean");
    } catch (_err) {
      // The picker then shows that there is no statistic
    }
    this._statistics = statistics.filter(
      (other) =>
        other.statistic_id !== ownId &&
        (unitClass
          ? other.unit_class === unitClass
          : other.statistics_unit_of_measurement === unit)
    );
  }

  protected render() {
    const hasData = this._sourceFirst != null && this._sourceFirst < this.first;
    return html`
      <div class="header">
        <div class="title">${localize(this.hass, "import.title")}</div>
        <ha-icon-button
          .label=${this.hass.localize("ui.common.close")}
          .path=${mdiClose}
          @click=${this._close}
        ></ha-icon-button>
      </div>
      <div class="content">
        <sd-statistic-picker
          .hass=${this.hass}
          .label=${localize(this.hass, "panel.statistic")}
          .value=${this._sourceId}
          .statistics=${this._statistics}
          @value-changed=${this._sourceChanged}
        ></sd-statistic-picker>
        ${
          hasData
            ? html`
                <ha-date-input
                  .locale=${this.hass.locale}
                  .label=${localize(this.hass, "panel.start")}
                  .value=${dateValue(this._start!)}
                  .min=${dateValue(this._sourceFirst!)}
                  .max=${dateValue(this.first - 1)}
                  @value-changed=${this._startChanged}
                ></ha-date-input>
              `
            : nothing
        }
        <dl>
          <div class="row">
            <dt>${localize(this.hass, "panel.end")}</dt>
            <dd>${formatHour(this.hass, this.first)}</dd>
          </div>
          ${
            hasData && this._rows
              ? html`<div class="row">
                  <dt>${localize(this.hass, "import.hours")}</dt>
                  <dd>${formatNumber(this._rows.length, this.hass.locale)}</dd>
                </div>`
              : nothing
          }
        </dl>
        ${
          this._sourceId && this._sourceFirst !== undefined && !hasData
            ? html`<p class="secondary">
                ${localize(this.hass, "import.nothing")}
              </p>`
            : nothing
        }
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
          .disabled=${!this._rows?.length}
          .loading=${this._applying}
          @click=${this._apply}
        >
          ${localize(this.hass, "import.apply")}
        </ha-button>
      </div>
    `;
  }

  private _close() {
    fireEvent(this, "panel-closed");
  }

  private _setRows(rows: HourRow[] | undefined, total = 0) {
    this._rows = rows;
    fireEvent(this, "import-changed", {
      value: rows?.length ? { rows, total } : undefined,
    });
  }

  private async _sourceChanged(ev: CustomEvent<{ value?: string }>) {
    const sourceId = ev.detail.value || undefined;
    this._sourceId = sourceId;
    this._sourceFirst = undefined;
    this._start = undefined;
    this._error = undefined;
    this._setRows(undefined);
    if (!sourceId) {
      return;
    }
    let first: number | null = null;
    try {
      const history = await this.hass.callWS<History>({
        type: "statistics_doctor/summary",
        statistic_id: sourceId,
      });
      first = history.first;
    } catch (_err) {
      // Handled as a statistic without data
    }
    if (sourceId !== this._sourceId) {
      return;
    }
    this._sourceFirst = first;
    if (first !== null && first < this.first) {
      this._start = first;
      this._loadRows();
    }
  }

  private _startChanged(ev: CustomEvent<{ value?: string }>) {
    if (!ev.detail.value || this._sourceFirst == null) {
      return;
    }
    const start = Math.max(
      this._sourceFirst,
      new Date(`${ev.detail.value}T00:00:00`).getTime()
    );
    if (start === this._start) {
      return;
    }
    this._start = start;
    this._loadRows();
  }

  private async _loadRows() {
    const sourceId = this._sourceId!;
    const start = this._start!;
    const { has_sum: hasSum, unit_class: unitClass } = this.metadata;
    const unit = this.metadata.statistics_unit_of_measurement;
    this._error = undefined;
    this._setRows(undefined);
    try {
      const result = await this.hass.callWS<Statistics>({
        type: "recorder/statistics_during_period",
        start_time: new Date(start).toISOString(),
        end_time: new Date(this.first).toISOString(),
        statistic_ids: [sourceId],
        period: "hour",
        types: hasSum ? ["change", "sum", "state"] : ["mean", "min", "max"],
        units: unitClass && unit ? { [unitClass]: unit } : undefined,
      });
      if (sourceId !== this._sourceId || start !== this._start) {
        return;
      }
      const rows: HourRow[] = (result[sourceId] ?? []).filter((row) =>
        hasSum ? row.sum != null : row.mean != null
      );
      if (!hasSum || !rows.length) {
        this._setRows(rows);
        return;
      }
      const base = rows[0].sum! - (rows[0].change ?? 0);
      this._setRows(
        rows.map((row) => ({ ...row, sum: row.sum! - base })),
        rows[rows.length - 1].sum! - base
      );
    } catch (err: any) {
      if (sourceId === this._sourceId && start === this._start) {
        this._error = this._errorText(err);
      }
    }
  }

  private _errorText(err: any): string {
    const key = `panel.errors.${err.code}`;
    const known = localize(this.hass, key);
    return known !== key
      ? known
      : localize(this.hass, "panel.errors.unknown", {
          message: err.message ?? String(err.code),
        });
  }

  private async _apply() {
    if (!this._rows?.length || !this._sourceId || this._applying) {
      return;
    }
    const source = this._statistics?.find(
      (item) => item.statistic_id === this._sourceId
    );
    const confirmed = await showConfirmationDialog(this, {
      title: localize(this.hass, "import.confirm_title"),
      text: localize(
        this.hass,
        this.metadata.has_sum
          ? "import.confirm_text_sum"
          : "import.confirm_text",
        {
          count: this._rows.length,
          name: computeStatisticName(this.hass, this._sourceId, source).name,
        }
      ),
      confirmText: localize(this.hass, "import.apply"),
    });
    if (!confirmed) {
      return;
    }
    this._applying = true;
    this._error = undefined;
    try {
      const count = await this.hass.callWS<number>({
        type: "statistics_doctor/import",
        statistic_id: this.metadata.statistic_id,
        source_statistic_id: this._sourceId,
        start_time: new Date(this._start!).toISOString(),
      });
      showToast(this, {
        message: localize(this.hass, "import.applied", { count }),
      });
      fireEvent(this, "import-applied");
    } catch (err: any) {
      this._error = this._errorText(err);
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
    .title {
      font-size: var(--ha-font-size-l);
      font-weight: var(--ha-font-weight-medium);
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
    .secondary {
      margin: 0;
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
    }
    dl {
      margin: 0;
    }
    .row {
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
    "sd-import-panel": SdImportPanel;
  }
  interface HASSDomEvents {
    "import-changed": { value: ImportPreview | undefined };
    "import-applied": undefined;
  }
}
