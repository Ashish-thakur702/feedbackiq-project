function createError(message, details = []) {
  const error = new Error(message);
  error.statusCode = 400;
  error.details = details;
  return error;
}

function asObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function normalizeScalar(value, schema) {
  const input = typeof schema.sanitize === "function" ? schema.sanitize(value) : value;

  if (input === undefined || input === null || input === "") {
    if (schema.default !== undefined) return schema.default;
    if (schema.required) throw new Error("is required");
    return undefined;
  }

  switch (schema.type) {
    case "string": {
      let next = String(input);
      if (schema.trim !== false) next = next.trim();
      if (schema.lowercase) next = next.toLowerCase();
      if (schema.minLength && next.length < schema.minLength) throw new Error(`must be at least ${schema.minLength} characters`);
      if (schema.maxLength && next.length > schema.maxLength) next = next.slice(0, schema.maxLength);
      if (schema.enum && !schema.enum.includes(next)) throw new Error(`must be one of: ${schema.enum.join(", ")}`);
      return next;
    }
    case "number": {
      const next = Number(input);
      if (!Number.isFinite(next)) throw new Error("must be a valid number");
      if (schema.integer && !Number.isInteger(next)) throw new Error("must be an integer");
      if (schema.min !== undefined && next < schema.min) throw new Error(`must be >= ${schema.min}`);
      if (schema.max !== undefined && next > schema.max) throw new Error(`must be <= ${schema.max}`);
      return next;
    }
    case "boolean": {
      if (typeof input === "boolean") return input;
      const normalized = String(input).trim().toLowerCase();
      if (["true", "1", "yes", "on"].includes(normalized)) return true;
      if (["false", "0", "no", "off"].includes(normalized)) return false;
      throw new Error("must be a valid boolean");
    }
    default:
      return input;
  }
}

function normalizeValue(value, schema, path, errors) {
  if (schema.type === "array") {
    const prepared = typeof schema.sanitize === "function" ? schema.sanitize(value) : value;
    if ((prepared === undefined || prepared === null || prepared === "") && !schema.required) {
      return schema.default !== undefined ? schema.default : undefined;
    }
    if (!Array.isArray(prepared)) {
      errors.push({ path, message: "must be an array" });
      return undefined;
    }

    const items = prepared
      .map((entry, index) => normalizeValue(entry, schema.items || { type: "string" }, `${path}[${index}]`, errors))
      .filter((entry) => entry !== undefined);
    return items;
  }

  if (schema.type === "object") {
    const source = asObject(value);
    if (schema.passthrough) return source;
    const output = {};
    for (const [key, childSchema] of Object.entries(schema.properties || {})) {
      const normalized = normalizeValue(source[key], childSchema, `${path}.${key}`, errors);
      if (normalized !== undefined) output[key] = normalized;
    }
    return output;
  }

  try {
    const normalized = normalizeScalar(value, schema);
    if (normalized === undefined && schema.required) {
      errors.push({ path, message: "is required" });
    }
    return normalized;
  } catch (error) {
    errors.push({ path, message: error.message });
    return undefined;
  }
}

function normalizeSegment(source, schemaMap = {}, segmentName) {
  const output = {};
  const errors = [];
  const input = asObject(source);

  for (const [key, schema] of Object.entries(schemaMap)) {
    const normalized = normalizeValue(input[key], schema, `${segmentName}.${key}`, errors);
    if (normalized !== undefined) output[key] = normalized;
  }

  return { value: output, errors };
}

function validateRequest(definition = {}) {
  return (req, _res, next) => {
    const validated = {};
    const allErrors = [];

    for (const segment of ["params", "query", "body"]) {
      if (!definition[segment]) continue;
      const result = normalizeSegment(req[segment], definition[segment], segment);
      req[segment] = result.value;
      validated[segment] = result.value;
      allErrors.push(...result.errors);
    }

    if (allErrors.length) {
      return next(createError("Validation failed.", allErrors));
    }

    req.validated = validated;
    next();
  };
}

module.exports = { validateRequest };
