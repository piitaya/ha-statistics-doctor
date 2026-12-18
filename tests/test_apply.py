"""Test the statistics_doctor/apply websocket command."""

from datetime import timedelta

import pytest

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.statistics import (
    get_latest_short_term_statistics_with_session,
)
from homeassistant.components.recorder.util import session_scope
from homeassistant.core import HomeAssistant

from .conftest import (
    ENERGY,
    TEMPERATURE,
    Apply,
    hour,
    import_mean,
    import_sum,
    read_rows,
)

pytestmark = pytest.mark.usefixtures("setup")


async def test_write_existing_hour_shifts_following_rows(
    hass: HomeAssistant, apply: Apply
) -> None:
    """Fixing a spike moves the hour and everything after it, in both tables."""
    await import_sum(hass, {0: 1, 1: 2, 2: 1250, 3: 1251, 4: 1252}, short_term_from=3)

    response = await apply(ENERGY, "write", rows=[{"start": hour(2), "change": 0.5}])
    assert response["success"]

    rows = await read_rows(hass, ENERGY)
    assert [row["sum"] for row in rows.values()] == [1, 2, 2.5, 3.5, 4.5]

    short_term = await read_rows(hass, ENERGY, short_term=True)
    assert short_term[hour(3) + timedelta(minutes=55)]["sum"] == pytest.approx(3.5)
    assert short_term[hour(4) + timedelta(minutes=55)]["sum"] == pytest.approx(4.5)


async def test_write_gap_and_next_hour_keeps_following_sums(
    hass: HomeAssistant, apply: Apply
) -> None:
    """Filling a gap out of the hour after it leaves what follows untouched."""
    await import_sum(hass, {0: 10, 1: 11, 5: 15, 6: 16}, short_term_from=5)
    before = await read_rows(hass, ENERGY, short_term=True)

    response = await apply(
        ENERGY,
        "write",
        rows=[{"start": hour(i), "change": 1} for i in (2, 3, 4, 5)],
    )
    assert response["success"]

    rows = await read_rows(hass, ENERGY)
    assert list(rows) == [hour(i) for i in range(7)]
    assert [row["sum"] for row in rows.values()] == [10, 11, 12, 13, 14, 15, 16]
    assert rows[hour(4)]["state"] == 14
    assert await read_rows(hass, ENERGY, short_term=True) == before


async def test_write_mixed_hours_with_new_total(
    hass: HomeAssistant, apply: Apply
) -> None:
    """Existing and missing hours written together each get their change."""
    await import_sum(
        hass, {0: 10, 1: 30, 2: 31, 5: 34, 6: 35, 7: 36}, short_term_from=6
    )

    response = await apply(
        ENERGY,
        "write",
        rows=[
            {"start": hour(1), "change": 2},
            {"start": hour(3), "change": 4},
            {"start": hour(4), "change": 0.5},
            {"start": hour(5), "change": 1.5},
        ],
    )
    assert response["success"]

    rows = await read_rows(hass, ENERGY)
    sums = [row["sum"] for row in rows.values()]
    assert sums == pytest.approx([10, 12, 13, 17, 17.5, 19, 20, 21])
    changes = [after - before for before, after in zip(sums, sums[1:], strict=False)]
    assert changes == pytest.approx([2, 1, 4, 0.5, 1.5, 1, 1])
    assert rows[hour(4)]["state"] == pytest.approx(35.5)

    short_term = await read_rows(hass, ENERGY, short_term=True)
    assert short_term[hour(6) + timedelta(minutes=55)]["sum"] == pytest.approx(20)
    assert short_term[hour(7) + timedelta(minutes=55)]["sum"] == pytest.approx(21)


async def test_write_refuses_hours_outside_statistics(
    hass: HomeAssistant, apply: Apply
) -> None:
    """Nothing is added after the last stored hour."""
    await import_sum(hass, {0: 10, 1: 11})

    response = await apply(
        ENERGY,
        "write",
        rows=[{"start": hour(i), "change": 1} for i in (1, 2)],
    )
    assert response["error"]["code"] == "outside_statistics"

    rows = await read_rows(hass, ENERGY)
    assert [row["sum"] for row in rows.values()] == [10, 11]


async def test_delete_range(hass: HomeAssistant, apply: Apply) -> None:
    """Deleting a range removes its rows in both tables and nothing around it."""
    await import_sum(hass, {i: i for i in range(6)}, short_term_from=0)

    response = await apply(
        ENERGY, "delete", start_time=hour(2), end_time=hour(4)
    )
    assert response["success"]

    rows = await read_rows(hass, ENERGY)
    assert list(rows) == [hour(0), hour(1), hour(4), hour(5)]

    short_term = await read_rows(hass, ENERGY, short_term=True)
    assert hour(1) + timedelta(minutes=55) in short_term
    assert hour(4) in short_term
    assert not [start for start in short_term if hour(2) <= start < hour(4)]


async def test_delete_latest_rows_keeps_sum_going(
    hass: HomeAssistant, apply: Apply
) -> None:
    """After deleting the newest rows, the recorder continues from the row before."""
    await import_sum(hass, {i: i * 10 for i in range(4)}, short_term_from=0)
    instance = get_instance(hass)

    def _latest() -> float:
        with session_scope(session=instance.get_session(), read_only=True) as session:
            stats = get_latest_short_term_statistics_with_session(
                hass, session, {ENERGY}, {"sum"}
            )
            return stats[ENERGY][0]["sum"]

    assert await instance.async_add_executor_job(_latest) == pytest.approx(30)

    response = await apply(
        ENERGY, "delete", start_time=hour(3), end_time=hour(4)
    )
    assert response["success"]
    assert await instance.async_add_executor_job(_latest) == pytest.approx(20)

    response = await apply(
        ENERGY, "delete", start_time=hour(0), end_time=hour(4)
    )
    assert response["error"]["code"] == "would_reset_sum"
    assert len(await read_rows(hass, ENERGY)) == 3


async def test_write_mean(hass: HomeAssistant, apply: Apply) -> None:
    """An outlier is replaced with its 5 minute rows, a missing hour is added."""
    await import_mean(hass, {0: 20, 1: 85, 3: 21}, short_term_from=0)

    response = await apply(
        TEMPERATURE,
        "write",
        rows=[
            {"start": hour(1), "mean": 20.5, "min": 20, "max": 21},
            {"start": hour(2), "mean": 20.7},
        ],
    )
    assert response["success"]

    rows = await read_rows(hass, TEMPERATURE)
    assert list(rows) == [hour(i) for i in range(4)]
    assert rows[hour(1)] == {
        "sum": None,
        "state": None,
        "mean": 20.5,
        "min": 20,
        "max": 21,
    }
    assert rows[hour(2)]["mean"] == rows[hour(2)]["min"] == 20.7
    assert rows[hour(0)]["mean"] == 20
    assert rows[hour(3)]["mean"] == 21

    short_term = await read_rows(hass, TEMPERATURE, short_term=True)
    assert {
        row["max"] for start, row in short_term.items() if start.hour == 1
    } == {21}
    assert short_term[hour(0) + timedelta(minutes=55)]["max"] == 21
    assert short_term[hour(3)]["mean"] == 21
