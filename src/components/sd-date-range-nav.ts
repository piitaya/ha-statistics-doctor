import type { PropertyValues } from "lit";
import { customElement, property } from "lit/decorators";
import type { DateRange } from "../../homeassistant-frontend/src/common/datetime/calc_date_range";
import { calcDateRange } from "../../homeassistant-frontend/src/common/datetime/calc_date_range";
import {
  formatDateShort,
  formatDateVeryShort,
} from "../../homeassistant-frontend/src/common/datetime/format_date";
import { HaDateRangeNav } from "../../homeassistant-frontend/src/components/date-picker/ha-date-range-nav";
import type { DateRangePickerRanges } from "../../homeassistant-frontend/src/components/date-picker/ha-date-range-picker";

const RANGE_KEYS: DateRange[] = [
  "today",
  "yesterday",
  "this_week",
  "now-7d",
  "this_month",
  "now-30d",
  "this_year",
  "now-12m",
];

@customElement("sd-date-range-nav")
export class SdDateRangeNav extends HaDateRangeNav {
  @property({ attribute: false }) public allStart?: number;

  @property({ attribute: false }) public allLabel?: string;

  protected override willUpdate(changedProps: PropertyValues): void {
    super.willUpdate(changedProps);
    if (
      changedProps.has("_i18n") ||
      changedProps.has("_hassConfig") ||
      changedProps.has("allStart") ||
      changedProps.has("allLabel")
    ) {
      const ranges: DateRangePickerRanges = {};
      RANGE_KEYS.forEach((key) => {
        ranges[
          this._i18n.localize(`ui.components.date-range-picker.ranges.${key}`)
        ] = calcDateRange(this._i18n.locale, this._hassConfig, key);
      });
      if (this.allStart !== undefined && this.allLabel) {
        ranges[this.allLabel] = [
          new Date(this.allStart),
          calcDateRange(this._i18n.locale, this._hassConfig, "today")[1],
        ];
      }
      this.ranges = ranges;
    }
  }

  protected override _formatRange(separator: string): string {
    const sameYear =
      this.startDate.getFullYear() === this.endDate.getFullYear();
    return (
      (sameYear ? formatDateVeryShort : formatDateShort)(
        this.startDate,
        this._i18n.locale,
        this._hassConfig
      ) +
      separator +
      formatDateShort(this.endDate, this._i18n.locale, this._hassConfig)
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-date-range-nav": SdDateRangeNav;
  }
}
