import test from "node:test";
import assert from "node:assert/strict";
import { detectSignals, parseRetryAfter } from "../src/signals.js";

test("marks 429 as a stop signal and reports WAF metadata separately", () => {
  const signals = detectSignals(429, new Headers({ "cf-ray": "example" }), "");
  assert.equal(signals.shouldStop, true);
  assert.deepEqual(signals.reasons, ["rate_limited"]);
  assert.equal(signals.wafObserved, true);
});

test("detects challenge and captcha indicators in bounded body text", () => {
  const challenge = detectSignals(200, new Headers(), "Just a moment, verify you are human");
  assert.equal(challenge.challenge, true);
  assert.equal(challenge.shouldStop, true);
  const captcha = detectSignals(200, new Headers(), "hCaptcha form");
  assert.equal(captcha.captcha, true);
  assert.equal(captcha.shouldStop, true);
});

test("parses numeric and date Retry-After values with a five-minute cap", () => {
  assert.equal(parseRetryAfter("2", 0), 2_000);
  assert.equal(parseRetryAfter("999", 0), 300_000);
  assert.equal(parseRetryAfter("invalid", 0), null);
});

test("treats Retry-After and server errors as stop signals", () => {
  const retryAfter = detectSignals(200, new Headers({ "retry-after": "10" }), "ok");
  assert.deepEqual(retryAfter.reasons, ["retry_after"]);
  assert.equal(retryAfter.shouldStop, true);
  const serverError = detectSignals(502, new Headers(), "upstream error");
  assert.deepEqual(serverError.reasons, ["server_error"]);
  assert.equal(serverError.shouldStop, true);
});
