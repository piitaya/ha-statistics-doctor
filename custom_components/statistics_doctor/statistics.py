"""Write corrections to the recorder statistics tables."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
import time
from typing import Any, Literal, TypedDict

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from homeassistant.components.recorder import Recorder, get_instance
from homeassistant.components.recorder.db_schema import (
    Statistics,
    StatisticsShortTerm,
)
from homeassistant.components.recorder.models import (
    StatisticMeanType,
    StatisticMetaData,
)
from homeassistant.components.recorder.statistics import (
    STATISTIC_UNIT_TO_UNIT_CONVERTER,
    get_short_term_statistics_run_cache,
)
from homeassistant.components.recorder.util import session_scope
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import HomeAssistantError

type Action = Literal["write", "delete"]

HOUR = 3600
# A shift of the following sums smaller than this share of the sum is rounding
NEGLIGIBLE = 1e-9


class ApplyError(HomeAssistantError):
    """A correction that cannot be applied."""

    def __init__(self, code: str, message: str) -> None:
        """Initialize the error."""
        super().__init__(message)
        self.code = code


@dataclass(slots=True, frozen=True)
class Row:
    """New values for one hour."""

    start: datetime
    change: float | None = None
    mean: float | None = None
    min: float | None = None
    max: float | None = None


@dataclass(slots=True, frozen=True)
class ApplyRequest:
    """A correction to apply to one statistic."""

    statistic_id: str
    action: Action
    start_time: datetime | None = None
    end_time: datetime | None = None
    rows: tuple[Row, ...] = ()


@dataclass(slots=True, frozen=True)
class ImportRequest:
    """The history of another statistic to put before the first hour."""

    statistic_id: str
    source_statistic_id: str
    start_time: datetime


class Summary(TypedDict):
    """The extent of the hourly statistics of one statistic."""

    first: float | None
    last: float | None
    count: int


def get_summary(hass: HomeAssistant, statistic_id: str) -> Summary | None:
    """Return the first and last hour and the number of hours of a statistic."""
    with session_scope(hass=hass, read_only=True) as session:
        metadata = get_instance(hass).statistics_meta_manager.get(session, statistic_id)
        if metadata is None:
            return None
        first, last, count = session.execute(
            select(
                func.min(Statistics.start_ts),
                func.max(Statistics.start_ts),
                func.count(Statistics.id),
            ).where(Statistics.metadata_id == metadata[0])
        ).one()
    return {
        "first": None if first is None else first * 1000,
        "last": None if last is None else last * 1000,
        "count": count,
    }


def apply_request(instance: Recorder, request: ApplyRequest) -> None:
    """Apply a correction. Must run in the recorder thread."""
    with session_scope(session=instance.get_session()) as session:
        metadata = instance.statistics_meta_manager.get(session, request.statistic_id)
        if metadata is None:
            raise ApplyError("unknown_statistic_id", "Unknown statistic ID")
        metadata_id, meta = metadata

        if request.action == "delete":
            if request.start_time is None or request.end_time is None:
                raise ApplyError("invalid_time_range", "A time range is required")
            if request.start_time >= request.end_time:
                raise ApplyError(
                    "invalid_time_range", "start_time must be before end_time"
                )
            _delete(
                instance,
                session,
                metadata_id,
                meta["has_sum"],
                request.start_time.timestamp(),
                request.end_time.timestamp(),
            )
            return

        if not request.rows:
            raise ApplyError("no_rows", "No rows to write")
        if meta.get("mean_type") is StatisticMeanType.CIRCULAR:
            raise ApplyError("circular_mean", "A circular mean cannot be corrected yet")
        rows = sorted(request.rows, key=lambda row: row.start)
        for row in rows:
            if row.start.timestamp() % HOUR:
                raise ApplyError("invalid_start", "Rows must start on the hour")

        starts = [row.start.timestamp() for row in rows]
        if len(set(starts)) != len(starts):
            raise ApplyError("invalid_start", "An hour is written twice")
        existing = {
            row.start_ts: row
            for row in session.execute(
                select(
                    Statistics.start_ts,
                    Statistics.sum,
                    Statistics.state,
                    Statistics.last_reset_ts,
                ).where(
                    Statistics.metadata_id == metadata_id,
                    Statistics.start_ts >= starts[0],
                    Statistics.start_ts <= starts[-1],
                )
            )
        }
        before = session.execute(
            select(Statistics.sum, Statistics.state, Statistics.last_reset_ts)
            .where(
                Statistics.metadata_id == metadata_id,
                Statistics.start_ts < starts[0],
            )
            .order_by(Statistics.start_ts.desc())
            .limit(1)
        ).first()
        if starts[0] not in existing and before is None:
            raise ApplyError("outside_statistics", "No statistics before this hour")
        if starts[-1] not in existing and not _hour_after(
            session, metadata_id, starts[-1]
        ):
            raise ApplyError("outside_statistics", "No statistics after this hour")

        if meta["has_sum"]:
            _write_sum(session, metadata_id, rows, existing, before)
        else:
            _write_mean(session, metadata_id, rows, existing)


def import_history(instance: Recorder, request: ImportRequest) -> int:
    """Copy the hours of another statistic that come before the first hour.

    Must run in the recorder thread. Returns the number of hours added.
    """
    with session_scope(session=instance.get_session()) as session:
        manager = instance.statistics_meta_manager
        target = manager.get(session, request.statistic_id)
        source = manager.get(session, request.source_statistic_id)
        if target is None or source is None:
            raise ApplyError("unknown_statistic_id", "Unknown statistic ID")
        target_id, target_meta = target
        source_id, source_meta = source
        if target_id == source_id:
            raise ApplyError("same_statistic", "A statistic cannot import itself")
        if target_meta["has_sum"] != source_meta["has_sum"] or target_meta.get(
            "mean_type"
        ) != source_meta.get("mean_type"):
            raise ApplyError(
                "incompatible_statistics", "The statistics are not of the same kind"
            )
        convert = _converter(source_meta, target_meta)

        first_ts = session.execute(
            select(func.min(Statistics.start_ts)).where(
                Statistics.metadata_id == target_id
            )
        ).scalar()
        if first_ts is None:
            raise ApplyError("no_statistics", "The statistic has no data yet")

        value = Statistics.sum if target_meta["has_sum"] else Statistics.mean
        rows = session.execute(
            select(
                Statistics.start_ts,
                Statistics.mean,
                Statistics.mean_weight,
                Statistics.min,
                Statistics.max,
                Statistics.sum,
                Statistics.state,
            )
            .where(
                Statistics.metadata_id == source_id,
                Statistics.start_ts >= request.start_time.timestamp(),
                Statistics.start_ts < first_ts,
                value.is_not(None),
            )
            .order_by(Statistics.start_ts)
        ).all()
        if not rows:
            raise ApplyError("nothing_to_import", "No data before the first hour")

        created_ts = time.time()
        if target_meta["has_sum"]:
            # The recorder reads the change of a first hour as its whole sum, so
            # the imported sums count up from where the source was and the
            # stored sums move up by what was imported.
            before = session.execute(
                select(Statistics.sum)
                .where(
                    Statistics.metadata_id == source_id,
                    Statistics.start_ts < rows[0].start_ts,
                    Statistics.sum.is_not(None),
                )
                .order_by(Statistics.start_ts.desc())
                .limit(1)
            ).scalar()
            base = 0.0 if before is None else convert(before)
            total = convert(rows[-1].sum) - base
            _shift_sums(session, target_id, total, total, first_ts, None)
            session.add_all(
                Statistics(
                    metadata_id=target_id,
                    created=None,
                    created_ts=created_ts,
                    start=None,
                    start_ts=row.start_ts,
                    last_reset=None,
                    last_reset_ts=None,
                    state=None if row.state is None else convert(row.state),
                    sum=convert(row.sum) - base,
                )
                for row in rows
            )
        else:
            session.add_all(
                Statistics(
                    metadata_id=target_id,
                    created=None,
                    created_ts=created_ts,
                    start=None,
                    start_ts=row.start_ts,
                    mean=convert(row.mean),
                    mean_weight=row.mean_weight,
                    min=convert(row.mean if row.min is None else row.min),
                    max=convert(row.mean if row.max is None else row.max),
                )
                for row in rows
            )
        return len(rows)


def _converter(
    source: StatisticMetaData, target: StatisticMetaData
) -> Callable[[float], float]:
    source_unit = source["unit_of_measurement"]
    target_unit = target["unit_of_measurement"]
    if source_unit == target_unit:
        return lambda value: value
    converter = STATISTIC_UNIT_TO_UNIT_CONVERTER.get(source_unit)
    if (
        converter is None
        or source_unit not in converter.VALID_UNITS
        or target_unit not in converter.VALID_UNITS
    ):
        raise ApplyError("incompatible_units", "The units cannot be converted")
    return converter.converter_factory(from_unit=source_unit, to_unit=target_unit)


def _delete(
    instance: Recorder,
    session: Session,
    metadata_id: int,
    has_sum: bool,
    start_ts: float,
    end_ts: float,
) -> None:
    if has_sum:
        latest_ts = session.execute(
            select(func.max(StatisticsShortTerm.start_ts)).where(
                StatisticsShortTerm.metadata_id == metadata_id
            )
        ).scalar()
        if latest_ts is not None and start_ts <= latest_ts < end_ts:
            earlier = session.execute(
                select(StatisticsShortTerm.id)
                .where(
                    StatisticsShortTerm.metadata_id == metadata_id,
                    StatisticsShortTerm.start_ts < start_ts,
                )
                .limit(1)
            ).first()
            if earlier is None:
                raise ApplyError(
                    "would_reset_sum",
                    "Deleting the most recent statistics would reset the sum",
                )

    for table in (StatisticsShortTerm, Statistics):
        session.query(table).filter(
            table.metadata_id == metadata_id,
            table.start_ts >= start_ts,
            table.start_ts < end_ts,
        ).delete(synchronize_session=False)

    # The cached latest short term row can be among the deleted rows.
    run_cache = get_short_term_statistics_run_cache(instance.hass)
    run_cache._latest_id_by_metadata_id.pop(metadata_id, None)  # noqa: SLF001


def _hour_after(session: Session, metadata_id: int, start_ts: float) -> bool:
    return (
        session.execute(
            select(Statistics.id)
            .where(
                Statistics.metadata_id == metadata_id,
                Statistics.start_ts > start_ts,
            )
            .limit(1)
        ).first()
        is not None
    )


def _shift_sums(
    session: Session,
    metadata_id: int,
    shift: float,
    scale: float,
    start_ts: float,
    end_ts: float | None,
) -> None:
    if abs(shift) <= NEGLIGIBLE * max(1.0, abs(scale)):
        return
    for table in (StatisticsShortTerm, Statistics):
        query = session.query(table).filter(
            table.metadata_id == metadata_id, table.start_ts >= start_ts
        )
        if end_ts is not None:
            query = query.filter(table.start_ts < end_ts)
        query.update(
            {table.sum: func.coalesce(table.sum, 0) + shift},
            synchronize_session=False,
        )


def _write_sum(
    session: Session,
    metadata_id: int,
    rows: list[Row],
    existing: dict[float, Any],
    before: Any,
) -> None:
    """Give each written hour its change. Every other hour keeps its own."""
    for row in rows:
        if row.change is None:
            raise ApplyError("missing_value", "A change is required for a sum")

    changes = {row.start.timestamp(): row.change for row in rows}
    written = sorted(changes)
    following = dict(zip(written, [*written[1:], None], strict=True))
    # The stored hour before the one being read, as it was before the write
    stored_sum = (before.sum if before else None) or 0
    stored_state = before.state if before else None
    last_reset_ts = before.last_reset_ts if before else None
    shift = 0.0
    added = 0.0
    inserts: list[Statistics] = []

    for start_ts in sorted(existing.keys() | changes.keys()):
        stored = existing.get(start_ts)
        change = changes.get(start_ts)
        if stored is not None:
            if change is not None:
                shift += change - ((stored.sum or 0) - stored_sum)
            stored_sum = stored.sum or 0
            stored_state = stored.state
            last_reset_ts = stored.last_reset_ts
            added = 0.0
        else:
            shift += change
            added += change
            inserts.append(
                Statistics(
                    metadata_id=metadata_id,
                    created=None,
                    created_ts=time.time(),
                    start=None,
                    start_ts=start_ts,
                    last_reset=None,
                    last_reset_ts=last_reset_ts,
                    state=None if stored_state is None else stored_state + added,
                    sum=stored_sum + shift,
                )
            )
        if change is not None:
            _shift_sums(
                session, metadata_id, shift, stored_sum, start_ts, following[start_ts]
            )

    session.add_all(inserts)


def _write_mean(
    session: Session,
    metadata_id: int,
    rows: list[Row],
    existing: dict[float, Any],
) -> None:
    for row in rows:
        if row.mean is None:
            raise ApplyError("missing_value", "A mean is required")
        start_ts = row.start.timestamp()
        values = {
            "mean": row.mean,
            "min": row.mean if row.min is None else row.min,
            "max": row.mean if row.max is None else row.max,
        }
        if start_ts in existing:
            session.query(Statistics).filter(
                Statistics.metadata_id == metadata_id,
                Statistics.start_ts == start_ts,
            ).update(values, synchronize_session=False)
            session.query(StatisticsShortTerm).filter(
                StatisticsShortTerm.metadata_id == metadata_id,
                StatisticsShortTerm.start_ts >= start_ts,
                StatisticsShortTerm.start_ts < start_ts + HOUR,
            ).update(values, synchronize_session=False)
            continue
        session.add(
            Statistics(
                metadata_id=metadata_id,
                created=None,
                created_ts=time.time(),
                start=None,
                start_ts=start_ts,
                **values,
            )
        )
