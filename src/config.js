const MAX_ENDPOINTS = 10;
const MAX_EXPERIMENTS = 10;
const MAX_WORKERS = 4;
const MAX_TOTAL_REQUESTS = 500;
const MAX_DURATION_MS = 120_000;
const MIN_DELAY_MS = 500;
const MAX_DELAY_MS = 60_000;
const MAX_JITTER_MS = 10_000;
const MAX_NETWORK_RETRIES = 1;
const MIN_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 5_000;
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST"]);
const BLOCKED_HEADERS = new Set([
  "authorization",
  "connection",
  "cookie",
  "content-length",
  "host",
  "proxy-authorization",
  "proxy-connection",
  "transfer-encoding",
]);

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateId(value, label) {
  assert(typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value), `${label} must be a short alphanumeric identifier`);
}

function validateEnvName(value, label) {
  assert(typeof value === "string" && /^[A-Z_][A-Z0-9_]*$/.test(value), `${label} must name an environment variable`);
}

function validateHeaders(headers, label) {
  assert(isRecord(headers), `${label} must be an object`);
  assert(Object.keys(headers).length <= 20, `${label} may contain at most 20 headers`);

  const validated = {};
  for (const [name, value] of Object.entries(headers)) {
    assert(typeof value === "string", `${label}.${name} must be a string`);
    assert(!BLOCKED_HEADERS.has(name.toLowerCase()), `${label}.${name} is managed by the runner`);
    try {
      const singleHeader = new Headers([[name, value]]);
      validated[singleHeader.keys().next().value] = singleHeader.get(name);
    } catch {
      throw new Error(`${label}.${name} is not a valid HTTP header`);
    }
  }
  return validated;
}

function validateAuth(auth, endpointId) {
  assert(isRecord(auth), `Endpoint ${endpointId} must define an auth object`);
  switch (auth.type) {
    case "none":
      return { type: "none" };
    case "bearer":
      validateEnvName(auth.tokenEnv, `Endpoint ${endpointId} auth.tokenEnv`);
      return { type: "bearer", tokenEnv: auth.tokenEnv };
    case "basic":
      validateEnvName(auth.usernameEnv, `Endpoint ${endpointId} auth.usernameEnv`);
      validateEnvName(auth.passwordEnv, `Endpoint ${endpointId} auth.passwordEnv`);
      return { type: "basic", usernameEnv: auth.usernameEnv, passwordEnv: auth.passwordEnv };
    case "cookie":
      validateEnvName(auth.cookieEnv, `Endpoint ${endpointId} auth.cookieEnv`);
      return { type: "cookie", cookieEnv: auth.cookieEnv };
    case "header":
      assert(typeof auth.name === "string", `Endpoint ${endpointId} auth.name must be a string`);
      validateHeaders({ [auth.name]: "validation" }, `Endpoint ${endpointId} auth`);
      validateEnvName(auth.valueEnv, `Endpoint ${endpointId} auth.valueEnv`);
      return { type: "header", name: auth.name, valueEnv: auth.valueEnv };
    default:
      throw new Error(`Endpoint ${endpointId} auth.type must be none, bearer, basic, cookie, or header`);
  }
}

function validateOrigin(value, label) {
  assert(typeof value === "string", `${label} must be a URL origin`);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${label} must be a valid URL origin`);
  }
  const localHttp = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  assert(url.protocol === "https:" || localHttp, `${label} must use HTTPS (HTTP is allowed only for localhost)`);
  assert(url.origin === value && url.username === "" && url.password === "", `${label} must contain only an origin`);
  return url.origin;
}

function validateEndpoint(endpoint, allowedOrigins, index) {
  assert(isRecord(endpoint), `endpoints[${index}] must be an object`);
  validateId(endpoint.id, `endpoints[${index}].id`);
  assert(typeof endpoint.url === "string", `Endpoint ${endpoint.id} url must be a URL`);

  let url;
  try {
    url = new URL(endpoint.url);
  } catch {
    throw new Error(`Endpoint ${endpoint.id} url must be a valid absolute URL`);
  }
  assert(url.username === "" && url.password === "", `Endpoint ${endpoint.id} url must not contain credentials`);
  assert(allowedOrigins.includes(url.origin), `Endpoint ${endpoint.id} origin is not in allowedOrigins`);
  assert(ALLOWED_METHODS.has(endpoint.method), `Endpoint ${endpoint.id} method must be GET, HEAD, or POST`);

  if (endpoint.bodyEnv !== undefined) {
    assert(endpoint.method === "POST", `Endpoint ${endpoint.id} bodyEnv is only supported for POST`);
    validateEnvName(endpoint.bodyEnv, `Endpoint ${endpoint.id} bodyEnv`);
  }

  return {
    id: endpoint.id,
    url: url.href,
    method: endpoint.method,
    auth: validateAuth(endpoint.auth, endpoint.id),
    headers: validateHeaders(endpoint.headers ?? {}, `Endpoint ${endpoint.id} headers`),
    ...(endpoint.bodyEnv ? { bodyEnv: endpoint.bodyEnv } : {}),
  };
}
function validateExperiment(experiment, endpoints, index) {
  assert(isRecord(experiment), `experiments[${index}] must be an object`);
  validateId(experiment.id, `experiments[${index}].id`);
  assert(Number.isInteger(experiment.workers) && experiment.workers >= 1 && experiment.workers <= MAX_WORKERS,
    `Experiment ${experiment.id} workers must be between 1 and ${MAX_WORKERS}`);
  assert(Number.isInteger(experiment.requestsPerEndpoint) && experiment.requestsPerEndpoint >= 1 && experiment.requestsPerEndpoint <= 100,
    `Experiment ${experiment.id} requestsPerEndpoint must be between 1 and 100`);
  if (endpoints.some(({ method }) => method === "POST")) {
    assert(experiment.requestsPerEndpoint <= 10,
      `Experiment ${experiment.id} requestsPerEndpoint must not exceed 10 when POST endpoints are configured`);
  }
  assert(Number.isInteger(experiment.delayMs) && experiment.delayMs >= MIN_DELAY_MS && experiment.delayMs <= MAX_DELAY_MS,
    `Experiment ${experiment.id} delayMs must be between ${MIN_DELAY_MS} and ${MAX_DELAY_MS}`);
  const jitterMs = experiment.jitterMs ?? 0;
  assert(Number.isInteger(jitterMs) && jitterMs >= 0 && jitterMs <= MAX_JITTER_MS,
    `Experiment ${experiment.id} jitterMs must be between 0 and ${MAX_JITTER_MS}`);
  assert(jitterMs <= experiment.delayMs, `Experiment ${experiment.id} jitterMs cannot exceed delayMs`);
  assert(typeof experiment.connectionReuse === "boolean", `Experiment ${experiment.id} connectionReuse must be a boolean`);

  const retry = experiment.retry ?? {};
  assert(isRecord(retry), `Experiment ${experiment.id} retry must be an object`);
  const maxNetworkRetries = retry.maxNetworkRetries ?? 0;
  assert(Number.isInteger(maxNetworkRetries) && maxNetworkRetries >= 0 && maxNetworkRetries <= MAX_NETWORK_RETRIES,
    `Experiment ${experiment.id} maxNetworkRetries must be 0 or 1`);
  const backoffMs = retry.backoffMs ?? 1_000;
  assert(Number.isInteger(backoffMs) && backoffMs >= MIN_BACKOFF_MS && backoffMs <= MAX_BACKOFF_MS,
    `Experiment ${experiment.id} backoffMs must be between ${MIN_BACKOFF_MS} and ${MAX_BACKOFF_MS}`);

  const authOverrides = experiment.authOverrides ?? {};
  assert(isRecord(authOverrides), `Experiment ${experiment.id} authOverrides must be an object`);
  const endpointIds = new Set(endpoints.map(({ id }) => id));
  const normalizedAuthOverrides = {};
  for (const [endpointId, auth] of Object.entries(authOverrides)) {
    assert(endpointIds.has(endpointId), `Experiment ${experiment.id} authOverrides references unknown endpoint ${endpointId}`);
    normalizedAuthOverrides[endpointId] = validateAuth(auth, `${experiment.id}.${endpointId}`);
  }
  const authModes = Object.fromEntries(endpoints.map((endpoint) => [
    endpoint.id,
    (normalizedAuthOverrides[endpoint.id] ?? endpoint.auth).type,
  ]));

  return {
    id: experiment.id,
    workers: experiment.workers,
    requestsPerEndpoint: experiment.requestsPerEndpoint,
    delayMs: experiment.delayMs,
    jitterMs,
    connectionReuse: experiment.connectionReuse,
    headers: validateHeaders(experiment.headers ?? {}, `Experiment ${experiment.id} headers`),
    retry: { maxNetworkRetries, backoffMs },
    authOverrides: normalizedAuthOverrides,
    authModes,
    plannedRequests: experiment.requestsPerEndpoint * endpoints.length * (maxNetworkRetries + 1),
  };
}

export function validateConfig(input) {
  assert(isRecord(input), "Configuration must be a JSON object");
  assert(Array.isArray(input.allowedOrigins) && input.allowedOrigins.length >= 1 && input.allowedOrigins.length <= MAX_ENDPOINTS,
    `allowedOrigins must contain 1-${MAX_ENDPOINTS} origins`);
  const allowedOrigins = input.allowedOrigins.map((origin, index) => validateOrigin(origin, `allowedOrigins[${index}]`));
  assert(new Set(allowedOrigins).size === allowedOrigins.length, "allowedOrigins must not contain duplicates");
  assert(Array.isArray(input.endpoints) && input.endpoints.length >= 1 && input.endpoints.length <= MAX_ENDPOINTS,
    `endpoints must contain 1-${MAX_ENDPOINTS} endpoints`);
  const endpoints = input.endpoints.map((endpoint, index) => validateEndpoint(endpoint, allowedOrigins, index));
  assert(new Set(endpoints.map(({ id }) => id)).size === endpoints.length, "Endpoint IDs must be unique");
  assert(Array.isArray(input.experiments) && input.experiments.length >= 1 && input.experiments.length <= MAX_EXPERIMENTS,
    `experiments must contain 1-${MAX_EXPERIMENTS} experiments`);
  const experiments = input.experiments.map((experiment, index) => validateExperiment(experiment, endpoints, index));
  assert(new Set(experiments.map(({ id }) => id)).size === experiments.length, "Experiment IDs must be unique");

  const budget = input.budget ?? {};
  assert(isRecord(budget), "budget must be an object");
  const maxTotalRequests = budget.maxTotalRequests ?? 100;
  assert(Number.isInteger(maxTotalRequests) && maxTotalRequests >= 1 && maxTotalRequests <= MAX_TOTAL_REQUESTS,
    `budget.maxTotalRequests must be between 1 and ${MAX_TOTAL_REQUESTS}`);
  const maxDurationMs = budget.maxDurationMs ?? 60_000;
  assert(Number.isInteger(maxDurationMs) && maxDurationMs >= 1_000 && maxDurationMs <= MAX_DURATION_MS,
    `budget.maxDurationMs must be between 1000 and ${MAX_DURATION_MS}`);
  const plannedRequests = experiments.reduce((total, experiment) => total + experiment.plannedRequests, 0);
  assert(plannedRequests <= maxTotalRequests, `Planned requests including retries (${plannedRequests}) exceed budget.maxTotalRequests (${maxTotalRequests})`);

  const output = input.output ?? {};
  assert(isRecord(output), "output must be an object");
  const resultsFile = output.resultsFile ?? "./results/runs.jsonl";
  const recommendationFile = output.recommendationFile ?? "./results/recommendation.json";
  assert(typeof resultsFile === "string" && resultsFile.length > 0, "output.resultsFile must be a non-empty path");
  assert(typeof recommendationFile === "string" && recommendationFile.length > 0, "output.recommendationFile must be a non-empty path");

  return {
    allowedOrigins,
    endpoints,
    experiments,
    budget: { maxTotalRequests, maxDurationMs },
    output: { resultsFile, recommendationFile },
    plannedRequests,
  };
}
