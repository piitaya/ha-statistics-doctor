"""The Statistics Doctor integration."""

from pathlib import Path

from homeassistant.components import panel_custom
from homeassistant.components.frontend import async_remove_panel
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant

from .const import (
    DOMAIN,
    ENTRYPOINT,
    FRONTEND_DIR,
    PANEL_COMPONENT,
    PANEL_ICON,
    PANEL_TITLE,
    PANEL_URL_PATH,
    STATIC_URL,
)
from .websocket_api import async_setup as async_setup_websocket_api


def _entrypoint_version(frontend_dir: Path) -> str:
    try:
        return str(int((frontend_dir / ENTRYPOINT).stat().st_mtime))
    except FileNotFoundError:
        return "0"


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up Statistics Doctor from a config entry."""
    frontend_dir = Path(__file__).parent / FRONTEND_DIR

    if DOMAIN not in hass.data:
        hass.data[DOMAIN] = True
        await hass.http.async_register_static_paths(
            [StaticPathConfig(STATIC_URL, str(frontend_dir), cache_headers=False)]
        )
        async_setup_websocket_api(hass)

    version = await hass.async_add_executor_job(_entrypoint_version, frontend_dir)
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL_PATH,
        webcomponent_name=PANEL_COMPONENT,
        sidebar_title=PANEL_TITLE,
        sidebar_icon=PANEL_ICON,
        module_url=f"{STATIC_URL}/{ENTRYPOINT}?v={version}",
        embed_iframe=True,
        require_admin=True,
        handle_safe_area=True,
    )
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Unload a config entry."""
    async_remove_panel(hass, PANEL_URL_PATH)
    return True
