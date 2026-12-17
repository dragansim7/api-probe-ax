import test from "node:test";
import assert from "node:assert/strict";
import { validateConfig } from "../src/config.js";

const validConfig = {
  allowedOrigins: ["https://api.example.test"],
  endpoints: [{
    id: "status",
    url: "https://api.example.test/v1/status",
    method: "GET",
    auth: { type: "none" },
  }],
  experiments: [{
    id: "steady",
    workers: 1,
    requestsPerEndpoint: 2,
    delayMs: 500,
    connectionReuse: true,
  }],
};

test("accepts an explicit endpoint and conservative experiment", () => {
  const config = validateConfig(validConfig);
  assert.equal(config.plannedRequests, 2);
  assert.equal(config.budget.maxTotalRequests, 100);
});

test("rejects endpoints outside the explicit origin allowlist", () => {
  assert.throws(() => validateConfig({
    ...validConfig,
    endpoints: [{ ...validConfig.endpoints[0], url: "https://elsewhere.example/v1/status" }],
  }), /not in allowedOrigins/);
});

test("rejects unsafe concurrency and an undersized delay", () => {
  assert.throws(() => validateConfig({
    ...validConfig,
    experiments: [{ ...validConfig.experiments[0], workers: 5 }],
  }), /workers must be between/);
  assert.throws(() => validateConfig({
    ...validConfig,
    experiments: [{ ...validConfig.experiments[0], delayMs: 100 }],
  }), /delayMs must be between/);
});

test("rejects plans whose retry-inclusive request count exceeds the budget", () => {
  assert.throws(() => validateConfig({
    ...validConfig,
    experiments: [{ ...validConfig.experiments[0], requestsPerEndpoint: 3, retry: { maxNetworkRetries: 1 } }],
    budget: { maxTotalRequests: 5 },
  }), /Planned requests including retries/);
});

test("validates per-experiment auth-mode overrides", () => {
  const config = validateConfig({
    ...validConfig,
    experiments: [{
      ...validConfig.experiments[0],
      authOverrides: { status: { type: "cookie", cookieEnv: "API_TEST_COOKIE" } },
    }],
  });
  assert.equal(config.experiments[0].authModes.status, "cookie");
  assert.throws(() => validateConfig({
    ...validConfig,
    experiments: [{
      ...validConfig.experiments[0],
      authOverrides: { missing: { type: "none" } },
    }],
  }), /unknown endpoint/);
});

test("rejects insecure non-local origins and destructive methods", () => {
  assert.throws(() => validateConfig({
    ...validConfig,
    allowedOrigins: ["http://api.example.test"],
  }), /must use HTTPS/);
  assert.throws(() => validateConfig({
    ...validConfig,
    endpoints: [{ ...validConfig.endpoints[0], method: "DELETE" }],
  }), /must be GET, HEAD, or POST/);
});

test("caps the number of repeated POST requests per endpoint", () => {
  assert.throws(() => validateConfig({
    ...validConfig,
    endpoints: [{
      ...validConfig.endpoints[0],
      method: "POST",
    }],
    experiments: [{
      ...validConfig.experiments[0],
      requestsPerEndpoint: 11,
    }],
    budget: { maxTotalRequests: 20 },
  }), /must not exceed 10 when POST endpoints/);
});
