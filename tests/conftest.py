"""Fixtures for the Statistics Doctor tests."""

from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any

import pytest

from homeassistant.components.recorder import Recorder, get_instance
from homeassistant.components.recorder.db_schema import (
    Statistics,
    StatisticsShortTerm,
)
from homeassistant.components.recorder.models import StatisticMeanType
from homeassistant.components.recorder.statistics import async_import_statistics
from homeassistant.components.recorder.util import session_scope
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from custom_components.statistics_doctor.websocket_api import async_setup

from pytest_homeassistant_custom_component.components.recorder.common import (
    async_wait_recording_done,
)
from pytest_homeassistant_custom_component.typing import WebSocketGenerator

START = datetime(2026, 12, 10, 0, 0, tzinfo=dt_util.UTC)

ENERGY = "sensor.energy"
TEMPERATURE = "sensor.temperature"


def hour(index: int) -> datetime:
    """Return the start of an hour of the test period."""
    return START + timedelta(hours=index)


@pytest.fixture
async def setup(recorder_mock: Recorder, hass: HomeAssistant) -> None:
    """Register the websocket API on top of a running recorder."""
    async_setup(hass)


async def import_sum(
    hass: HomeAssistant, sums: dict[int, float], *, short_term_from: int | None = None
) -> None:
    """Store hourly sums, and 5 minute rows from the given hour on."""
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.NONE,
            "has_sum": True,
            "name": None,
            "source": "recorder",
            "statistic_id": ENERGY,
            "unit_class": "energy",
            "unit_of_measurement": "kWh",
        },
        [{"start": hour(i), "sum": value, "state": value} for i, value in sums.items()],
    )
    await async_wait_recording_done(hass)
    if short_term_from is None:
        return

    indexes = sorted(sums)

    def _insert() -> None:
        instance = get_instance(hass)
        with session_scope(session=instance.get_session()) as session:
            metadata_id = instance.statistics_meta_manager.get(session, ENERGY)[0]
            for position, i in enumerate(indexes):
                if i < short_term_from:
                    continue
                previous = sums[indexes[position - 1]] if position else 0
                step = (sums[i] - previous) / 12
                for slot in range(12):
                    session.add(
                        StatisticsShortTerm.from_stats(
                            metadata_id,
                            {
                                "start": hour(i) + timedelta(minutes=5 * slot),
                                "sum": previous + step * (slot + 1),
                                "state": previous + step * (slot + 1),
                            },
                        )
                    )

    await get_instance(hass).async_add_executor_job(_insert)


async def import_mean(
    hass: HomeAssistant, means: dict[int, float], *, short_term_from: int | None = None
) -> None:
    """Store hourly means, and 5 minute rows from the given hour on."""
    async_import_statistics(
        hass,
        {
            "mean_type": StatisticMeanType.ARITHMETIC,
            "has_sum": False,
            "name": None,
            "source": "recorder",
            "statistic_id": TEMPERATURE,
            "unit_class": "temperature",
            "unit_of_measurement": "°C",
        },
        [
            {"start": hour(i), "mean": value, "min": value - 1, "max": value + 1}
            for i, value in means.items()
        ],
    )
    await async_wait_recording_done(hass)
    if short_term_from is None:
        return

    def _insert() -> None:
        instance = get_instance(hass)
        with session_scope(session=instance.get_session()) as session:
            metadata_id = instance.statistics_meta_manager.get(session, TEMPERATURE)[0]
            for i, value in means.items():
                if i < short_term_from:
                    continue
                for slot in range(12):
                    session.add(
                        StatisticsShortTerm.from_stats(
                            metadata_id,
                            {
                                "start": hour(i) + timedelta(minutes=5 * slot),
                                "mean": value,
                                "min": value - 1,
                                "max": value + 1,
                            },
                        )
                    )

    await get_instance(hass).async_add_executor_job(_insert)


async def read_rows(
    hass: HomeAssistant, statistic_id: str, *, short_term: bool = False
) -> dict[datetime, dict[str, float | None]]:
    """Return the stored rows of a statistic, by start time."""
    table = StatisticsShortTerm if short_term else Statistics

    def _read() -> dict[datetime, dict[str, float | None]]:
        instance = get_instance(hass)
        with session_scope(session=instance.get_session(), read_only=True) as session:
            metadata_id = instance.statistics_meta_manager.get(session, statistic_id)[0]
            return {
                dt_util.utc_from_timestamp(row.start_ts): {
                    "sum": row.sum,
                    "state": row.state,
                    "mean": row.mean,
                    "min": row.min,
                    "max": row.max,
                }
                for row in session.query(table)
                .filter(table.metadata_id == metadata_id)
                .order_by(table.start_ts)
            }

    return await get_instance(hass).async_add_executor_job(_read)


type Apply = Callable[..., Awaitable[dict[str, Any]]]


@pytest.fixture
async def apply(hass: HomeAssistant, hass_ws_client: WebSocketGenerator) -> Apply:
    """Return a function that sends statistics_doctor/apply."""
    client = await hass_ws_client(hass)

    async def _apply(statistic_id: str, action: str, **kwargs: Any) -> dict[str, Any]:
        message: dict[str, Any] = {
            "type": "statistics_doctor/apply",
            "statistic_id": statistic_id,
            "action": action,
        }
        for key in ("start_time", "end_time"):
            if key in kwargs:
                message[key] = kwargs[key].isoformat()
        if "rows" in kwargs:
            message["rows"] = [
                {**row, "start": row["start"].isoformat()} for row in kwargs["rows"]
            ]
        await client.send_json_auto_id(message)
        return await client.receive_json()

    return _apply
