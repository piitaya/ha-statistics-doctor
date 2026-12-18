import { css, html, LitElement, nothing } from "lit";
import { customElement, property } from "lit/decorators";
import memoizeOne from "memoize-one";
import { formatShortDateTimeWithYear } from "../../homeassistant-frontend/src/common/datetime/format_date_time";
import { formatNumber } from "../../homeassistant-frontend/src/common/number/format_number";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";
import { formatShare, formatValue } from "../data/format";
import type { History } from "../data/summary";
import { summarize } from "../data/summary";
import type { HourRow, StatisticKind } from "../data/types";
import { localize } from "../localize";

@customElement("sd-summary")
export class SdSummary extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property() public kind: StatisticKind = "sum";

  @property({ attribute: false }) public rows: HourRow[] = [];

  @property({ attribute: false }) public history?: History;

  @property({ type: Number }) public start!: number;

  @property({ type: Number }) public end!: number;

  @property() public unit?: string;

  private _summarize = memoizeOne(summarize);

  protected render() {
    const period = this._summarize(
      this.rows,
      this.kind,
      { start: this.start, end: this.end },
      this.history
    );
    const value = (number?: number) =>
      number === undefined ? "–" : formatValue(this.hass, number, this.unit);
    return html`
      <div class="title">${localize(this.hass, "summary.title")}</div>
      ${
        this.history
          ? html`
              <dl>
                ${this._row("summary.first", this._date(this.history.first))}
                ${this._row("summary.last", this._date(this.history.last))}
                ${this._row(
                  "summary.count",
                  formatNumber(this.history.count, this.hass.locale)
                )}
              </dl>
            `
          : nothing
      }
      <div class="subtitle">${localize(this.hass, "summary.period")}</div>
      <dl>
        ${this._row(
          "summary.hours",
          formatShare(this.hass, period.hours, period.expected)
        )}
        ${this._row(
          "summary.hours_total",
          formatNumber(period.expected, this.hass.locale)
        )}
        ${
          this.kind === "sum"
            ? this._row("summary.total", value(period.total))
            : html`
                ${this._row("panel.min", value(period.min))}
                ${this._row("panel.mean", value(period.mean))}
                ${this._row("panel.max", value(period.max))}
              `
        }
      </dl>
    `;
  }

  private _row(label: string, value: string) {
    return html`
      <div class="row">
        <dt>${localize(this.hass, label)}</dt>
        <dd>${value}</dd>
      </div>
    `;
  }

  private _date(time: number | null): string {
    return time === null
      ? "–"
      : formatShortDateTimeWithYear(
          new Date(time),
          this.hass.locale,
          this.hass.config
        );
  }

  static styles = css`
    :host {
      display: block;
      padding-bottom: var(--ha-space-3);
    }
    .title {
      padding: var(--ha-space-4) var(--ha-space-4) var(--ha-space-2);
      font-size: var(--ha-font-size-l);
      font-weight: var(--ha-font-weight-medium);
    }
    .subtitle {
      margin-top: var(--ha-space-2);
      padding: var(--ha-space-3) var(--ha-space-4) var(--ha-space-1);
      border-top: 1px solid var(--divider-color);
      color: var(--secondary-text-color);
      font-size: var(--ha-font-size-s);
      font-weight: var(--ha-font-weight-medium);
    }
    dl {
      margin: 0;
      padding: 0 var(--ha-space-4);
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
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-summary": SdSummary;
  }
}
