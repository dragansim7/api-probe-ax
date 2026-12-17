const CAPTCHA_MARKERS = [
  "captcha",
  "hcaptcha",
  "recaptcha",
  "g-recaptcha",
  "turnstile",
  "cf-chl-",
];

const CHALLENGE_MARKERS = [
  "checking your browser",
  "verify you are human",
  "security check",
  "just a moment",
  "challenge-platform",
  "access denied",
];

export function detectSignals(status, headers, body) {
  const normalizedBody = body.toLowerCase();
  const server = (headers.get("server") ?? "").toLowerCase();
  const wafHeaders = ["cf-ray", "x-amz-cf-id", "x-sucuri-id", "x-iinfo", "x-akamai-transformed"];
  const wafObserved = wafHeaders.some((name) => headers.has(name))
    || /cloudflare|akamai|imperva|sucuri/.test(server);
  const captcha = CAPTCHA_MARKERS.some((marker) => normalizedBody.includes(marker));
  const challenge = headers.has("cf-mitigated")
    || CHALLENGE_MARKERS.some((marker) => normalizedBody.includes(marker));

  const reasons = [];
  if (status === 401) reasons.push("authentication_failure");
  if (status === 403) reasons.push("forbidden");
  if (status === 429) reasons.push("rate_limited");
  if (status >= 500) reasons.push(status === 503 ? "service_unavailable" : "server_error");
  if (headers.has("retry-after")) reasons.push("retry_after");
  if (captcha) reasons.push("captcha");
  if (challenge) reasons.push("challenge");

  return {
    captcha,
    challenge,
    reasons,
    shouldStop: reasons.length > 0,
    wafObserved,
  };
}

export function parseRetryAfter(value, now = Date.now()) {
  if (!value) {
    return null;
  }
  const seconds = Number(value);
  const delayMs = Number.isFinite(seconds)
    ? seconds * 1_000
    : Date.parse(value) - now;
  if (!Number.isFinite(delayMs) || delayMs < 0) {
    return null;
  }
  return Math.min(Math.ceil(delayMs), 300_000);
}
