const path = require("path");

const root = path.resolve(__dirname, "..");
const frontend = path.join(root, "homeassistant-frontend");

// browserslist and the loaders are looked up from the working directory
process.chdir(frontend);

const frontendRequire = require("module").createRequire(
  path.join(frontend, "package.json")
);
const { rspack } = frontendRequire("@rspack/core");
const { createRspackConfig } = frontendRequire("./build-scripts/rspack.cjs");

const watch = process.argv.includes("--watch");
const isProdBuild = !watch && !process.argv.includes("--dev");

const config = createRspackConfig({
  name: "statistics-doctor",
  entry: { entrypoint: path.join(root, "src/entrypoint.ts") },
  outputPath: path.join(root, "custom_components/statistics_doctor/frontend"),
  publicPath: "/statistics_doctor_static/",
  isProdBuild,
  latestBuild: true,
  isStatsBuild: false,
  isTestBuild: true,
  dontHash: new Set(["entrypoint"]),
});

config.context = frontend;
config.resolve.modules = [path.join(frontend, "node_modules"), "node_modules"];
config.resolveLoader = { modules: [path.join(frontend, "node_modules")] };
config.output.clean = true;
config.performance = false;
config.plugins = config.plugins.filter(
  (plugin) =>
    !["StatsWriterPlugin", "WebpackManifestPlugin"].includes(
      plugin.constructor.name
    )
);

const compiler = rspack(config);

const report = (err, stats) => {
  if (err) {
    console.error(err.stack || err);
    process.exitCode = 1;
    return;
  }
  console.log(
    stats.toString({ preset: "errors-warnings", colors: true, timings: true })
  );
  if (stats.hasErrors()) {
    process.exitCode = 1;
  }
};

if (watch) {
  compiler.watch({}, report);
} else {
  compiler.run((err, stats) => {
    report(err, stats);
    compiler.close(() => {});
  });
}
