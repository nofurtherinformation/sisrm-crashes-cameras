import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(scriptDir, "..", "..");
const distOutputs = join(repoRoot, "web", "dist", "outputs");
const sourceOutputs = join(repoRoot, "outputs");

const files = [
  "recommended_locations.geojson",
  "recommended_locations.csv",
  "segments_map.geojson",
  "cameras.geojson",
  "effect_estimates.json",
  "before_after_series.json",
  "sensitivity_grid.json",
];

await mkdir(distOutputs, { recursive: true });
await Promise.all(files.map((file) => copyFile(join(sourceOutputs, file), join(distOutputs, file))));
await writeFile(join(repoRoot, "web", "dist", ".nojekyll"), "");
