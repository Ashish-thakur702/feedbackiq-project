const LEVELS = {
  debug: 20,
  info: 30,
  warn: 40,
  error: 50
};

function serializeError(error) {
  if (!error) return undefined;
  return {
    name: error.name,
    message: error.message,
    stack: error.stack
  };
}

function createLogger(options = {}) {
  const base = {
    service: options.service || "app",
    env: options.env || "development",
    ...(options.base || {})
  };
  const minLevel = LEVELS[options.level] || LEVELS.info;

  function write(level, message, fields = {}) {
    if ((LEVELS[level] || LEVELS.info) < minLevel) return;

    const payload = {
      timestamp: new Date().toISOString(),
      level,
      message,
      ...base,
      ...fields
    };

    // JSON logs are easier to ship into CloudWatch, Datadog, ELK, etc.
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  }

  return {
    child(fields = {}) {
      return createLogger({
        ...options,
        base: { ...base, ...fields }
      });
    },
    debug(message, fields) {
      write("debug", message, fields);
    },
    info(message, fields) {
      write("info", message, fields);
    },
    warn(message, fields) {
      write("warn", message, fields);
    },
    error(message, fields = {}) {
      write("error", message, {
        ...fields,
        error: serializeError(fields.error)
      });
    }
  };
}

module.exports = { createLogger };
