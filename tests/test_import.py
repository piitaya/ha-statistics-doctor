"""Test the statistics_doctor/import websocket command."""

from datetime import timedelta
from functools import partial
from typing import Any

import pytest

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import (
    async_import_statistics,
    statistics_during_period,
)
from homeassistant.core import HomeAssistant

from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_recording_done,
)
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

from .conftest import ENERGY, TEMPERATURE, hour, import_mean, import_sum, read_rows

pytestmark = pytest.mark.usefixtures("setup")

OLD_ENERGY = "sensor.old_energy"
OLD_TEMPERATURE = "sensor.old_temperature"
WIND = "sensor.wind"
OLD_WIND = "sensor.old_wind"


async def _import(
    hass: HomeAssistant,
    hass_ws_client: WebSocketGenerator,
    statistic_id: str,
    source: str,
    start: int,
) -> dict[str, Any]:
    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {
            "type": "statistics_doctor/import",
            "statistic_id": statistic_id,
            "source_statistic_id": source,
            "start_time": hour(start).isoformat(),
        }
    )
    return await client.receive_json()


async def test_import_sum_keeps_stored_hours(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """The old meter comes first, and the stored hours keep their changes."""
    await import_sum(hass, {10: 2, 11: 3, 12: 5}, short_term_from=11)
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": OLD_ENERGY,
            "unit_class": "energy",
            "unit_of_measurement": "Wh",
        },
        [
            {"start": hour(i), "sum": value, "state": value}
            for i, value in {
                5: 800,
                6: 1000,
                7: 1500,
                9: 3500,
                10: 9000,
                11: 9500,
            }.items()
        ],
    )
    await async_wait_recording_done(hass)

    response = await _import(hass, hass_ws_client, ENERGY, OLD_ENERGY, 6)
    assert response["result"] == 3

    rows = await read_rows(hass, ENERGY)
    assert list(rows) == [hour(i) for i in (6, 7, 9, 10, 11, 12)]
    assert [row["sum"] for row in rows.values()] == pytest.approx(
        [0.2, 0.7, 2.7, 4.7, 5.7, 7.7]
    )
    assert rows[hour(7)]["state"] == pytest.approx(1.5)
    short_term = await read_rows(hass, ENERGY, short_term=True)
    assert short_term[hour(12) + timedelta(minutes=55)]["sum"] == pytest.approx(7.7)

    response = await _import(hass, hass_ws_client, ENERGY, OLD_ENERGY, 6)
    assert response["error"]["code"] == "nothing_to_import"


async def test_import_mean_from_a_start(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Only the hours from the chosen start to the first hour are copied."""
    await import_mean(hass, {10: 20, 11: 21})
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": OLD_TEMPERATURE,
            "unit_class": "temperature",
            "unit_of_measurement": "°F",
        },
        [
            {"start": hour(i), "mean": 50, "min": 41, "max": 59}
            for i in (2, 3, 8, 9, 10)
        ],
    )
    await async_wait_recording_done(hass)

    response = await _import(hass, hass_ws_client, TEMPERATURE, OLD_TEMPERATURE, 8)
    assert response["result"] == 2

    rows = await read_rows(hass, TEMPERATURE)
    assert list(rows) == [hour(i) for i in (8, 9, 10, 11)]
    assert rows[hour(8)]["mean"] == pytest.approx(10)
    assert rows[hour(8)]["min"] == pytest.approx(5)
    assert rows[hour(8)]["max"] == pytest.approx(15)
    assert rows[hour(10)]["mean"] == 20

    response = await _import(hass, hass_ws_client, TEMPERATURE, ENERGY, 0)
    assert response["error"]["code"] == "unknown_statistic_id"


async def test_direction_keeps_its_weights_and_is_not_corrected(
    hass: HomeAssistant, hass_ws_client: WebSocketGenerator
) -> None:
    """Imported hours of a wind direction still count in the mean of the day."""
    for statistic_id, hours, mean, weight in (
        (WIND, (10, 11), 10, 1),
        (OLD_WIND, (8, 9), 350, 3),
    ):
        async_import_statistics(
            hass,
            {
                "mean_type": StatisticMeanType.CIRCULAR,
                "has_sum": False,
                "name": None,
                "source": "recorder",
                "statistic_id": statistic_id,
                "unit_class": None,
                "unit_of_measurement": "°",
            },
            [{"start": hour(i), "mean": mean, "mean_weight": weight} for i in hours],
        )
    await async_wait_recording_done(hass)

    response = await _import(hass, hass_ws_client, WIND, OLD_WIND, 8)
    assert response["result"] == 2

    days = await get_instance(hass).async_add_executor_job(
        partial(
            statistics_during_period,
            hass,
            hour(0),
            hour(24),
            {WIND},
            "day",
            None,
            {"mean"},
        )
    )
    assert days[WIND][0]["mean"] == pytest.approx(355, abs=0.5)

    client = await hass_ws_client(hass)
    await client.send_json_auto_id(
        {
            "type": "statistics_doctor/apply",
            "statistic_id": WIND,
            "action": "write",
            "rows": [{"start": hour(9).isoformat(), "mean": 180}],
        }
    )
    assert (await client.receive_json())["error"]["code"] == "circular_mean"
