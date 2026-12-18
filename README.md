# Statistics Doctor

<img src="assets/icon.svg" alt="" width="96" align="right" />

Home Assistant keeps an hourly history of your sensors, the long-term statistics. The Energy dashboard and the statistics cards are built on it. When a sensor goes offline for a day or reports a wrong value, that history ends up with a hole or a huge bar, and the built-in tool only lets you change one value at a time.

Statistics Doctor is a custom integration that adds a panel to find these problems and fix them.

## Features

### See what is wrong

- A list of every statistic, with search and filters by type and integration.
- A chart of the statistic over any period, from a few days to its whole history. You can zoom in, group by hour or by day, and for a meter switch between the change per hour and the running total.
- A list of the anomalies found in the period, sorted by date or by importance. Selecting one zooms the chart on it and opens the correction.

Three kinds of anomalies are detected:

| Anomaly         | What it is                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Gap             | Hours without any data.                                                                                                                       |
| Spike           | An hour far above everything around it. For a meter that stayed at zero and then caught up in one hour, the anomaly covers the whole stretch. |
| Negative change | A drop in a total that should only go up, up to the hour that gives the amount back.                                                          |

A peak that comes back regularly, like a daily heating cycle, is not reported.

### Correct it

Select an anomaly, or drag over any range on the chart, and pick how the hours should be filled. The chart shows the result in green before anything is written.

For a meter (energy, water, gas):

- **Keep the distribution**: change the total of the range and keep the shape of the hours.
- **Spread evenly**: share the total equally between the hours.
- **Like the day before**: reuse the profile of the previous days.
- **Other entity**: follow the profile of another meter.

For a measurement (temperature, humidity, power):

- **Interpolate**: draw a line between the values before and after.
- **Last known value** and **Fixed value**.
- **Other entity**: copy another sensor, shifted to meet your values on both sides. The panel suggests the sensors that follow yours most closely and warns you when the one you picked does not.

You can limit a correction to the missing hours, so existing values stay untouched. For a meter, the totals after the corrected hours are adjusted so the following hours keep their own values.

### Delete

Remove the data of a range, after a confirmation.

### Import history

When you replace a device or an entity gets a new ID, the new statistic starts empty. **Import history** copies the hours of the old statistic in front of the first hour of the new one, from the date you choose. Units are converted when they differ, for example Wh to kWh.

## Before you start

- Corrections are written to the Home Assistant database and there is no undo. Make a backup before a large change.
- The panel is only available to administrators.
- Only long-term statistics are covered. The detailed history of the last days (states) is not changed.
- The panel is available in English and French.

## Installation

### With HACS

1. Open HACS, then the menu in the top right corner, and choose **Custom repositories**.
2. Add `https://github.com/piitaya/ha-statistics-doctor` with the type **Integration**.
3. Search for **Statistics Doctor**, download it, and restart Home Assistant.

### Manually

1. Download `statistics_doctor.zip` from the [latest release](https://github.com/piitaya/ha-statistics-doctor/releases/latest).
2. Extract it to `custom_components/statistics_doctor` in your configuration folder.
3. Restart Home Assistant.

### Add the integration

Go to **Settings** > **Devices & services**, select **Add integration** and search for **Statistics Doctor**. The panel then appears in the sidebar.

## Development

The panel is built with the Home Assistant frontend, pulled in as a git submodule. The built files go to `custom_components/statistics_doctor/frontend` and are not committed.

```bash
script/bootstrap
```

```bash
node script/build.cjs
```

`node script/build.cjs --watch` rebuilds on change.

Tests:

```bash
.venv/bin/python -m pytest
```

```bash
node --test "src/data/test/*.test.ts"
```

`dev/sd_dev` is a small integration that creates a few sensors with 400 days of statistics, including gaps and spikes. To use it, link both integrations in the `custom_components` folder of a test instance and add `sd_dev:` to its `configuration.yaml`.
