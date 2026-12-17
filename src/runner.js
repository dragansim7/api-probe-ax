import {
  buildAuthHeaders,
  createCookieJar,
  getSetCookieHeaders,
  validateCredentials,
} from "./auth.js";
import { rankExperiments, summarizeExperiment } from "./metrics.js";
import { detectSignals, parseRetryAfter } from "./signals.js";

const MAX_RESPONSE_BYTES = 64 * 1024;
const defaultEnvironment = () => globalThis.process?.env ?? {};

function sleep(ms, signal) {
  return new Promise((resolve) => {
    let timer;
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
  });
}

async function readSnippet(response) {
  if (!response.body) {
    return "";
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytesRead = 0;
  try {
    while (bytesRead < MAX_RESPONSE_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = MAX_RESPONSE_BYTES - bytesRead;
      const chunk = value.subarray(0, remaining);
      chunks.push(chunk);
      bytesRead += chunk.byteLength;
      if (chunk.byteLength < value.byteLength) {
        await reader.cancel();
        break;
      }
    }
    if (bytesRead >= MAX_RESPONSE_BYTES) {
      await reader.cancel();
    }
  } finally {
    reader.releaseLock();
  }
  const combined = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(combined);
}

function makeSession(endpoint, env) {
  return {
    cookieJar: endpoint.auth.type === "cookie" ? createCookieJar(env[endpoint.auth.cookieEnv], endpoint.url) : null,
    startedAt: performance.now(),
    lastActivityAt: performance.now(),
    firstSignalAt: null,
  };
}

function makeRequestHeaders(endpoint, experiment, session, env) {
  const headers = new Headers(endpoint.headers);
  for (const [name, value] of Object.entries(experiment.headers)) {
    headers.set(name, value);
  }
  for (const [name, value] of Object.entries(buildAuthHeaders(endpoint, session.cookieJar, env))) {
    headers.set(name, value);
  }
  if (!experiment.connectionReuse) {
    headers.set("connection", "close");
  }
  return headers;
}

function makeObservation(fields) {
  return {
    latencyMs: null,
    status: null,
    error: null,
    attempts: 0,
    signals: [],
    wafObserved: false,
    ...fields,
  };
}

async function performRequest(endpoint, experiment, session, controller, env, fetchImpl, beforeAttempt) {
  const url = new URL(endpoint.url);
  const headers = makeRequestHeaders(endpoint, experiment, session, env);
  const body = endpoint.bodyEnv ? env[endpoint.bodyEnv] : undefined;
  const canRetry = ["GET", "HEAD"].includes(endpoint.method);
  let attempt = 0;
  let attempts = 0;
  const requestStartedAt = performance.now();

  while (true) {
    if (controller.signal.aborted || !beforeAttempt()) {
      return makeObservation({
        latencyMs: performance.now() - requestStartedAt,
        error: "aborted",
        attempts,
      });
    }
    attempts += 1;
    try {
      const response = await fetchImpl(url, {
        method: endpoint.method,
        headers,
        body,
        redirect: "manual",
        signal: controller.signal,
      });
      const snippet = await readSnippet(response);
      const latencyMs = performance.now() - requestStartedAt;
      session.lastActivityAt = performance.now();
      if (session.cookieJar) {
        session.cookieJar.update(getSetCookieHeaders(response.headers));
      }
      const signals = detectSignals(response.status, response.headers, snippet);
      const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
      return makeObservation({
        latencyMs,
        status: response.status,
        signals: signals.reasons,
        wafObserved: signals.wafObserved,
        captcha: signals.captcha,
        challenge: signals.challenge,
        retryAfterMs,
        attempts,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        return makeObservation({
          latencyMs: performance.now() - requestStartedAt,
          error: "aborted",
          attempts,
        });
      }
      if (canRetry && attempt < experiment.retry.maxNetworkRetries) {
        attempt += 1;
        await sleep(experiment.retry.backoffMs * attempt, controller.signal);
        if (controller.signal.aborted) {
          return makeObservation({ error: "aborted", attempts });
        }
        continue;
      }
      return makeObservation({
        latencyMs: performance.now() - requestStartedAt,
        error: error?.name === "TypeError" ? "network_error" : "request_error",
        attempts,
      });
    }
  }
}

function getSessionStats(session, endpointId) {
  const endedAt = session.firstSignalAt ?? session.lastActivityAt;
  return {
    endpointId,
    lifetimeMs: Math.max(0, Math.round(endedAt - session.startedAt)),
    endedBySignal: session.firstSignalAt !== null,
  };
}

export async function runBenchmark(config, { env = defaultEnvironment(), fetchImpl = fetch } = {}) {
  const endpointVariants = config.experiments.flatMap((experiment) =>
    config.endpoints.map((endpoint) => ({
      ...endpoint,
      auth: experiment.authOverrides[endpoint.id] ?? endpoint.auth,
    })));
  validateCredentials(endpointVariants, env);
  const summaries = [];
  const startedAt = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("run_duration_limit")), config.budget.maxDurationMs);
  timer.unref?.();
  let stopReason = null;
  let totalAttempts = 0;

  try {
    for (const experiment of config.experiments) {
      if (stopReason || controller.signal.aborted) break;
      const observations = [];
      const sessions = new Map();
      const completedAtStart = performance.now();
      const wallStartedAt = new Date().toISOString();

      for (const configuredEndpoint of config.endpoints) {
        if (stopReason || controller.signal.aborted) break;
        const endpoint = {
          ...configuredEndpoint,
          auth: experiment.authOverrides[configuredEndpoint.id] ?? configuredEndpoint.auth,
        };
        const session = makeSession(endpoint, env);
        sessions.set(endpoint.id, session);
        let nextRequest = 0;

        const worker = async () => {
          while (nextRequest < experiment.requestsPerEndpoint && !stopReason && !controller.signal.aborted) {
            const requestIndex = nextRequest++;
            const observation = await performRequest(
              endpoint,
              experiment,
              session,
              controller,
              env,
              fetchImpl,
              () => {
                if (totalAttempts >= config.budget.maxTotalRequests) {
                  stopReason = { reason: "request_budget_exhausted" };
                  controller.abort();
                  return false;
                }
                totalAttempts += 1;
                return true;
              },
            );
            observations.push(observation);

            if (observation.signals.length > 0) {
              session.firstSignalAt ??= performance.now();
              stopReason = {
                reason: observation.signals[0],
                endpointId: endpoint.id,
                retryAfterMs: observation.retryAfterMs,
              };
              controller.abort();
              break;
            }
            if (observation.error === "aborted") break;
            if (requestIndex + 1 < experiment.requestsPerEndpoint) {
              const jitter = experiment.jitterMs
                ? Math.floor(Math.random() * (experiment.jitterMs + 1))
                : 0;
              await sleep(experiment.delayMs + jitter, controller.signal);
            }
          }
        };

        await Promise.all(Array.from({ length: experiment.workers }, () => worker()));
      }

      const finishedAt = performance.now();
      const sessionStats = [...sessions.entries()].map(([endpointId, session]) => getSessionStats(session, endpointId));
      const summary = summarizeExperiment(
        experiment,
        observations,
        completedAtStart,
        finishedAt,
        sessionStats,
        wallStartedAt,
        config.endpoints.length * experiment.requestsPerEndpoint,
      );
      summaries.push(summary);
      if (controller.signal.aborted && !stopReason) {
        stopReason = { reason: "duration_budget_exhausted" };
      }
    }
    if (controller.signal.aborted && !stopReason) {
      stopReason = { reason: "duration_budget_exhausted" };
    }
  } finally {
    clearTimeout(timer);
  }

  const endedAt = performance.now();
  const protectionReasons = new Set(["forbidden", "rate_limited", "retry_after", "captcha", "challenge"]);
  const protectionTriggered = summaries.some((summary) =>
    Object.keys(summary.signalCounts).some((reason) => protectionReasons.has(reason)));
  const ranked = rankExperiments(summaries);
  const recommendedExperiment = ranked.length
    ? config.experiments.find(({ id }) => id === ranked[0].experimentId)
    : null;
  return {
    runStartedAt: new Date(Date.now() - (endedAt - startedAt)).toISOString(),
    durationMs: Math.max(0, endedAt - startedAt),
    plannedRequests: config.plannedRequests,
    attemptedRequests: totalAttempts,
    stopped: Boolean(stopReason),
    stopReason,
    protectionTriggered,
    experiments: summaries,
    ranking: ranked.map(({ rank, experimentId, score, successRate, latencyMs, coefficientOfVariation }) => ({
      rank,
      experimentId,
      score,
      successRate,
      p50Ms: latencyMs.p50,
      p95Ms: latencyMs.p95,
      p99Ms: latencyMs.p99,
      coefficientOfVariation,
    })),
    recommendation: !stopReason && !protectionTriggered && recommendedExperiment
      ? {
        eligible: true,
        experimentId: ranked[0].experimentId,
        score: ranked[0].score,
        profile: {
          workers: recommendedExperiment.workers,
          delayMs: recommendedExperiment.delayMs,
          jitterMs: recommendedExperiment.jitterMs,
          connectionReuse: recommendedExperiment.connectionReuse,
          retry: recommendedExperiment.retry,
          authModes: recommendedExperiment.authModes,
        },
      }
      : { eligible: false, reason: protectionTriggered ? "protection_signal_observed" : "no_clean_experiment" },
  };
}
