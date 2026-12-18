import type { ContextType } from "@lit/context";
import { mdiFilterVariantRemove } from "@mdi/js";
import type { CSSResultGroup } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import { ifDefined } from "lit/directives/if-defined";
import { createRef, ref } from "lit/directives/ref";
import { repeat } from "lit/directives/repeat";
import memoizeOne from "memoize-one";
import {
  arrayWith,
  arrayWithout,
} from "../../homeassistant-frontend/src/common/array/array-with";
import {
  FilterPanelController,
  filterPanelStyles,
} from "../../homeassistant-frontend/src/common/controllers/filter-panel-controller";
import { consume } from "../../homeassistant-frontend/src/common/decorators/consume";
import type {
  HASSDomCurrentTargetEvent,
  HASSDomEvent,
} from "../../homeassistant-frontend/src/common/dom/fire_event";
import { fireEvent } from "../../homeassistant-frontend/src/common/dom/fire_event";
import "../../homeassistant-frontend/src/components/ha-expansion-panel";
import "../../homeassistant-frontend/src/components/ha-icon-button";
import "../../homeassistant-frontend/src/components/input/ha-input-search";
import type { HaInputSearch } from "../../homeassistant-frontend/src/components/input/ha-input-search";
import "../../homeassistant-frontend/src/components/item/ha-list-item-option";
import type { HaListItemOption } from "../../homeassistant-frontend/src/components/item/ha-list-item-option";
import "../../homeassistant-frontend/src/components/list/ha-list-selectable";
import type { HaListSelectable } from "../../homeassistant-frontend/src/components/list/ha-list-selectable";
import { internationalizationContext } from "../../homeassistant-frontend/src/data/context";

export interface FilterOption {
  value: string;
  label: string;
}

@customElement("sd-filter-list")
export class SdFilterList extends LitElement {
  @state()
  @consume({ context: internationalizationContext, subscribe: true })
  private _i18n!: ContextType<typeof internationalizationContext>;

  @property() public label?: string;

  @property({ attribute: false }) public value?: string[];

  @property({ attribute: false }) public options?: FilterOption[];

  @property({ type: Boolean }) public narrow = false;

  @property({ type: Boolean, reflect: true }) public expanded = false;

  @state() private _search = "";

  private _content = createRef<HTMLElement>();

  private _panel = new FilterPanelController(this, this._content);

  private _matching = memoizeOne(
    (options: FilterOption[], search: string): FilterOption[] =>
      search
        ? options.filter((option) =>
            option.label.toLowerCase().includes(search)
          )
        : options
  );

  protected render() {
    if (!this.options) {
      return nothing;
    }
    return html`
      <ha-expansion-panel
        left-chevron
        .expanded=${this.expanded}
        @expanded-changed=${this._expandedChanged}
      >
        <div slot="header" class="header">
          ${this.label}
          ${
            this.value?.length
              ? html`<div class="badge">${this.value.length}</div>
                  <ha-icon-button
                    .path=${mdiFilterVariantRemove}
                    .label=${this._i18n.localize(
                      "ui.components.subpage-data-table.clear_filter"
                    )}
                    @click=${this._clearFilter}
                  ></ha-icon-button>`
              : nothing
          }
        </div>
      </ha-expansion-panel>
      ${
        this._panel.showContent
          ? html`
              <div class="content" ${ref(this._content)}>
                <ha-input-search
                  appearance="outlined"
                  .value=${this._search}
                  @input=${this._searchChanged}
                ></ha-input-search>
                <ha-list-selectable
                  multi
                  aria-label=${ifDefined(this.label)}
                  @ha-list-item-selected=${this._itemToggled}
                  @ha-list-item-deselected=${this._itemToggled}
                >
                  ${repeat(
                    this._matching(this.options, this._search),
                    (option) => option.value,
                    (option) =>
                      html`<ha-list-item-option
                        appearance="checkbox"
                        selection-position="end"
                        .value=${option.value}
                        .selected=${this.value?.includes(option.value) ?? false}
                      >
                        <span slot="headline">${option.label}</span>
                      </ha-list-item-option>`
                  )}
                </ha-list-selectable>
              </div>
            `
          : nothing
      }
    `;
  }

  private _expandedChanged(ev: CustomEvent<{ expanded: boolean }>) {
    this.expanded = ev.detail.expanded;
  }

  private _searchChanged(ev: InputEvent) {
    this._search = ((ev.target as HaInputSearch).value ?? "").toLowerCase();
  }

  private _itemToggled(
    ev: HASSDomEvent<number> & HASSDomCurrentTargetEvent<HaListSelectable>
  ) {
    const value = (
      ev.currentTarget.items[ev.detail] as HaListItemOption | undefined
    )?.value;
    if (!value) {
      return;
    }
    this.value =
      ev.type === "ha-list-item-selected"
        ? arrayWith(this.value, value)
        : arrayWithout(this.value, value);
    fireEvent(this, "data-table-filter-changed", {
      value: this.value.length ? this.value : undefined,
      items: undefined,
    });
  }

  private _clearFilter(ev: Event) {
    ev.preventDefault();
    this.value = undefined;
    fireEvent(this, "data-table-filter-changed", {
      value: undefined,
      items: undefined,
    });
  }

  static get styles(): CSSResultGroup {
    return [
      filterPanelStyles,
      css`
        ha-list-selectable {
          display: flex;
          flex: 1;
          min-height: 0;
        }
        ha-list-selectable::part(base) {
          flex: 1;
          min-height: 0;
        }
        .header {
          display: flex;
          align-items: center;
        }
        .header ha-icon-button {
          margin-inline-start: auto;
          margin-inline-end: var(--ha-space-2);
        }
        .badge {
          display: inline-block;
          margin-inline-start: var(--ha-space-2);
          min-width: 16px;
          box-sizing: border-box;
          border-radius: var(--ha-border-radius-circle);
          font-size: var(--ha-font-size-xs);
          font-weight: var(--ha-font-weight-normal);
          background-color: var(--primary-color);
          line-height: var(--ha-line-height-normal);
          text-align: center;
          padding: 0 2px;
          color: var(--text-primary-color);
        }
        ha-input-search {
          display: block;
          padding: var(--ha-space-1) var(--ha-space-2) 0;
        }
      `,
    ];
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "sd-filter-list": SdFilterList;
  }
}
