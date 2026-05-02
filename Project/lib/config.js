function parseNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBoolean(value, fallback = false) {
  if (value === undefined) return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return fallback;
}

const config = {
  serviceName: process.env.SERVICE_NAME || "feedbackiq-api",
  nodeEnv: process.env.NODE_ENV || "development",
  port: parseNumber(process.env.PORT, 3000),
  requestTimeoutMs: parseNumber(process.env.REQUEST_TIMEOUT_MS, 15_000),
  datasetCacheTtlMs: parseNumber(process.env.DATASET_CACHE_TTL_MS, 2_500),
  passwordRounds: parseNumber(process.env.PASSWORD_ROUNDS, 10),
  trustProxy: parseBoolean(process.env.TRUST_PROXY, false),
  logLevel: process.env.LOG_LEVEL || "info",
  rateLimitWindowMs: parseNumber(process.env.RATE_LIMIT_WINDOW_MS, 60_000),
  rateLimitMax: parseNumber(process.env.RATE_LIMIT_MAX, 240),
  authRateLimitWindowMs: parseNumber(process.env.AUTH_RATE_LIMIT_WINDOW_MS, 60_000),
  authRateLimitMax: parseNumber(process.env.AUTH_RATE_LIMIT_MAX, 20),
  principalRateLimitWindowMs: parseNumber(process.env.PRINCIPAL_RATE_LIMIT_WINDOW_MS, 60_000),
  principalRateLimitMax: parseNumber(process.env.PRINCIPAL_RATE_LIMIT_MAX, 180)
};

module.exports = { config };
