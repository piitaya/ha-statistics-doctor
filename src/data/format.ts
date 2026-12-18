import {
  formatShortDateTime,
  formatShortDateTimeWithYear,
} from "../../homeassistant-frontend/src/common/datetime/format_date_time";
import { formatTime } from "../../homeassistant-frontend/src/common/datetime/format_time";
import { formatNumber } from "../../homeassistant-frontend/src/common/number/format_number";
import { blankBeforePercent } from "../../homeassistant-frontend/src/common/translations/blank_before_percent";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";
import { DAY } from "./types";

type Formatting = Pick<HomeAssistant, "locale" | "config">;

export const formatValue = (
  hass: Formatting,
  value: number,
  unit?: string | null
): string => {
  const magnitude = Math.abs(value);
  const text = formatNumber(value, hass.locale, {
    maximumFractionDigits: magnitude >= 1000 ? 1 : magnitude >= 10 ? 2 : 3,
  });
  return unit ? `${text} ${unit}` : text;
};

export const formatShare = (
  hass: Formatting,
  count: number,
  total: number
): string => {
  const text = formatNumber(count, hass.locale);
  if (!total) {
    return text;
  }
  const percent = formatNumber(
    Math.floor((count / total) * 1000) / 10,
    hass.locale
  );
  return `${text} (${percent}${blankBeforePercent(hass.locale)}%)`;
};

export const formatHour = (hass: Formatting, time: number): string => {
  const date = new Date(time);
  return date.getFullYear() === new Date().getFullYear()
    ? formatShortDateTime(date, hass.locale, hass.config)
    : formatShortDateTimeWithYear(date, hass.locale, hass.config);
};

export const formatHourRange = (
  hass: Formatting,
  start: number,
  end: number
): string => {
  const endText =
    end - start < DAY
      ? formatTime(new Date(end), hass.locale, hass.config)
      : formatHour(hass, end);
  return `${formatHour(hass, start)} – ${endText}`;
};
