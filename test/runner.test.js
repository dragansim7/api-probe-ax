import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { validateConfig } from "../src/config.js";
import { runBenchmark } from "../src/runner.js";

async function withServer(handler, callback) {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  try {
    await callback(`http://localhost:${port}`);
  } finally {
    server.close();
    await once(server, "close");
  }
}

function configFor(origin, overrides = {}) {
  return validateConfig({
    allowedOrigins: [origin],
    endpoints: [{
      id: "probe",
      url: `${origin}/status`,
      method: "GET",
      auth: { type: "none" },
    }],
    experiments: [{
      id: "steady",
      workers: 2,
      requestsPerEndpoint: 3,
      delayMs: 500,
      connectionReuse: true,
    }],
    budget: { maxTotalRequests: 10, maxDurationMs: 10_000 },
    ...overrides,
  });
}

test("runs bounded requests and returns latency and throughput metrics", async () => {
  await withServer((request, response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end('{"ok":true}');
  }, async (origin) => {
    const result = await runBenchmark(configFor(origin));
    assert.equal(result.stopped, false);
    assert.equal(result.attemptedRequests, 3);
    assert.equal(result.experiments[0].statusCounts[200], 3);
    assert.equal(result.experiments[0].eligibleForRecommendation, true);
    assert.equal(result.recommendation.experimentId, "steady");
    assert.equal(result.recommendation.profile.workers, 2);
    assert.ok(result.experiments[0].latencyMs.p95 >= 0);
  });
});

test("stops the entire benchmark after a rate-limit response", async () => {
  let requests = 0;
  await withServer((request, response) => {
    requests += 1;
    response.writeHead(429, { "retry-after": "5" });
    response.end("too many requests");
  }, async (origin) => {
    const config = configFor(origin, {
      experiments: [
        { id: "first", workers: 1, requestsPerEndpoint: 3, delayMs: 500, connectionReuse: true },
        { id: "second", workers: 1, requestsPerEndpoint: 3, delayMs: 500, connectionReuse: true },
      ],
      budget: { maxTotalRequests: 10, maxDurationMs: 10_000 },
    });
    const result = await runBenchmark(config);
    assert.equal(result.stopped, true);
    assert.equal(result.protectionTriggered, true);
    assert.equal(result.attemptedRequests, 1);
    assert.equal(result.experiments.length, 1);
    assert.equal(result.recommendation.eligible, false);
    assert.equal(requests, 1);
    assert.equal(result.stopReason.retryAfterMs, 5_000);
  });
});

test("keeps cookie state in memory for an endpoint and can request a fresh connection", async () => {
  const seenCookies = [];
  let connectionHeader;
  await withServer((request, response) => {
    seenCookies.push(request.headers.cookie ?? "");
    connectionHeader = request.headers.connection;
    response.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "session=clean; Path=/; HttpOnly",
    });
    response.end("{}");
  }, async (origin) => {
    const config = configFor(origin, {
      endpoints: [{
        id: "probe",
        url: `${origin}/status`,
        method: "GET",
        auth: { type: "cookie", cookieEnv: "API_TEST_COOKIE" },
      }],
      experiments: [{
        id: "fresh-connection",
        workers: 1,
        requestsPerEndpoint: 2,
        delayMs: 500,
        connectionReuse: false,
      }],
    });
    await runBenchmark(config, { env: { API_TEST_COOKIE: "seed=ok" } });
    assert.match(seenCookies[0], /seed=ok/);
    assert.match(seenCookies[1], /session=clean/);
    assert.equal(connectionHeader, "close");
  });
});

test("applies an experiment auth override without exposing credentials in metrics", async () => {
  let authorization;
  await withServer((request, response) => {
    authorization = request.headers.authorization;
    response.writeHead(200);
    response.end("ok");
  }, async (origin) => {
    const config = configFor(origin, {
      experiments: [{
        id: "bearer-override",
        workers: 1,
        requestsPerEndpoint: 1,
        delayMs: 500,
        connectionReuse: true,
        authOverrides: { probe: { type: "bearer", tokenEnv: "API_TEST_TOKEN" } },
      }],
    });
    const result = await runBenchmark(config, { env: { API_TEST_TOKEN: "test-secret" } });
    assert.equal(authorization, "Bearer test-secret");
    assert.equal(result.experiments[0].authModes.probe, "bearer");
    assert.equal(JSON.stringify(result).includes("test-secret"), false);
  });
});

test("duration limit interrupts a worker delay and prevents a partial recommendation", async () => {
  let requests = 0;
  await withServer((request, response) => {
    requests += 1;
    response.writeHead(200);
    response.end("ok");
  }, async (origin) => {
    const config = configFor(origin, {
      experiments: [{
        id: "long-delay",
        workers: 1,
        requestsPerEndpoint: 2,
        delayMs: 60_000,
        connectionReuse: true,
      }],
      budget: { maxTotalRequests: 2, maxDurationMs: 1_000 },
    });
    const result = await runBenchmark(config);
    assert.equal(requests, 1);
    assert.equal(result.stopped, true);
    assert.equal(result.stopReason.reason, "duration_budget_exhausted");
    assert.equal(result.recommendation.eligible, false);
  });
});
