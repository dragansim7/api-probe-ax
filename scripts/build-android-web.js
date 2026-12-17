import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const webDirectory = join(root, "android-app", "www");
const coreDirectory = join(webDirectory, "core");
const vendorDirectory = join(webDirectory, "vendor");
const coreFiles = ["auth.js", "config.js", "metrics.js", "runner.js", "signals.js"];

await Promise.all([
  mkdir(coreDirectory, { recursive: true }),
  mkdir(vendorDirectory, { recursive: true }),
]);
await Promise.all([
  ...coreFiles.map((file) => copyFile(join(root, "src", file), join(coreDirectory, file))),
  copyFile(
    join(root, "node_modules", "@capacitor", "core", "dist", "index.js"),
    join(vendorDirectory, "capacitor-core.js"),
  ),
  copyFile(join(root, "config.example.json"), join(webDirectory, "config.example.json")),
]);
