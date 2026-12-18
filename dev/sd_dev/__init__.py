"""Sensors with a seeded statistics history, to try Statistics Doctor."""

from homeassistant.config_entries import SOURCE_IMPORT, ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.helpers import area_registry as ar
from homeassistant.helpers.typing import ConfigType

DOMAIN = "sd_dev"
AREAS = ("Entrée", "Salon", "Chambre", "Garage")


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Create the entry when the domain is in configuration.yaml."""
    if DOMAIN in config:
        hass.async_create_task(
            hass.config_entries.flow.async_init(
                DOMAIN, context={"source": SOURCE_IMPORT}, data={}
            )
        )
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Set up the sensors."""
    areas = ar.async_get(hass)
    for name in AREAS:
        areas.async_get_or_create(name)
    await hass.config_entries.async_forward_entry_setups(entry, [Platform.SENSOR])
    return True
