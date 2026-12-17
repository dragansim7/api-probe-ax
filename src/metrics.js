function percentile(sortedValues, fraction) {
  if (sortedValues.length === 0) {
    return null;
  }
  return sortedValues[Math.max(0, Math.ceil(sortedValues.length * fraction) - 1)];
}

export function summarizeExperiment(
  experiment,
  observations,
  startedAt,
  finishedAt,
  sessionStats,
  wallStartedAt,
  expectedRequests,
) {
  const latencies = observations
    .map(({ latencyMs }) => latencyMs)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const completed = observations.filter(({ status }) => Number.isInteger(status));
  const succeeded = completed.filter(({ status }) => status >= 200 && status < 300).length;
  const statusCounts = {};
  const signalCounts = {};
  for (const observation of observations) {
    if (Number.isInteger(observation.status)) {
      statusCounts[observation.status] = (statusCounts[observation.status] ?? 0) + 1;
    }
    for (const reason of observation.signals ?? []) {
      signalCounts[reason] = (signalCounts[reason] ?? 0) + 1;
    }
  }

  const mean = latencies.length
    ? latencies.reduce((total, value) => total + value, 0) / latencies.length
    : null;
  const variance = mean === null
    ? null
    : latencies.reduce((total, value) => total + ((value - mean) ** 2), 0) / latencies.length;
  const durationMs = Math.max(0, finishedAt - startedAt);
  const hasProtectionSignal = Object.keys(signalCounts).length > 0;
  const successRate = observations.length ? succeeded / observations.length : 0;
  const p95Ms = percentile(latencies, 0.95);
  const coefficientOfVariation = variance === null || mean === 0 ? null : Math.sqrt(variance) / mean;
  const abortedRequests = observations.filter(({ error }) => error === "aborted").length;
  const completeRun = observations.length === expectedRequests && abortedRequests === 0;
  const score = hasProtectionSignal || !completeRun || p95Ms === null
    ? null
    : Number((
      successRate * 100
      - Math.min(p95Ms / 100, 50)
      - Math.min((coefficientOfVariation ?? 0) * 10, 25)
    ).toFixed(3));

  return {
    experimentId: experiment.id,
    workers: experiment.workers,
    delayMs: experiment.delayMs,
    jitterMs: experiment.jitterMs,
    connectionReuse: experiment.connectionReuse,
    requestsPerEndpoint: experiment.requestsPerEndpoint,
    retryPolicy: experiment.retry,
    authModes: experiment.authModes,
    startedAt: wallStartedAt,
    durationMs,
    logicalRequests: observations.length,
    requestsAttempted: observations.reduce((total, { attempts }) => total + attempts, 0),
    completedRequests: completed.length,
    networkErrors: observations.filter(({ error }) => error && error !== "aborted").length,
    abortedRequests,
    statusCounts,
    successRate,
    latencyMs: {
      p50: percentile(latencies, 0.5),
      p95: p95Ms,
      p99: percentile(latencies, 0.99),
      mean,
      variance,
    },
    coefficientOfVariation,
    throughputRps: durationMs > 0
      ? Number((observations.filter(({ error }) => error !== "aborted").length / (durationMs / 1_000)).toFixed(3))
      : 0,
    sessionLifetimes: sessionStats,
    signalCounts,
    wafObservations: observations.filter(({ wafObserved }) => wafObserved).length,
    eligibleForRecommendation: !hasProtectionSignal && completeRun && p95Ms !== null,
    score,
  };
}

export function rankExperiments(summaries) {
  return summaries
    .filter(({ eligibleForRecommendation }) => eligibleForRecommendation)
    .sort((a, b) => b.score - a.score || a.latencyMs.p95 - b.latencyMs.p95)
    .map((summary, index) => ({ rank: index + 1, ...summary }));
}
