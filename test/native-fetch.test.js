import test from "node:test";
import assert from "node:assert/strict";
import { createNativeFetch } from "../android-app/www/native-fetch.js";

test("native adapter preserves request settings and returns a Fetch Response", async () => {
  let options;
  const fetch = createNativeFetch({
    async request(requestOptions) {
      options = requestOptions;
      return {
        status: 201,
        headers: { "content-type": "text/plain", "set-cookie": ["session=clean; Path=/"] },
        data: "created",
      };
    },
  }, 1_234);

  const response = await fetch("https://api.example.test/v1/item", {
    method: "POST",
    headers: { authorization: "Bearer test", "content-type": "text/plain" },
    body: "payload",
  });
  assert.equal(options.connectTimeout, 1_234);
  assert.equal(options.readTimeout, 1_234);
  assert.equal(options.disableRedirects, true);
  assert.equal(options.data, "payload");
  assert.equal(options.headers.authorization, "Bearer test");
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("set-cookie"), "session=clean; Path=/");
  assert.equal(await response.text(), "created");
});

test("native adapter rejects an aborted request to stop scheduling", async () => {
  const controller = new AbortController();
  const fetch = createNativeFetch({ request: () => new Promise(() => {}) });
  const request = fetch("https://api.example.test/v1/status", { signal: controller.signal });
  controller.abort();
  await assert.rejects(request, { name: "AbortError" });
});
