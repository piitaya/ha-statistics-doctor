<img src="custom_components/statistics_doctor/brand/icon@2x.png" alt="" width="96">

# Statistics Doctor

Find and fix the problems in your Home Assistant long-term statistics: gaps, spikes and totals that go down. It also makes replacing a device easy: the new entity gets the history of the old one.

> [!WARNING]
> Statistics Doctor edits the statistics in your Home Assistant database, and it is still in development.
> Make a backup before you edit statistics, to avoid any data loss.

![Statistics Doctor panel](docs/images/panel.png)

## Why

Home Assistant has a statistics page in the developer tools, but it is a poor fit for repairing data:

- It only adjusts meters, one value at a time. A temperature or a humidity can't be changed.
- Missing hours can't be filled.
- It doesn't show where the problems are, and there is no chart to check a change.

## What it adds

A **Statistics Doctor** panel in the sidebar, for administrators:

- The list of your statistics, with a search and filters by type and integration.
- A chart of a statistic, over a few days or its whole history, by hour or by day. For a meter you can switch between the change per hour and the total.
- The anomalies of the period next to the chart. Pick one to zoom on it.
- Corrections on any range of hours. The chart shows the result in green before anything is saved.
- The import of the history of another entity, to keep your history when you replace a device.

## Anomalies

| Anomaly         | When                                                                                 |
| :-------------- | :----------------------------------------------------------------------------------- |
| Gap             | Hours without data.                                                                  |
| Spike           | An hour far above the other peaks around it.                                         |
| Negative change | A total that should only go up goes down, until the hour that gives the amount back. |

When a meter stays at zero for hours and then reports everything at once, the spike covers the hours at zero too, so you can spread the amount over them.

A peak that comes back, like a heat pump that runs once a day, is not a spike. A tiny drop caused by a sensor rounding its value is not a negative change.

## Corrections

Pick an anomaly, or drag over the chart to select your own range, then choose a method.

For a meter (energy, water, gas):

| Method                | What it does                                            |
| :-------------------- | :------------------------------------------------------ |
| Keep the distribution | Changes the total of the range, keeps the shape.        |
| Spread evenly         | Shares the total between the hours.                     |
| Like the day before   | Shares the total with the profile of the previous days. |
| Other entity          | Shares the total with the profile of another meter.     |

The totals of the following hours are shifted, so they keep their own change.

For a measurement (temperature, humidity, power):

| Method           | What it does                                                  |
| :--------------- | :------------------------------------------------------------ |
| Interpolate      | A straight line between the value before and the value after. |
| Last known value | Repeats the value before the range.                           |
| Fixed value      | The value you type.                                           |
| Other entity     | Copies the values of another sensor.                          |

With **Other entity**, the sensors that follow yours most closely are suggested first. You get a warning if the one you pick does not move like yours.

Tick **Adjust to the values around** when the two sensors don't read the same level: the copy is shifted by their mean difference over the day before and the day after the range. A percentage, like a humidity, stays between 0 and 100.

**Only the missing hours** leaves the hours that already have data as they are.

The **Delete** tab removes the data of the range.

## Import history

When you replace a device, the new entity starts with an empty history. **Import history** gets it straight from the old entity: pick it, and its hours are copied before the first hour of the new one, from the date you choose. Units are converted, for example Wh to kWh.

The old entity can already be removed, as long as its statistics are still there.

## Installation

1. Add this repository to the Marketplace and install **Statistics Doctor**:

   [![Open your Home Assistant instance and open this repository in the Marketplace.](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=piitaya&repository=ha-statistics-doctor&category=integration)

2. Restart Home Assistant.
3. Add the integration. There is nothing to configure:

   [![Open your Home Assistant instance and start setting up Statistics Doctor.](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=statistics_doctor)

Without the Marketplace, download `statistics_doctor.zip` from the [latest release](https://github.com/piitaya/ha-statistics-doctor/releases/latest), extract it to `custom_components/statistics_doctor` in your configuration folder and restart.

## Limits

- There is no undo. Make a backup before a large change.
- Only long-term statistics are changed. The history of states is left as it is.
- A direction, like a wind direction, can't be corrected yet. It can be deleted and imported.
- The panel is in English and French.

## Development

The panel uses the Home Assistant frontend as a git submodule. `script/bootstrap` installs it, `node script/build.cjs` builds the panel into `custom_components/statistics_doctor/frontend`.

```bash
.venv/bin/python -m pytest
```

```bash
node --test "src/data/test/*.test.ts"
```

`dev/sd_dev` creates a few sensors with 400 days of statistics, gaps and spikes included. Link both integrations in the `custom_components` folder of a test instance and add `sd_dev:` to its `configuration.yaml`.
