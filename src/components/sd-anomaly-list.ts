import {
  mdiArrowExpandHorizontal,
  mdiCheckCircleOutline,
  mdiSort,
  mdiTrendingDown,
  mdiTrendingUp,
} from "@mdi/js";
import type { PropertyValues } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import memoizeOne from "memoize-one";
import { fireEvent } from "../../homeassistant-frontend/src/common/dom/fire_event";
import "../../homeassistant-frontend/src/components/ha-dropdown";
import type { HaDropdownSelectEvent } from "../../homeassistant-frontend/src/components/ha-dropdown";
import "../../homeassistant-frontend/src/components/ha-dropdown-item";
import "../../homeassistant-frontend/src/components/ha-empty-state";
import "../../homeassistant-frontend/src/components/ha-icon-button";
import "../../homeassistant-frontend/src/components/ha-svg-icon";
import "../../homeassistant-frontend/src/components/item/ha-list-item-button";
import "../../homeassistant-frontend/src/components/list/ha-list-base";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";
import { formatHourRange, formatValue } from "../data/format";
import type { Anomaly, AnomalyType, HourRow } from "../data/types";
import { HOUR, hoursBetween } from "../data/types";
import { localize } from "../localize";

type Sort = "date" | "size";

const SORTS: Sort[] = ["date", "size"];

const ICONS: Record<AnomalyType, string> = {
  gap: mdiArrowExpandHorizontal,
  negative: mdiTrendingDown,
  spike: mdiTrendingUp,
};

@customElement("sd-anomaly-list")
export class SdAnomalyList extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property({ attribute: false }) public anomalies: Anomaly[] = [];

  @property({ attribute: false }) public rows: HourRow[] = [];

  @property() public unit?: string;

  @property({ type: Number }) public total?: number;

  @state() private _sort: Sort = "date";

  private _rowsByStart = new Map<number, HourRow>();

  private _sorted = memoizeOne(
    (anomalies: Anomaly[], sort: Sort, _rows: HourRow[]): Anomaly[] =>
      sort === "date"
        ? anomalies
        : [...anomalies].sort(
            (a, b) =>
              Number(a.type === "gap") - Number(b.type === "gap") ||
              Math.abs(this._amount(b)) - Math.abs(this._amount(a))
          )
  );

  protected willUpdate(changedProps: PropertyValues<this>) {
    if (changedProps.has("rows")) {
      this._rowsByStart = new Map(this.rows.map((row) => [row.start, row]));
    }
  }

  protected render() {
    if (!this.anomalies.length) {
      return html`
        <div class="title">
          ${localize(this.hass, "detail.anomalies.title")}
        </div>
        <ha-empty-state
          .icon=${mdiCheckCircleOutline}
          .description=${localize(this.hass, "detail.anomalies.none")}
        ></ha-empty-state>
        ${this._renderTotal()}
      `;
    }
    return html`
      <div class="title">
        <span>
          ${localize(this.hass, "detail.anomalies.title")}
          <span class="count">${this.anomalies.length}</span>
        </span>
        ${this.anomalies.length > 1 ? this._renderSort() : nothing}
      </div>
      <ha-list-base aria-label=${localize(this.hass, "detail.anomalies.title")}>
        ${this._sorted(this.anomalies, this._sort, this.rows).map((anomaly) => {
          const type = localize(
            this.hass,
            `detail.anomalies.type.${anomaly.type}`
          );
          const range = formatHourRange(
            this.hass,
            anomaly.start,
            anomaly.type === "gap"
              ? anomaly.start + (anomaly.missing ?? 1) * HOUR
              : anomaly.end
          );
          const value = this._value(anomaly);
          return html`
            <ha-list-item-button
              .headline=${range}
              .anomaly=${anomaly}
              title=${type}
              aria-label=${`${type}, ${range}, ${value}`}
              @click=${this._select}
            >
              <ha-svg-icon
                slot="start"
                class=${anomaly.type}
                .path=${ICONS[anomaly.type]}
              ></ha-svg-icon>
              <span slot="end" class="value">${value}</span>
            </ha-list-item-button>
          `;
        })}
      </ha-list-base>
      ${this._renderTotal()}
    `;
  }

  private _renderSort() {
    return html`
      <ha-dropdown @wa-select=${this._sortChanged}>
        <ha-icon-button
          slot="trigger"
          .label=${localize(this.hass, "detail.anomalies.sort")}
          .path=${mdiSort}
        ></ha-icon-button>
        ${SORTS.map(
          (sort) => html`
            <ha-dropdown-item
              .value=${sort}
              class=${sort === this._sort ? "selected" : ""}
            >
              ${localize(this.hass, `detail.anomalies.sort_by.${sort}`)}
            </ha-dropdown-item>
          `
        )}
      </ha-dropdown>
    `;
  }

  private _sortChanged(ev: HaDropdownSelectEvent) {
    this._sort = ev.detail.item.value as Sort;
  }

  private _renderTotal() {
    if (this.total === undefined) {
      return nothing;
    }
    if (!this.total) {
      return html`<div class="total">
        ${localize(this.hass, "detail.anomalies.total_none")}
      </div>`;
    }
    return html`
      <div class="total">
        <button type="button" @click=${this._showAll}>
          ${localize(this.hass, "detail.anomalies.total", {
            count: this.total,
          })}
        </button>
      </div>
    `;
  }

  private _showAll() {
    fireEvent(this, "show-all");
  }

  private _amount(anomaly: Anomaly): number {
    if (anomaly.type === "gap") {
      return anomaly.missing ?? 1;
    }
    const changes = hoursBetween(anomaly.start, anomaly.end).map(
      (hour) => this._rowsByStart.get(hour)?.change ?? 0
    );
    return anomaly.type === "negative"
      ? Math.min(...changes)
      : changes.reduce((total, change) => total + change, 0);
  }

  private _value(anomaly: Anomaly): string {
    const amount = this._amount(anomaly);
    return anomaly.type === "gap"
      ? localize(this.hass, "panel.hours", { count: amount })
      : formatValue(this.hass, amount, this.unit);
  }

  private _select(ev: Event) {
    fireEvent(this, "anomaly-selected", {
      value: (ev.currentTarget as HTMLElement & { anomaly: Anomaly }).anomaly,
    });
  }

  static styles = css`
    :host {
      display: block;
    }
    .title {
      display: flex;
      align-items: center;
      justify-content: space-between;
      min-height: 36px;
      padding: var(--ha-space-3) var(--ha-space-2) var(--ha-space-1)
        var(--ha-space-4);
      font-size: var(--ha-font-size-l);
      font-weight: var(--ha-font-weight-medium);
      --ha-icon-button-size: 36px;
      --mdc-icon-size: 20px;
    }
    ha-dropdown-item.selected {
      border: 1px solid var(--primary-color);
      font-weight: var(--ha-font-weight-medium);
      color: var(--primary-color);
      background-color: var(--ha-color-fill-primary-quiet-resting);
    }
    ha-list-item-button {
      --ha-row-item-min-height: 36px;
      --ha-row-item-padding-block: var(--ha-space-1);
      --ha-row-item-gap: var(--ha-space-3);
      --mdc-icon-size: 20px;
    }
    .count {
      margin-inline-start: var(--ha-space-1);
      color: var(--secondary-text-color);
      font-weight: var(--ha-font-weight-normal);
    }
    .total {
      padding: 0 var(--ha-space-4) var(--ha-space-4);
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
      text-align: center;
    }
    .total button {
      padding: 0;
      border: none;
      background: none;
      color: var(--primary-color);
      font: inherit;
      text-decoration: underline;
      cursor: pointer;
    }
    .total button:focus-visible {
      outline: 2px solid var(--primary-color);
      outline-offset: 2px;
      border-radius: var(--ha-border-radius-sm);
    }
    ha-list-base + .total {
      padding-top: var(--ha-space-2);
    }
    ha-empty-state {
      --ha-empty-state-icon-size: 40px;
    }
    ha-svg-icon.gap {
      color: var(--warning-color);
    }
    ha-svg-icon.negative,
    ha-svg-icon.spike {
      color: var(--error-color);
    }
    .value {
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-anomaly-list": SdAnomalyList;
  }
  interface HASSDomEvents {
    "anomaly-selected": { value: Anomaly };
    "show-all": undefined;
  }
}
