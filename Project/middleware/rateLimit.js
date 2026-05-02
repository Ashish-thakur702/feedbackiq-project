function currentWindow(windowMs) {
  return Math.floor(Date.now() / windowMs);
}

function keyByIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function keyByPrincipal(req) {
  return req.auth?.sub
    || String(req.get("x-api-key") || "").trim()
    || keyByIp(req);
}

function createRateLimiter(options = {}) {
  const {
    windowMs = 60_000,
    max = 100,
    keyGenerator = keyByIp,
    keyPrefix = "rate-limit",
    message = "Too many requests. Please slow down."
  } = options;

  const store = new Map();

  return (req, res, next) => {
    const key = `${keyPrefix}:${keyGenerator(req)}`;
    const windowId = currentWindow(windowMs);
    const resetTimeMs = (windowId + 1) * windowMs;
    const bucket = store.get(key);

    if (!bucket || bucket.windowId !== windowId) {
      store.set(key, { windowId, count: 1 });
    } else {
      bucket.count += 1;
    }

    const current = store.get(key);
    const remaining = Math.max(0, max - current.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((resetTimeMs - Date.now()) / 1000));

    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(remaining));
    res.setHeader("X-RateLimit-Reset", String(Math.ceil(resetTimeMs / 1000)));

    if (current.count > max) {
      res.setHeader("Retry-After", String(retryAfterSeconds));
      return res.status(429).json({
        success: false,
        message,
        data: {
          requestId: req.requestId || "",
          retryAfterSeconds
        }
      });
    }

    next();
  };
}

module.exports = {
  createRateLimiter,
  keyByIp,
  keyByPrincipal
};
