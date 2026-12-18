import { mdiChartLine, mdiShape } from "@mdi/js";
import type { HassEntity } from "home-assistant-js-websocket";
import type { PropertyValues } from "lit";
import { html, LitElement, nothing } from "lit";
import { customElement, property, query } from "lit/decorators";
import { ifDefined } from "lit/directives/if-defined";
import memoizeOne from "memoize-one";
import { fireEvent } from "../../homeassistant-frontend/src/common/dom/fire_event";
import { computeEntitySearchLabels } from "../../homeassistant-frontend/src/common/entity/compute_entity_name_display";
import { caseInsensitiveStringCompare } from "../../homeassistant-frontend/src/common/string/compare";
import { blankBeforePercent } from "../../homeassistant-frontend/src/common/translations/blank_before_percent";
import "../../homeassistant-frontend/src/components/entity/state-badge";
import "../../homeassistant-frontend/src/components/ha-combo-box-item";
import "../../homeassistant-frontend/src/components/ha-generic-picker";
import type { HaGenericPicker } from "../../homeassistant-frontend/src/components/ha-generic-picker";
import type { PickerComboBoxItem } from "../../homeassistant-frontend/src/components/ha-picker-combo-box";
import type { PickerValueRenderer } from "../../homeassistant-frontend/src/components/ha-picker-field";
import "../../homeassistant-frontend/src/components/ha-svg-icon";
import { domainToName } from "../../homeassistant-frontend/src/data/integration";
import type { StatisticsMetaData } from "../../homeassistant-frontend/src/data/recorder";
import type { HomeAssistant } from "../../homeassistant-frontend/src/types";
import { computeStatisticName } from "../data/naming";
import type { Suggestion } from "../data/suggest";
import { localize } from "../localize";

interface StatisticItem extends PickerComboBoxItem {
  stateObj?: HassEntity;
  score?: string;
}

const SEARCH_KEYS = [
  { name: "search_labels.entityName", weight: 10 },
  { name: "search_labels.label", weight: 10 },
  { name: "search_labels.friendlyName", weight: 9 },
  { name: "search_labels.deviceName", weight: 8 },
  { name: "search_labels.parentDeviceName", weight: 6 },
  { name: "search_labels.areaName", weight: 6 },
  { name: "search_labels.domainName", weight: 4 },
  { name: "id", weight: 3 },
];

@customElement("sd-statistic-picker")
export class SdStatisticPicker extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property() public label?: string;

  @property() public value?: string;

  @property({ attribute: false }) public statistics?: StatisticsMetaData[];

  @property({ attribute: false }) public suggestions?: Suggestion[];

  @query("ha-generic-picker") private _picker?: HaGenericPicker;

  protected updated(changedProps: PropertyValues<this>) {
    if (changedProps.has("statistics") || changedProps.has("suggestions")) {
      this._picker?.requestUpdate();
    }
  }

  private _item(statisticId: string, metadata?: StatisticsMetaData) {
    const hass = this.hass;
    const stateObj = hass.states[statisticId] as HassEntity | undefined;
    const name = computeStatisticName(hass, statisticId, metadata);
    if (stateObj) {
      const labels = computeEntitySearchLabels(stateObj, hass);
      return {
        id: statisticId,
        primary: name.name,
        secondary: name.context,
        stateObj,
        search_labels: labels,
        sorting_label: ["0", labels.deviceName, labels.entityName].join("_"),
      } satisfies StatisticItem;
    }
    const external = statisticId.includes(":") && !statisticId.includes(".");
    const domainName = external
      ? domainToName(hass.localize, statisticId.split(":")[0])
      : null;
    return {
      id: statisticId,
      primary: name.name,
      secondary:
        domainName ??
        name.context ??
        hass.localize("ui.components.statistic-picker.no_state"),
      icon_path: external ? mdiChartLine : mdiShape,
      search_labels: { label: name.name, domainName },
      sorting_label: [external ? "1" : "2", name.name].join("_"),
    } satisfies StatisticItem;
  }

  private _items = memoizeOne(
    (
      statistics: StatisticsMetaData[] | undefined,
      suggestions: Suggestion[] | undefined,
      _states: HomeAssistant["states"],
      _entities: HomeAssistant["entities"],
      _devices: HomeAssistant["devices"],
      _areas: HomeAssistant["areas"],
      language: string
    ): (StatisticItem | string)[] | undefined => {
      if (!statistics) {
        return undefined;
      }
      const byId = new Map(
        statistics.map((metadata) => [metadata.statistic_id, metadata])
      );
      const suggested = (suggestions ?? []).filter((suggestion) =>
        byId.has(suggestion.statisticId)
      );
      const suggestedIds = new Set(
        suggested.map((suggestion) => suggestion.statisticId)
      );
      const others = statistics
        .filter((metadata) => !suggestedIds.has(metadata.statistic_id))
        .map((metadata) => this._item(metadata.statistic_id, metadata))
        .sort((a, b) =>
          caseInsensitiveStringCompare(
            a.sorting_label,
            b.sorting_label,
            language
          )
        );
      if (!suggested.length) {
        return others;
      }
      const percent = `${blankBeforePercent(this.hass.locale)}%`;
      return [
        localize(this.hass, "panel.suggestions"),
        ...suggested.map((suggestion) => ({
          ...this._item(
            suggestion.statisticId,
            byId.get(suggestion.statisticId)
          ),
          score: localize(this.hass, "panel.similarity", {
            score: `${Math.round(suggestion.score * 100)}${percent}`,
          }),
        })),
        localize(this.hass, "panel.other_statistics"),
        ...others,
      ];
    }
  );

  private _getItems = () =>
    this._items(
      this.statistics,
      this.suggestions,
      this.hass.states,
      this.hass.entities,
      this.hass.devices,
      this.hass.areas,
      this.hass.language
    );

  private _renderStart(item: StatisticItem) {
    return item.stateObj
      ? html`<state-badge
          slot="start"
          .stateObj=${item.stateObj}
        ></state-badge>`
      : html`<ha-svg-icon
          style="margin: 0 4px"
          slot="start"
          .path=${item.icon_path}
        ></ha-svg-icon>`;
  }

  private _rowRenderer = (item: StatisticItem, index: number) => html`
    <ha-combo-box-item .borderTop=${index !== 0} title=${ifDefined(item.score)}>
      ${this._renderStart(item)}
      <span slot="headline">${item.primary}</span>
      ${
        item.secondary
          ? html`<span slot="supporting-text">${item.secondary}</span>`
          : nothing
      }
    </ha-combo-box-item>
  `;

  private _valueRenderer = memoizeOne(
    (statistics?: StatisticsMetaData[]): PickerValueRenderer =>
      (value) => {
        const item = this._item(
          value,
          statistics?.find((metadata) => metadata.statistic_id === value)
        );
        return html`
          ${this._renderStart(item)}
          <span slot="headline">${item.primary}</span>
          ${
            item.secondary
              ? html`<span slot="supporting-text">${item.secondary}</span>`
              : nothing
          }
        `;
      }
  );

  private _notFoundLabel = (search: string) =>
    this.hass.localize("ui.components.statistic-picker.no_match", {
      term: html`<b>‘${search}’</b>`,
    });

  protected render() {
    return html`
      <ha-generic-picker
        use-top-label
        no-sort
        .label=${this.label}
        .placeholder=${this.hass.localize(
          "ui.components.statistic-picker.placeholder"
        )}
        .value=${this.value}
        .notFoundLabel=${this._notFoundLabel}
        .emptyLabel=${this.hass.localize(
          "ui.components.statistic-picker.no_statistics"
        )}
        .rowRenderer=${this._rowRenderer}
        .getItems=${this._getItems}
        .loading=${this.statistics === undefined}
        .valueRenderer=${this._valueRenderer(this.statistics)}
        .searchKeys=${SEARCH_KEYS}
        .unknownItemText=${this.hass.localize(
          "ui.components.statistic-picker.unknown"
        )}
        @value-changed=${this._valueChanged}
      ></ha-generic-picker>
    `;
  }

  private _valueChanged(ev: CustomEvent<{ value?: string }>) {
    ev.stopPropagation();
    this.value = ev.detail.value;
    fireEvent(this, "value-changed", { value: this.value });
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-statistic-picker": SdStatisticPicker;
  }
}
