import type { EntityNamePartsOptions } from "../../homeassistant-frontend/src/common/entity/compute_entity_name_display";
import {
  computeEntityEntryNameParts,
  computeEntityNameParts,
} from "../../homeassistant-frontend/src/common/entity/compute_entity_name_display";
import { computeRTL } from "../../homeassistant-frontend/src/common/util/compute_rtl";
import type { StatisticsMetaData } from "../../homeassistant-frontend/src/data/recorder";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";

export interface StatisticName {
  name: string;
  // The devices the entity belongs to, even when its name leaves them out
  device?: string;
  parent_device?: string;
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
  const computeParts = (options?: EntityNamePartsOptions) =>
    stateObj
      ? computeEntityNameParts(stateObj, hass, options)
      : entry
        ? computeEntityEntryNameParts(entry, hass, options)
        : undefined;
  const parts = computeParts();

  if (!parts) {
    return { name: metadata?.name || statisticId };
  }
  const owners = computeParts({ followContext: false });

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
    device: owners?.device,
    parent_device: owners?.parent_device,
    area: parts.area,
    context: context || undefined,
  };
};
