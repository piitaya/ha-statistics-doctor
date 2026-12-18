import {
  computeEntityEntryNameParts,
  computeEntityNameParts,
} from "../../homeassistant-frontend/src/common/entity/compute_entity_name_display";
import { computeRTL } from "../../homeassistant-frontend/src/common/util/compute_rtl";
import type { StatisticsMetaData } from "../../homeassistant-frontend/src/data/recorder";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";

export interface StatisticName {
  name: string;
  device?: string;
  area?: string;
  // "Area ▸ Device", as in the entity picker
  context?: string;
}

export const computeStatisticName = (
  hass: HomeAssistant,
  statisticId: string,
  metadata?: StatisticsMetaData
): StatisticName => {
  const stateObj = hass.states[statisticId];
  const entry = hass.entities[statisticId];
  const parts = stateObj
    ? computeEntityNameParts(stateObj, hass)
    : entry
      ? computeEntityEntryNameParts(entry, hass)
      : undefined;

  if (!parts) {
    return { name: metadata?.name || statisticId };
  }

  const isRTL = computeRTL(
    hass.language,
    hass.translationMetadata.translations
  );
  const context = [
    parts.area,
    parts.parent_device,
    parts.entity ? parts.device : undefined,
  ]
    .filter(Boolean)
    .join(isRTL ? " ◂ " : " ▸ ");

  return {
    name: parts.entity || parts.device || metadata?.name || statisticId,
    device: parts.device,
    area: parts.area,
    context: context || undefined,
  };
};
