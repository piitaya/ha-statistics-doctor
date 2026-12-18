"""Test the statistics_doctor/summary websocket command."""

import pytest

from homeassistant.core import HomeAssistant

from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from .conftest import ENERGY, TEMPERATURE, hour, import_mean, import_sum

pytestmark = pytest.mark.usefixtures("setup")


async def test_summary_covers_one_statistic(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The summary counts the hours of the asked statistic only, gaps left out."""
    await import_sum(hass, {0: 1, 1: 2, 5: 6})
    await import_mean(hass, {i: 20 for i in range(10)})
    client = await hass_ws_client(hass)

    await client.send_json_auto_id(
        {"type": "statistics_doctor/summary", "statistic_id": ENERGY}
    )
    response = await client.receive_json()
    assert response["result"] == {
        "first": hour(0).timestamp() * 1000,
        "last": hour(5).timestamp() * 1000,
        "count": 3,
    }

    await client.send_json_auto_id(
        {"type": "statistics_doctor/summary", "statistic_id": "sensor.unknown"}
    )
    response = await client.receive_json()
    assert response["error"]["code"] == "unknown_statistic_id"
