function createRequestLogger(logger) {
  return (req, res, next) => {
    const startedAt = Date.now();

    req.log = logger.child({ requestId: req.requestId });
    req.log.info("request.received", {
      method: req.method,
      path: req.originalUrl,
      ip: req.ip,
      userAgent: req.get("user-agent") || ""
    });

    res.on("finish", () => {
      const durationMs = Date.now() - startedAt;
      req.log.info("request.completed", {
        method: req.method,
        path: req.originalUrl,
        statusCode: res.statusCode,
        durationMs,
        ip: req.ip,
        principalId: req.auth?.sub || "",
        principalRole: req.auth?.role || ""
      });
    });

    next();
  };
}

module.exports = { createRequestLogger };
