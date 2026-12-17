import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("CLI persists aggregate results and recommendation without response bodies", async () => {
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("private response body");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const directory = await mkdtemp(join(tmpdir(), "api-probe-ax-"));

  try {
    const config = {
      allowedOrigins: [`http://localhost:${port}`],
      endpoints: [{
        id: "local",
        url: `http://localhost:${port}/status`,
        method: "GET",
        auth: { type: "none" },
      }],
      experiments: [{
        id: "one-request",
        workers: 1,
        requestsPerEndpoint: 1,
        delayMs: 500,
        connectionReuse: true,
      }],
      budget: { maxTotalRequests: 1, maxDurationMs: 10_000 },
      output: {
        resultsFile: "./results/runs.jsonl",
        recommendationFile: "./results/recommendation.json",
      },
    };
    const configPath = join(directory, "config.json");
    await writeFile(configPath, JSON.stringify(config));
    const child = spawn(process.execPath, ["src/cli.js", configPath], {
      cwd: new URL("..", import.meta.url),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const [exitCode] = await once(child, "close");

    assert.equal(exitCode, 0, stderr);
    assert.equal(JSON.parse(stdout).recommendation.eligible, true);
    const storedRun = await readFile(join(directory, "results/runs.jsonl"), "utf8");
    const recommendation = JSON.parse(await readFile(join(directory, "results/recommendation.json"), "utf8"));
    assert.equal(storedRun.includes("private response body"), false);
    assert.equal(recommendation.eligible, true);
  } finally {
    server.close();
    await once(server, "close");
    await rm(directory, { recursive: true, force: true });
  }
});
