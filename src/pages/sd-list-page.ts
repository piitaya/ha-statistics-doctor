import type { PropertyValues } from "lit";
import { html, LitElement } from "lit";
import { customElement, property, state } from "lit/decorators";
import memoizeOne from "memoize-one";
import { mdiStethoscope } from "@mdi/js";
import { computeDomain } from "../../homeassistant-frontend/src/common/entity/compute_domain";
import { navigate } from "../../homeassistant-frontend/src/common/navigate";
import { stringCompare } from "../../homeassistant-frontend/src/common/string/compare";
import type {
  DataTableColumnContainer,
  RowClickedEvent,
  SortingChangedEvent,
} from "../../homeassistant-frontend/src/components/data-table/ha-data-table";
import { computeDeviceClassName } from "../../homeassistant-frontend/src/data/entity/device_class";
import { domainToName } from "../../homeassistant-frontend/src/data/integration";
import type { StatisticsMetaData } from "../../homeassistant-frontend/src/data/recorder";
import { getStatisticIds } from "../../homeassistant-frontend/src/data/recorder_statistic_ids";
import "../../homeassistant-frontend/src/layouts/hass-tabs-subpage-data-table";
import type { PageNavigation } from "../../homeassistant-frontend/src/layouts/hass-tabs-subpage";
import type {
  HomeAssistant,
  Route,
} from "../../homeassistant-frontend/src/types";
import "../components/sd-filter-list";
import type { FilterOption } from "../components/sd-filter-list";
import { PANEL_TITLE } from "../const";
import { computeStatisticName } from "../data/naming";
import { localize } from "../localize";

const FILTER_KEYS = ["domain", "device_class", "integration"] as const;

const NO_VALUE = "__none__";

type FilterKey = (typeof FILTER_KEYS)[number];

type Filters = Partial<Record<FilterKey, string[]>>;

interface StatisticRow {
  statistic_id: string;
  name: string;
  device: string;
  parent_device: string;
  area: string;
  unit: string;
  domain: string;
  device_class: string;
  integration: string;
  domain_name: string;
  device_class_name: string;
  integration_name: string;
}

interface ListSettings {
  search?: string;
  filters?: Filters;
  sorting?: SortingChangedEvent;
  grouping?: string;
}

const STORAGE_KEY = "statistics-doctor-list";

const readSettings = (): ListSettings => {
  try {
    return JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? "{}");
  } catch (_err) {
    return {};
  }
};

@customElement("sd-list-page")
export class SdListPage extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property({ type: Boolean }) public narrow = false;

  @property({ attribute: false }) public route!: Route;

  @state() private _statistics?: StatisticsMetaData[];

  @state() private _error?: string;

  @state() private _settings: ListSettings = readSettings();

  @state() private _expandedFilter?: FilterKey;

  private _tabs = memoizeOne((prefix: string): PageNavigation[] => [
    { path: prefix, name: PANEL_TITLE, iconPath: mdiStethoscope },
  ]);

  private _columns = memoizeOne(
    (
      hassLocalize: HomeAssistant["localize"],
      language: string
    ): DataTableColumnContainer<StatisticRow> => {
      const base = "ui.panel.config.tools.tabs.statistics.data_table";
      return {
        name: {
          title: hassLocalize(`${base}.name`) || hassLocalize("ui.common.name"),
          main: true,
          sortable: true,
          filterable: true,
          direction: "asc",
          flex: 2,
        },
        device: {
          title: localize({ language }, "list.device"),
          sortable: true,
          filterable: true,
          groupable: true,
        },
        parent_device: {
          title: localize({ language }, "list.parent_device"),
          sortable: true,
          filterable: true,
          groupable: true,
          defaultHidden: true,
        },
        area: {
          title: localize({ language }, "list.area"),
          sortable: true,
          filterable: true,
          groupable: true,
        },
        statistic_id: {
          title: hassLocalize(`${base}.statistic_id`) || "Statistic ID",
          sortable: true,
          filterable: true,
          flex: 2,
        },
        unit: {
          title: localize({ language }, "list.unit"),
          sortable: true,
          maxWidth: "120px",
        },
        domain_name: {
          title: localize({ language }, "list.domain"),
          sortable: true,
          groupable: true,
          defaultHidden: true,
        },
        device_class_name: {
          title: localize({ language }, "list.device_class"),
          sortable: true,
          groupable: true,
          defaultHidden: true,
        },
        integration_name: {
          title: localize({ language }, "list.integration"),
          sortable: true,
          groupable: true,
          defaultHidden: true,
        },
      };
    }
  );

  private _rows = memoizeOne(
    (
      statistics: StatisticsMetaData[],
      _entities: HomeAssistant["entities"],
      _devices: HomeAssistant["devices"],
      _areas: HomeAssistant["areas"],
      hassLocalize: HomeAssistant["localize"]
    ): StatisticRow[] =>
      statistics.map((metadata) => {
        const id = metadata.statistic_id;
        const name = computeStatisticName(this.hass, id, metadata);
        const external = id.includes(":");
        const domain = external ? "" : computeDomain(id);
        const deviceClass = this.hass.states[id]?.attributes.device_class ?? "";
        const integration = external
          ? id.split(":")[0]
          : (this.hass.entities[id]?.platform ?? "");
        return {
          statistic_id: id,
          name: name.name,
          device: name.device ?? "",
          parent_device: name.parent_device ?? "",
          area: name.area ?? "",
          unit: metadata.statistics_unit_of_measurement ?? "",
          domain,
          device_class: deviceClass,
          integration,
          domain_name: domain ? domainToName(hassLocalize, domain) : "",
          device_class_name: deviceClass
            ? computeDeviceClassName(hassLocalize, domain, deviceClass)
            : "",
          integration_name: integration
            ? domainToName(hassLocalize, integration)
            : "",
        };
      })
  );

  private _filtered = memoizeOne(
    (rows: StatisticRow[], filters: Filters): StatisticRow[] =>
      rows.filter((row) =>
        FILTER_KEYS.every(
          (key) =>
            !filters[key]?.length || filters[key].includes(row[key] || NO_VALUE)
        )
      )
  );

  private _options = memoizeOne(
    (
      rows: StatisticRow[],
      language: string,
      noneLabel: string
    ): Record<FilterKey, FilterOption[]> => {
      const options = (key: FilterKey) =>
        [
          ...new Map(
            rows
              .filter((row) => row[key])
              .map((row) => [row[key], row[`${key}_name`]])
          ),
        ]
          .map(([value, label]) => ({ value, label }))
          .sort((a, b) => stringCompare(a.label, b.label, language));
      return {
        domain: options("domain"),
        device_class: rows.some((row) => !row.device_class)
          ? [{ value: NO_VALUE, label: noneLabel }, ...options("device_class")]
          : options("device_class"),
        integration: options("integration"),
      };
    }
  );

  protected firstUpdated(changedProps: PropertyValues<this>) {
    super.firstUpdated(changedProps);
    this.hass.loadFragmentTranslation("config");
    this.hass.loadBackendTranslation("title");
    this.hass.loadBackendTranslation("entity_component");
    this._load();
  }

  protected render() {
    const rows = this._rows(
      this._statistics ?? [],
      this.hass.entities,
      this.hass.devices,
      this.hass.areas,
      this.hass.localize
    );
    const filters = this._settings.filters ?? {};
    const options = this._options(
      rows,
      this.hass.language,
      localize(this.hass, "list.no_device_class")
    );
    return html`
      <hass-tabs-subpage-data-table
        .hass=${this.hass}
        .narrow=${this.narrow}
        .route=${this.route}
        .tabs=${this._tabs(this.route.prefix)}
        main-page
        .columns=${this._columns(this.hass.localize, this.hass.language)}
        .data=${this._filtered(rows, filters)}
        .loading=${!this._statistics && !this._error}
        .loadError=${this._error}
        .noDataText=${this.hass.localize(
          "ui.components.statistics_charts.no_statistics_found"
        )}
        .filter=${this._settings.search ?? ""}
        .initialSorting=${this._settings.sorting}
        .initialGroupColumn=${this._settings.grouping}
        has-filters
        .filters=${FILTER_KEYS.filter((key) => filters[key]?.length).length}
        id="statistic_id"
        clickable
        @search-changed=${this._searchChanged}
        @sorting-changed=${this._sortingChanged}
        @grouping-changed=${this._groupingChanged}
        @clear-filter=${this._clearFilters}
        @row-click=${this._rowClicked}
      >
        ${FILTER_KEYS.map(
          (key) => html`
            <sd-filter-list
              slot="filter-pane"
              .label=${localize(this.hass, `list.${key}`)}
              .options=${options[key]}
              .value=${filters[key]}
              .filterKey=${key}
              .expanded=${this._expandedFilter === key}
              .narrow=${this.narrow}
              @data-table-filter-changed=${this._filterChanged}
              @expanded-changed=${this._filterExpanded}
            ></sd-filter-list>
          `
        )}
      </hass-tabs-subpage-data-table>
    `;
  }

  private async _load() {
    try {
      this._statistics = await getStatisticIds(this.hass);
    } catch (err: any) {
      this._error = err.message;
    }
  }

  private _saveSettings(settings: Partial<ListSettings>) {
    this._settings = { ...this._settings, ...settings };
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(this._settings));
    } catch (_err) {
      // Storage can be full or disabled, the settings then last for the page
    }
  }

  private _searchChanged(ev: CustomEvent<{ value: string }>) {
    this._saveSettings({ search: ev.detail.value });
  }

  private _sortingChanged(ev: CustomEvent<SortingChangedEvent>) {
    const { column, direction } = ev.detail;
    this._saveSettings({ sorting: { column, direction } });
  }

  private _groupingChanged(ev: CustomEvent<{ value: string }>) {
    this._saveSettings({ grouping: ev.detail.value });
  }

  private _filterChanged(ev: CustomEvent<{ value?: string[] }>) {
    const key = (ev.currentTarget as HTMLElement & { filterKey: FilterKey })
      .filterKey;
    this._saveSettings({
      filters: { ...this._settings.filters, [key]: ev.detail.value },
    });
  }

  private _filterExpanded(ev: CustomEvent<{ expanded: boolean }>) {
    const key = (ev.currentTarget as HTMLElement & { filterKey: FilterKey })
      .filterKey;
    if (ev.detail.expanded) {
      this._expandedFilter = key;
    } else if (this._expandedFilter === key) {
      this._expandedFilter = undefined;
    }
  }

  private _clearFilters() {
    this._saveSettings({ filters: {} });
  }

  private _rowClicked(ev: CustomEvent<RowClickedEvent>) {
    navigate(
      `${this.route.prefix}/statistic/${encodeURIComponent(ev.detail.id)}`
    );
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-list-page": SdListPage;
  }
}
