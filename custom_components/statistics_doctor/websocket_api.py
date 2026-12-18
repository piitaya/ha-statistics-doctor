"""Websocket API for the Statistics Doctor integration."""

import asyncio
from collections.abc import Callable
from dataclasses import dataclass
import logging
from typing import Any

import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.components.recorder import Recorder, get_instance
from homeassistant.components.recorder.tasks import RecorderTask
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util

from .const import APPLY_TIMEOUT
from .statistics import (
    ApplyError,
    ApplyRequest,
    ImportRequest,
    Row,
    apply_request,
    get_summary,
    import_history,
)

_LOGGER = logging.getLogger(__name__)

_NUMBER = vol.Any(int, float)


@dataclass(slots=True)
class ApplyTask(RecorderTask):
    """Write to the statistics tables in the recorder thread."""

    job: Callable[[Recorder], Any]
    on_done: Callable[[Any, Exception | None], None]
    cancelled: bool = False

    def run(self, instance: Recorder) -> None:
        """Handle the task."""
        if self.cancelled:
            return
        try:
            result = self.job(instance)
        except Exception as err:  # noqa: BLE001
            self.on_done(None, err)
        else:
            self.on_done(result, None)


@callback
def async_setup(hass: HomeAssistant) -> None:
    """Set up the websocket API."""
    websocket_api.async_register_command(hass, ws_apply)
    websocket_api.async_register_command(hass, ws_import)
    websocket_api.async_register_command(hass, ws_summary)


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required("type"): "statistics_doctor/summary",
        vol.Required("statistic_id"): str,
    }
)
@websocket_api.async_response
async def ws_summary(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Return the first and last hour and the number of hours of a statistic."""
    summary = await get_instance(hass).async_add_executor_job(
        get_summary, hass, msg["statistic_id"]
    )
    if summary is None:
        connection.send_error(msg["id"], "unknown_statistic_id", "Unknown statistic ID")
        return
    connection.send_result(msg["id"], summary)


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required("type"): "statistics_doctor/apply",
        vol.Required("statistic_id"): str,
        vol.Required("action"): vol.In(["write", "delete"]),
        vol.Optional("start_time"): cv.datetime,
        vol.Optional("end_time"): cv.datetime,
        vol.Optional("rows"): [
            {
                vol.Required("start"): cv.datetime,
                vol.Optional("change"): _NUMBER,
                vol.Optional("mean"): _NUMBER,
                vol.Optional("min"): _NUMBER,
                vol.Optional("max"): _NUMBER,
            }
        ],
    }
)
@websocket_api.async_response
async def ws_apply(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Apply a correction to a statistic and wait until it is written."""
    request = ApplyRequest(
        statistic_id=msg["statistic_id"],
        action=msg["action"],
        start_time=dt_util.as_utc(msg["start_time"]) if "start_time" in msg else None,
        end_time=dt_util.as_utc(msg["end_time"]) if "end_time" in msg else None,
        rows=tuple(
            Row(
                start=dt_util.as_utc(row["start"]),
                change=row.get("change"),
                mean=row.get("mean"),
                min=row.get("min"),
                max=row.get("max"),
            )
            for row in msg.get("rows", [])
        ),
    )

    await _run(hass, connection, msg, lambda instance: apply_request(instance, request))


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required("type"): "statistics_doctor/import",
        vol.Required("statistic_id"): str,
        vol.Required("source_statistic_id"): str,
        vol.Required("start_time"): cv.datetime,
    }
)
@websocket_api.async_response
async def ws_import(
    hass: HomeAssistant, connection: websocket_api.ActiveConnection, msg: dict[str, Any]
) -> None:
    """Copy the history of another statistic before the first hour."""
    request = ImportRequest(
        statistic_id=msg["statistic_id"],
        source_statistic_id=msg["source_statistic_id"],
        start_time=dt_util.as_utc(msg["start_time"]),
    )
    await _run(
        hass, connection, msg, lambda instance: import_history(instance, request)
    )


async def _run(
    hass: HomeAssistant,
    connection: websocket_api.ActiveConnection,
    msg: dict[str, Any],
    job: Callable[[Recorder], Any],
) -> None:
    """Run a job in the recorder thread and answer once it is written."""
    done: asyncio.Future[tuple[Any, Exception | None]] = hass.loop.create_future()

    def on_done(result: Any, err: Exception | None) -> None:
        hass.loop.call_soon_threadsafe(_set_result, done, (result, err))

    task = ApplyTask(job, on_done)
    get_instance(hass).queue_task(task)
    try:
        async with asyncio.timeout(APPLY_TIMEOUT):
            result, err = await done
    except TimeoutError:
        task.cancelled = True
        connection.send_error(
            msg["id"], websocket_api.ERR_TIMEOUT, "Writing the statistics timed out"
        )
        return

    if isinstance(err, ApplyError):
        connection.send_error(msg["id"], err.code, str(err))
        return
    if err is not None:
        _LOGGER.error("Error writing statistics", exc_info=err)
        connection.send_error(msg["id"], websocket_api.ERR_UNKNOWN_ERROR, str(err))
        return
    connection.send_result(msg["id"], result)


def _set_result(
    done: asyncio.Future[tuple[Any, Exception | None]],
    result: tuple[Any, Exception | None],
) -> None:
    if not done.done():
        done.set_result(result)
