"""Config flow for the dev data."""

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

DOMAIN = "sd_dev"


class DevConfigFlow(ConfigFlow, domain=DOMAIN):
    """Create the single entry from configuration.yaml."""

    async def async_step_import(self, _: dict[str, Any]) -> ConfigFlowResult:
        """Create the entry."""
        await self.async_set_unique_id(DOMAIN)
        self._abort_if_unique_id_configured()
        return self.async_create_entry(title="Dev data", data={})
