import { ContextProvider } from "@lit/context";
import type { PropertyValues } from "lit";
import { css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators";
import { applyThemesOnElement } from "../homeassistant-frontend/src/common/dom/apply_themes_on_element";
import { fireEvent } from "../homeassistant-frontend/src/common/dom/fire_event";
import { mainWindow } from "../homeassistant-frontend/src/common/dom/get_main_window";
import { narrowViewportContext } from "../homeassistant-frontend/src/data/context";
import { makeDialogManager } from "../homeassistant-frontend/src/dialogs/make-dialog-manager";
import { contextMixin } from "../homeassistant-frontend/src/state/context-mixin";
import { HassBaseEl } from "../homeassistant-frontend/src/state/hass-base-mixin";
import type { HomeAssistant, Route } from "../homeassistant-frontend/src/types";
import "./pages/sd-detail-page";
import "./pages/sd-list-page";

const STATISTIC_PREFIX = "/statistic/";

@customElement("statistics-doctor-panel")
export class StatisticsDoctorPanel extends contextMixin(HassBaseEl) {
  @property({ type: Boolean }) public narrow = false;

  @property({ attribute: false }) public route?: Route;

  @property({ attribute: false }) public panel?: unknown;

  private _hassConnected = false;

  private _narrowProvider = new ContextProvider(this, {
    context: narrowViewportContext,
    initialValue: this.narrow,
  });

  protected willUpdate(changedProps: PropertyValues<this>) {
    super.willUpdate(changedProps);
    if (changedProps.has("narrow")) {
      this._narrowProvider.setValue(this.narrow);
    }
    if (!changedProps.has("hass") || !this.hass) {
      return;
    }
    const oldHass = changedProps.get("hass") as HomeAssistant | undefined;
    this._updateHass(this.hass);
    if (!this._hassConnected) {
      this._hassConnected = true;
      this.hassConnected();
    }
    if (
      !oldHass ||
      oldHass.themes !== this.hass.themes ||
      oldHass.selectedTheme !== this.hass.selectedTheme
    ) {
      this._applyTheme();
    }
  }

  protected firstUpdated(changedProps: PropertyValues<this>) {
    super.firstUpdated(changedProps);
    makeDialogManager(this);
    this.addEventListener("hass-notification", (ev) => {
      const host = mainWindow.document.querySelector("home-assistant");
      if (host && mainWindow !== window) {
        fireEvent(host as HTMLElement, "hass-notification", ev.detail);
      }
    });
  }

  protected render() {
    if (!this.hass || !this.route) {
      return nothing;
    }
    const path = this.route.path;
    if (path.startsWith(STATISTIC_PREFIX)) {
      return html`
        <sd-detail-page
          .hass=${this.hass}
          .narrow=${this.narrow}
          .backPath=${this.route.prefix}
          .statisticId=${decodeURIComponent(
            path.substring(STATISTIC_PREFIX.length)
          )}
        ></sd-detail-page>
      `;
    }
    return html`
      <sd-list-page
        .hass=${this.hass}
        .narrow=${this.narrow}
        .route=${this.route}
      ></sd-list-page>
    `;
  }

  private _applyTheme() {
    const themes = this.hass!.themes;
    if (!themes) {
      return;
    }
    const settings = this.hass!.selectedTheme;
    const dark = themes.darkMode;
    applyThemesOnElement(
      document.documentElement,
      themes,
      settings?.theme ||
        (dark && themes.default_dark_theme
          ? themes.default_dark_theme
          : themes.default_theme),
      { ...settings, dark },
      true
    );
  }

  static styles = css`
    :host {
      display: block;
      height: 100vh;
      background-color: var(--primary-background-color);
      color: var(--primary-text-color);
    }
  `;
}

declare global {
  interface HTMLElementTagNameMap {
    "statistics-doctor-panel": StatisticsDoctorPanel;
  }
}
