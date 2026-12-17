import test from "node:test";
import assert from "node:assert/strict";
import { buildAuthHeaders, getRequiredEnvironmentVariables } from "../src/auth.js";
import { validateConfig } from "../src/config.js";

test("encodes Basic credentials consistently across Node and WebView runtimes", () => {
  const endpoint = {
    id: "basic",
    auth: { type: "basic", usernameEnv: "API_USER", passwordEnv: "API_PASSWORD" },
  };
  const headers = buildAuthHeaders(endpoint, null, { API_USER: "user", API_PASSWORD: "päss" });
  assert.equal(headers.authorization, `Basic ${Buffer.from("user:päss").toString("base64")}`);
});

test("lists required credentials for endpoint and experiment auth modes", () => {
  const config = validateConfig({
    allowedOrigins: ["https://api.example.test"],
    endpoints: [{
      id: "login",
      url: "https://api.example.test/login",
      method: "POST",
      bodyEnv: "LOGIN_BODY",
      auth: { type: "basic", usernameEnv: "API_USER", passwordEnv: "API_PASSWORD" },
    }],
    experiments: [{
      id: "cookie-session",
      workers: 1,
      requestsPerEndpoint: 1,
      delayMs: 500,
      connectionReuse: true,
      authOverrides: { login: { type: "cookie", cookieEnv: "API_COOKIE" } },
    }],
  });
  assert.deepEqual(getRequiredEnvironmentVariables(config), ["API_COOKIE", "LOGIN_BODY"]);
});
