"""Sensors with a constant state and a seeded statistics history."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
import math
import random

from homeassistant.components.recorder import get_instance
from homeassistant.components.recorder.db_schema import StatisticsShortTerm
from homeassistant.components.recorder.models import (
    StatisticData,
    StatisticMeanType,
    StatisticMetaData,
)
from homeassistant.components.recorder.statistics import (
    async_import_statistics,
    get_last_statistics,
)
from homeassistant.components.recorder.tasks import RecorderTask
from homeassistant.components.recorder.util import session_scope
from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorStateClass,
)
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback
from homeassistant.util import dt as dt_util

DOMAIN = "sd_dev"
DAYS = 400

type Profile = Callable[[datetime, random.Random], float]
# Hours ago, counted from the current hour
type Hours = range


@dataclass(frozen=True)
class Description:
    """One sensor and the shape of its history."""

    key: str
    name: str
    device: str
    area: str
    device_class: SensorDeviceClass
    unit: str
    unit_class: str
    profile: Profile
    total: bool = True
    gaps: tuple[Hours, ...] = ()
    spikes: tuple[tuple[int, float], ...] = ()


def _energy(when: datetime, rng: random.Random) -> float:
    hour = when.hour
    base = 0.25 if hour < 6 else 0.7 if hour < 9 else 0.4 if hour < 18 else 1.1
    winter = 1 + 0.4 * math.cos((when.timetuple().tm_yday / 365) * 2 * math.pi)
    return base * winter * rng.uniform(0.7, 1.3)


def _solar(when: datetime, rng: random.Random) -> float:
    light = max(0.0, math.sin((when.hour - 7) / 11 * math.pi))
    return 0.0 if not 7 < when.hour < 18 else 1.8 * light * rng.uniform(0.5, 1.0)


def _water(when: datetime, rng: random.Random) -> float:
    if when.hour in (7, 8, 19, 20) and rng.random() < 0.8:
        return rng.uniform(20, 90)
    return rng.uniform(0, 4) if rng.random() < 0.15 else 0.0


def _heater(when: datetime, rng: random.Random) -> float:
    return 0.35 * _energy(when, rng) * rng.uniform(0.6, 1.4)


def _temperature(
    offset: float, peak_hour: int = 15, swing: float = 1.5, noise: float = 0.2
) -> Profile:
    def profile(when: datetime, rng: random.Random) -> float:
        daily = swing * math.sin((when.hour - peak_hour + 6) / 24 * 2 * math.pi)
        return offset + daily + rng.uniform(-noise, noise)

    return profile


def _freezer(when: datetime, rng: random.Random) -> float:
    cycle = math.sin(when.timestamp() / 3600 / 5 * 2 * math.pi)
    return -18 + 1.5 * cycle + rng.uniform(-0.3, 0.3)


DESCRIPTIONS = (
    Description(
        key="linky_energy",
        name="Énergie consommée",
        device="Linky",
        area="Entrée",
        device_class=SensorDeviceClass.ENERGY,
        unit="kWh",
        unit_class="energy",
        profile=_energy,
        gaps=(range(57, 65), range(24 * 40, 24 * 43)),
        spikes=((30, 640.0), (90, -3.0)),
    ),
    Description(
        key="solar_energy",
        name="Énergie produite",
        device="Panneaux solaires",
        area="Garage",
        device_class=SensorDeviceClass.ENERGY,
        unit="kWh",
        unit_class="energy",
        profile=_solar,
        gaps=(range(60, 62),),
    ),
    Description(
        key="water",
        name="Eau consommée",
        device="Compteur d'eau",
        area="Garage",
        device_class=SensorDeviceClass.WATER,
        unit="L",
        unit_class="volume",
        profile=_water,
        gaps=(range(80, 90),),
    ),
    Description(
        key="living_room_temperature",
        name="Température",
        device="Thermomètre salon",
        area="Salon",
        device_class=SensorDeviceClass.TEMPERATURE,
        unit="°C",
        unit_class="temperature",
        profile=_temperature(20.5),
        total=False,
        gaps=(range(70, 82),),
        spikes=((28, 85.0),),
    ),
    Description(
        key="bedroom_temperature",
        name="Température",
        device="Thermomètre chambre",
        area="Chambre",
        device_class=SensorDeviceClass.TEMPERATURE,
        unit="°C",
        unit_class="temperature",
        profile=_temperature(18.0),
        total=False,
        gaps=(range(74, 76),),
    ),
    Description(
        key="office_temperature",
        name="Température",
        device="Thermomètre bureau",
        area="Bureau",
        device_class=SensorDeviceClass.TEMPERATURE,
        unit="°C",
        unit_class="temperature",
        profile=_temperature(21.0, peak_hour=16, swing=1.2, noise=0.3),
        total=False,
    ),
    Description(
        key="outdoor_temperature",
        name="Température",
        device="Station météo",
        area="Jardin",
        device_class=SensorDeviceClass.TEMPERATURE,
        unit="°C",
        unit_class="temperature",
        profile=_temperature(8.0, peak_hour=14, swing=5.0, noise=2.5),
        total=False,
        gaps=(range(46, 52),),
    ),
    Description(
        key="freezer_temperature",
        name="Température",
        device="Congélateur",
        area="Cuisine",
        device_class=SensorDeviceClass.TEMPERATURE,
        unit="°C",
        unit_class="temperature",
        profile=_freezer,
        total=False,
    ),
    Description(
        key="heater_energy",
        name="Énergie consommée",
        device="Radiateur salon",
        area="Salon",
        device_class=SensorDeviceClass.ENERGY,
        unit="kWh",
        unit_class="energy",
        profile=_heater,
    ),
)


async def async_setup_entry(
    hass: HomeAssistant,
    entry: ConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    """Add the sensors."""
    async_add_entities(DevSensor(description) for description in DESCRIPTIONS)


class DevSensor(SensorEntity):
    """Sensor whose state never changes."""

    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, description: Description) -> None:
        """Initialize the sensor."""
        self._description = description
        self._attr_unique_id = description.key
        self._attr_name = description.name
        self._attr_device_class = description.device_class
        self._attr_native_unit_of_measurement = description.unit
        self._attr_state_class = (
            SensorStateClass.TOTAL_INCREASING
            if description.total
            else SensorStateClass.MEASUREMENT
        )
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, description.device)},
            name=description.device,
            suggested_area=description.area,
        )

    async def async_added_to_hass(self) -> None:
        """Seed the history the first time."""
        instance = get_instance(self.hass)
        last = await instance.async_add_executor_job(
            get_last_statistics, self.hass, 1, self.entity_id, True, {"sum", "mean"}
        )
        if last:
            row = last[self.entity_id][0]
            self._attr_native_value = round(row.get("state") or 20.5, 2)
            return

        rows, short_term = self._history()
        self._attr_native_value = round(rows[-1].get("state") or rows[-1]["mean"], 2)
        async_import_statistics(
            self.hass,
            StatisticMetaData(
                source="recorder",
                statistic_id=self.entity_id,
                name=None,
                unit_of_measurement=self._description.unit,
                unit_class=self._description.unit_class,
                has_sum=self._description.total,
                mean_type=(
                    StatisticMeanType.NONE
                    if self._description.total
                    else StatisticMeanType.ARITHMETIC
                ),
            ),
            rows,
        )
        if short_term:
            instance.queue_task(ShortTermTask(self.entity_id, short_term))

    def _history(self) -> tuple[list[StatisticData], list[StatisticData]]:
        description = self._description
        rng = random.Random(description.key)
        now = dt_util.utcnow()
        current = now.replace(minute=0, second=0, microsecond=0)
        missing = {hour for gap in description.gaps for hour in gap}
        spikes = dict(description.spikes)
        rows: list[StatisticData] = []
        total = 0.0
        state = 1000.0

        for ago in range(DAYS * 24, 0, -1):
            start = current - timedelta(hours=ago)
            value = description.profile(dt_util.as_local(start), rng)
            if not description.total:
                if ago in missing:
                    continue
                peak = spikes.get(ago)
                rows.append(
                    StatisticData(
                        start=start,
                        mean=value if peak is None else value + (peak - value) / 6,
                        min=value - 0.3,
                        max=peak if peak is not None else value + 0.3,
                    )
                )
                continue
            value += spikes.get(ago, 0.0)
            total += value
            state += value
            if ago not in missing:
                rows.append(StatisticData(start=start, sum=total, state=state))

        if not description.total:
            return rows, []
        minutes = (now - current) // timedelta(minutes=5)
        short_term = [
            StatisticData(
                start=current + timedelta(minutes=5 * index), sum=total, state=state
            )
            for index in range(-1, minutes)
        ]
        return rows, short_term


class ShortTermTask(RecorderTask):
    """Write the latest 5 minute rows so the total keeps going."""

    def __init__(self, statistic_id: str, rows: list[StatisticData]) -> None:
        """Initialize the task."""
        self.statistic_id = statistic_id
        self.rows = rows

    def run(self, instance) -> None:
        """Write the rows."""
        with session_scope(session=instance.get_session()) as session:
            found = instance.statistics_meta_manager.get(session, self.statistic_id)
            if not found:
                return
            for row in self.rows:
                session.add(StatisticsShortTerm.from_stats(found[0], row))
