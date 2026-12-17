import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, resolve } from "node:path";
import { validateConfig } from "./config.js";
import { runBenchmark } from "./runner.js";

function usage() {
  return "Usage: npm start -- <config.json>";
}

function resolveOutputPath(path, configPath) {
  return isAbsolute(path) ? path : resolve(dirname(configPath), path);
}

async function main() {
  const configArg = process.argv[2];
  if (!configArg || process.argv.length > 3) {
    throw new Error(usage());
  }
  const configPath = resolve(configArg);
  const input = JSON.parse(await readFile(configPath, "utf8"));
  const config = validateConfig(input);
  const resultsPath = resolveOutputPath(config.output.resultsFile, configPath);
  const recommendationPath = resolveOutputPath(config.output.recommendationFile, configPath);
  if (resultsPath === recommendationPath) {
    throw new Error("output.resultsFile and output.recommendationFile must be different paths");
  }
  const resultDirectory = dirname(resultsPath);
  const recommendationDirectory = dirname(recommendationPath);
  await Promise.all([mkdir(resultDirectory, { recursive: true }), mkdir(recommendationDirectory, { recursive: true })]);

  const result = await runBenchmark(config);
  await appendFile(resultsPath, `${JSON.stringify(result)}\n`, { mode: 0o600 });
  await writeFile(recommendationPath, `${JSON.stringify(result.recommendation, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (result.stopped) {
    process.exitCode = 2;
  }
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.stderr.write(`${usage()}\n`);
  process.exitCode = 1;
});
