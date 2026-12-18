# Statistics Doctor

Custom integration for Home Assistant that adds a panel to look at long-term statistics and correct them: edit values, fill gaps, delete hours, import the history of another statistic. It is a proof of concept.

## Development

The panel is built with the Home Assistant frontend, pulled in as a git submodule.

```bash
script/bootstrap
```

```bash
node script/build.cjs
```

`node script/build.cjs --watch` rebuilds on change. The output goes to `custom_components/statistics_doctor/frontend`, which is not committed.

Tests:

```bash
.venv/bin/python -m pytest
```

```bash
node --test "src/data/test/*.test.ts"
```

## Trying it

`dev/sd_dev` is a small integration that creates a few sensors with 400 days of statistics, including gaps, spikes and outliers. To use it, link both integrations in the `custom_components` folder of a test instance and add `sd_dev:` to its `configuration.yaml`.

`script/sync <ssh host>` copies the built integration to a server that has rsync and passwordless sudo, such as the Advanced SSH add-on. Restart Home Assistant after a change to the Python files.
