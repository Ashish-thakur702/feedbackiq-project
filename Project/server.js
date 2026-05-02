require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { ObjectId } = require("mongodb");
const fsp = require("fs/promises");
const { config } = require("./lib/config");
const { createLogger } = require("./lib/logger");
const { createRequestLogger } = require("./middleware/requestLogging");
const { createRateLimiter, keyByIp, keyByPrincipal } = require("./middleware/rateLimit");
const { validateRequest } = require("./middleware/validate");
const schemas = require("./validation/schemas");
const { getDb, DB_NAME } = require("./models/db");

const userModel = require("./models/userModel"); // legacy fallback
const facultyModel = require("./models/facultyModel");
const studentModel = require("./models/studentModel");
const sectionModel = require("./models/sectionModel");
const assignmentModel = require("./models/assignmentModel");
const submissionModel = require("./models/submissionModel");
const assignmentFeedbackModel = require("./models/assignmentFeedbackModel");
const legacyFeedbackModel = require("./models/feedbackModel"); // legacy fallback for older DBs
const courseEvaluationModel = require("./models/courseEvaluationModel");
const evaluationEntryModel = require("./models/evaluationEntryModel");

const app = express();
const logger = createLogger({
  service: config.serviceName,
  env: config.nodeEnv,
  level: config.logLevel
});
const PORT = config.port;
const PASSWORD_ROUNDS = config.passwordRounds;
const REQUEST_TIMEOUT_MS = config.requestTimeoutMs;
const DATASET_CACHE_TTL_MS = config.datasetCacheTtlMs;
const apiIpLimiter = createRateLimiter({
  windowMs: config.rateLimitWindowMs,
  max: config.rateLimitMax,
  keyGenerator: keyByIp,
  keyPrefix: "ip",
  message: "Too many requests from this IP. Please try again shortly."
});
const authIpLimiter = createRateLimiter({
  windowMs: config.authRateLimitWindowMs,
  max: config.authRateLimitMax,
  keyGenerator: keyByIp,
  keyPrefix: "auth-ip",
  message: "Too many authentication attempts from this IP. Please wait and retry."
});
const principalLimiter = createRateLimiter({
  windowMs: config.principalRateLimitWindowMs,
  max: config.principalRateLimitMax,
  keyGenerator: keyByPrincipal,
  keyPrefix: "principal",
  message: "Too many requests for this user or API key. Please try again shortly."
});

app.disable("x-powered-by");
app.set("trust proxy", config.trustProxy);
app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true, limit: "10mb" }));
app.use((req, res, next) => {
  const startedAt = Date.now();
  const requestId = crypto.randomUUID();

  req.requestId = requestId;
  req.requestStartedAt = startedAt;

  res.setHeader("X-Request-Id", requestId);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "frame-ancestors 'self'",
    "base-uri 'self'",
    "form-action 'self'"
  ].join("; "));
  res.setHeader("Server-Timing", `app;desc="started-${startedAt}"`);

  next();
});
app.use(createRequestLogger(logger));
app.use((req, res, next) => {
  req.setTimeout(REQUEST_TIMEOUT_MS);
  res.setTimeout(REQUEST_TIMEOUT_MS, () => {
    if (!res.headersSent) {
      return sendFailure(res, "Request timed out.", 408, { requestId: req.requestId || "" });
    }
    res.end();
  });
  next();
});
app.use("/api", apiIpLimiter);
app.use(express.static(__dirname, {
  etag: true,
  lastModified: true,
  maxAge: "1h",
  setHeaders(res, filePath) {
    if (filePath.endsWith(".html")) {
      res.setHeader("Cache-Control", "no-store");
      return;
    }

    if (/\.(css|js|png|jpg|jpeg|gif|svg|webp|ico|woff2?)$/i.test(filePath)) {
      res.setHeader("Cache-Control", "public, max-age=3600, must-revalidate");
    }
  }
}));

const DEFAULT_TAGS = [
  "Logic Error",
  "Conceptual Mistake",
  "Syntax Error",
  "Incomplete Solution",
  "Edge Case Missed",
  "Code Quality",
  "Time Complexity",
  "Output Format"
];

const positiveWords = ["excellent", "good", "great", "clear", "strong", "well", "improved", "clean"];
const constructiveWords = ["improve", "should", "needs", "could", "consider", "missing", "fix", "review"];
const criticalWords = ["poor", "incorrect", "error", "bug", "fail", "broken", "critical", "wrong"];

const AUTH_SECRET = process.env.AUTH_SECRET || process.env.JWT_SECRET || "dev-secret-change-me";
const TOKEN_TTL_SECONDS = Number(process.env.TOKEN_TTL_SECONDS) || 60 * 60 * 12;
const ENABLE_ADMIN = String(process.env.ENABLE_ADMIN || "").toLowerCase() === "true";
const ADMIN_EMAIL_ALLOWLIST = String(process.env.ADMIN_EMAILS || "")
  .split(",")
  .map((entry) => entry.trim().toLowerCase())
  .filter(Boolean);

const datasetCache = {
  value: null,
  expiresAt: 0,
  pending: null,
  refreshedAt: 0
};

function sendSuccess(res, data = {}, status = 200) {
  return res.status(status).json({ success: true, data });
}

function sendFailure(res, message, status = 400, data = undefined) {
  const payload = { success: false, message: String(message || "Request failed.") };
  if (data !== undefined) payload.data = data;
  return res.status(status).json(payload);
}

function invalidateDatasetCache() {
  datasetCache.value = null;
  datasetCache.expiresAt = 0;
  datasetCache.pending = null;
  datasetCache.refreshedAt = 0;
}

const allowedCollections = {
  faculties: facultyModel,
  students: studentModel,
  sections: sectionModel,
  assignments: assignmentModel,
  submissions: submissionModel,
  assignmentFeedback: assignmentFeedbackModel,
  courseEvaluations: courseEvaluationModel,
  evaluationEntries: evaluationEntryModel
};

function getModel(collectionName) {
  const model = allowedCollections[collectionName];
  if (!model) {
    const allowed = Object.keys(allowedCollections).join(", ");
    const error = new Error(`Collection "${collectionName}" is not allowed. Allowed: ${allowed}`);
    error.statusCode = 400;
    throw error;
  }
  return model;
}

function toId(value) {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "object" && value.toString) return value.toString();
  return String(value);
}

function pickFirst(source, keys, fallback = "") {
  for (const key of keys) {
    const value = source?.[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return fallback;
}

function pickArray(source, keys) {
  for (const key of keys) {
    if (Array.isArray(source?.[key])) return source[key];
  }
  return [];
}

function normalizeUser(doc, index = 0) {
  const role = String(pickFirst(doc, ["role"], "")).toLowerCase();
  return {
    id: toId(pickFirst(doc, ["id", "userId", "facultyId", "studentId", "_id"], `USR-${index + 1}`)),
    name: pickFirst(doc, ["name", "fullName", "facultyName", "studentName"], `User ${index + 1}`),
    email: pickFirst(doc, ["email", "mail", "username", "facultyEmail", "studentEmail"], ""),
    password: pickFirst(doc, ["password", "pass", "pin", "passcode", "pwd"], ""),
    role: role === "faculty" || role === "teacher" ? "faculty" : "student",
    department: pickFirst(doc, ["department", "dept"], ""),
    classId: toId(pickFirst(doc, ["classId", "sectionId", "batchId"], "")),
    className: pickFirst(doc, ["className", "sectionName", "batchName"], ""),
    raw: doc
  };
}

function normalizeAssignment(doc, index = 0) {
  const sectionId = toId(pickFirst(doc, ["sectionId", "classId", "sectionIdRef", "section"], ""));
  const sectionName = pickFirst(doc, ["sectionName", "className"], "");
  return {
    id: toId(pickFirst(doc, ["id", "assignmentId", "_id"], `ASG-${index + 1}`)),
    title: pickFirst(doc, ["title", "name", "assignmentTitle"], `Assignment ${index + 1}`),
    topic: pickFirst(doc, ["topic", "unit", "chapter"], ""),
    description: pickFirst(doc, ["description", "details"], ""),
    facultyId: toId(pickFirst(doc, ["facultyId", "createdByFacultyId", "teacherId"], "")),
    sectionId: sectionId || toId(pickFirst(doc, ["classId", "batchId"], "")),
    sectionName: sectionName || pickFirst(doc, ["sectionName", "batchName"], ""),
    classId: sectionId || toId(pickFirst(doc, ["classId", "sectionId", "batchId"], "")),
    className: sectionName || pickFirst(doc, ["className", "sectionName", "batchName"], ""),
    dueDate: pickFirst(doc, ["dueDate", "deadline", "dueAt"], ""),
    maxScore: Number(pickFirst(doc, ["maxScore", "totalMarks", "points"], 100)) || 100,
    fileUrl: pickFirst(doc, ["fileUrl", "attachmentUrl", "resourceUrl"], ""),
    fileOriginalName: pickFirst(doc, ["fileOriginalName", "fileName", "attachmentName", "resourceName"], ""),
    fileMimeType: pickFirst(doc, ["fileMimeType", "attachmentType", "resourceType"], ""),
    createdAt: pickFirst(doc, ["createdAt"], new Date().toISOString()),
    updatedAt: pickFirst(doc, ["updatedAt"], new Date().toISOString()),
    raw: doc
  };
}

function normalizeSubmission(doc, context = {}) {
  const sectionId = toId(pickFirst(doc, ["sectionId", "classId", "section"], context.classId || ""));
  const sectionName = pickFirst(doc, ["sectionName", "className", "sectionLabel"], context.className || "");
  return {
    id: toId(pickFirst(doc, ["id", "_id", "submissionId"], `SUB-${Date.now()}`)),
    studentId: toId(pickFirst(doc, ["studentId"], context.studentId || "")),
    assignmentId: toId(pickFirst(doc, ["assignmentId"], context.assignmentId || "")),
    assignmentTitle: pickFirst(doc, ["assignmentTitle", "title"], context.assignmentTitle || ""),
    sectionId,
    sectionName,
    classId: sectionId,
    className: sectionName,
    content: pickFirst(doc, ["content", "text", "answer"], ""),
    fileUrl: pickFirst(doc, ["fileUrl"], ""),
    status: pickFirst(doc, ["status"], "pending"),
    submittedAt: pickFirst(doc, ["submittedAt", "createdAt"], new Date().toISOString()),
    submittedLate: Boolean(pickFirst(doc, ["submittedLate", "isLate"], false)),
    createdAt: pickFirst(doc, ["createdAt"], new Date().toISOString()),
    updatedAt: pickFirst(doc, ["updatedAt"], new Date().toISOString()),
    raw: doc
  };
}

function normalizeFeedback(doc, context = {}) {
  const comments = pickFirst(doc, ["comments", "text", "feedback", "comment", "remarks"], "").trim();
  const tags = pickArray(doc, ["tags", "mistakeTags"]).map((tag) => String(tag).trim()).filter(Boolean);
  const sectionId = toId(pickFirst(doc, ["sectionId", "classId", "section"], context.classId || ""));
  const sectionName = pickFirst(doc, ["sectionName", "className", "sectionLabel"], context.className || "");
  return {
    id: toId(pickFirst(doc, ["id", "_id", "feedbackId"], `FB-${Date.now()}`)),
    submissionId: toId(pickFirst(doc, ["submissionId"], context.submissionId || "")),
    studentId: toId(pickFirst(doc, ["studentId"], context.studentId || "")),
    facultyId: toId(pickFirst(doc, ["facultyId"], context.facultyId || "")),
    assignmentId: toId(pickFirst(doc, ["assignmentId"], context.assignmentId || "")),
    assignmentTitle: pickFirst(doc, ["assignmentTitle", "title"], context.assignmentTitle || ""),
    sectionId,
    sectionName,
    classId: sectionId,
    className: sectionName,
    score: Number(pickFirst(doc, ["score", "marks", "grade"], 0)) || 0,
    comments,
    tags: tags.length ? tags : deriveTagsFromText(comments),
    mistakeTags: tags.length ? tags : deriveTagsFromText(comments),
    createdAt: pickFirst(doc, ["createdAt", "updatedAt"], new Date().toISOString()),
    updatedAt: pickFirst(doc, ["updatedAt", "createdAt"], new Date().toISOString()),
    raw: doc
  };
}

function deriveTagsFromText(text = "") {
  const lower = text.toLowerCase();
  const hits = new Map();

  const rules = [
    ["Syntax Error", ["syntax", "missing semicolon", "compile", "parser", "typo"]],
    ["Logic Error", ["logic", "wrong", "incorrect", "fails", "not working"]],
    ["Conceptual Mistake", ["concept", "understand", "confusion", "theory"]],
    ["Edge Case Missed", ["edge case", "boundary", "null", "empty", "limit", "corner case"]],
    ["Code Quality", ["clean", "refactor", "readability", "naming", "style"]],
    ["Time Complexity", ["time complexity", "optimize", "performance", "big o", "efficient"]],
    ["Output Format", ["output", "format", "print", "newline"]],
    ["Incomplete Solution", ["incomplete", "missing part", "not finished", "partial"]]
  ];

  rules.forEach(([label, keywords]) => {
    const score = keywords.filter((keyword) => lower.includes(keyword)).length;
    if (score > 0) hits.set(label, score);
  });

  const sorted = [...hits.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label);
  return sorted.length ? sorted : ["General Feedback"];
}

function detectTone(text = "") {
  const lower = text.toLowerCase();
  const criticalHits = criticalWords.filter((word) => lower.includes(word)).length;
  const constructiveHits = constructiveWords.filter((word) => lower.includes(word)).length;
  const positiveHits = positiveWords.filter((word) => lower.includes(word)).length;

  if (criticalHits >= 1) return "Constructive";
  if (constructiveHits >= positiveHits) return "Constructive";
  if (positiveHits >= 2) return "Positive";
  return "Neutral";
}

function computeAverage(entries, fallback = 0) {
  if (!entries.length) return fallback;
  return Math.round((entries.reduce((sum, entry) => sum + entry.score, 0) / entries.length) * 10) / 10;
}

function formatActivityTime(iso) {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit"
  });
}

function summarizeTopTags(feedbackEntries) {
  const tagCounts = new Map();
  feedbackEntries.forEach((entry) => {
    entry.tags.forEach((tag) => {
      tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    });
  });

  return [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, hits], index) => ({
      label,
      hits,
      score: Math.min(100, 22 + hits * 14 + index * 2)
    }));
}

function sanitizeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    department: user.department,
    classId: user.classId,
    className: user.className
  };
}

function canAccessAdmin(user) {
  if (!ENABLE_ADMIN) return false;
  if (!user || String(user.role || "").toLowerCase() !== "faculty") return false;
  if (!ADMIN_EMAIL_ALLOWLIST.length) return true;
  return ADMIN_EMAIL_ALLOWLIST.includes(String(user.email || "").trim().toLowerCase());
}

function sanitizeAdminRecord(collectionName, record = {}) {
  if (!record || typeof record !== "object") return record;
  const sanitized = { ...record };

  if (["faculties", "students", "users"].includes(collectionName)) {
    delete sanitized.password;
    sanitized.hasPassword = Boolean(record.password);
  }

  return sanitized;
}

function base64UrlEncode(value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  return buffer.toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function base64UrlDecode(value) {
  const padded = String(value).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  return Buffer.from(padded, "base64").toString("utf8");
}

function signToken(payload) {
  const header = { alg: "HS256", typ: "JWT" };
  const segments = [
    base64UrlEncode(JSON.stringify(header)),
    base64UrlEncode(JSON.stringify(payload))
  ];
  const input = segments.join(".");
  const signature = crypto.createHmac("sha256", AUTH_SECRET).update(input).digest();
  segments.push(base64UrlEncode(signature));
  return segments.join(".");
}

function verifyToken(token) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;

  const [headerPart, payloadPart, signaturePart] = parts;
  const input = `${headerPart}.${payloadPart}`;
  const expected = base64UrlEncode(crypto.createHmac("sha256", AUTH_SECRET).update(input).digest());
  const expectedBuffer = Buffer.from(expected);
  const signatureBuffer = Buffer.from(signaturePart);
  if (expectedBuffer.length !== signatureBuffer.length) return null;
  if (!crypto.timingSafeEqual(expectedBuffer, signatureBuffer)) return null;

  try {
    const payload = JSON.parse(base64UrlDecode(payloadPart));
    if (payload?.exp && Number(payload.exp) * 1000 < Date.now()) return null;
    return payload;
  } catch (_error) {
    return null;
  }
}

function bearerToken(req) {
  const auth = String(req.headers.authorization || "");
  if (!auth.toLowerCase().startsWith("bearer ")) return "";
  return auth.slice(7).trim();
}

function requireAuth(expectedRole) {
  return (req, res, next) => {
    const token = bearerToken(req);
    const payload = token ? verifyToken(token) : null;
    if (!payload) return sendFailure(res, "Authentication required.", 401);
    if (expectedRole && payload.role !== expectedRole) return sendFailure(res, "Forbidden.", 403);
    req.auth = payload;
    principalLimiter(req, res, next);
  };
}

function requireAdminAccess() {
  return (req, res, next) => {
    if (!ENABLE_ADMIN) return sendFailure(res, "Admin API disabled.", 403);

    const token = bearerToken(req);
    const payload = token ? verifyToken(token) : null;
    if (!payload || payload.role !== "faculty") return sendFailure(res, "Authentication required.", 401);
    if (payload.admin !== true) return sendFailure(res, "Admin access is restricted for this faculty account.", 403);

    req.auth = payload;
    principalLimiter(req, res, next);
  };
}

function parseMongoId(id) {
  if (!id) return null;
  return ObjectId.isValid(id) ? new ObjectId(String(id)) : null;
}

async function facultyOwnsSection(db, facultyId, sectionId) {
  if (!sectionId) return false;
  const facultyObjectId = parseMongoId(facultyId);
  const sectionObjectId = parseMongoId(sectionId);

  const section = await db.collection("sections").findOne({
    $or: [
      ...(sectionObjectId ? [{ _id: sectionObjectId }] : []),
      { id: sectionId },
      { sectionId }
    ]
  });

  if (!section) return false;
  const owner = section.facultyId;
  return String(owner) === String(facultyId) || (facultyObjectId && String(owner) === String(facultyObjectId));
}

async function hashIfNeeded(password) {
  if (!password) return password;
  const value = String(password);
  if (value.startsWith("$2")) return value;
  return bcrypt.hash(value, PASSWORD_ROUNDS);
}

async function preprocessAdminDocument(collectionName, document) {
  if (!["users", "students", "faculties"].includes(collectionName)) return document;
  const payload = { ...document };
  if (payload.email) payload.email = String(payload.email).trim().toLowerCase();
  if (payload.password) payload.password = await hashIfNeeded(payload.password);
  if (!String(payload.password || "").trim()) delete payload.password;
  if (collectionName === "students") payload.role = "student";
  if (collectionName === "faculties") payload.role = "faculty";
  if (payload.role) payload.role = String(payload.role).toLowerCase();
  return payload;
}

async function collectionExists(db, name) {
  const cursor = db.listCollections({ name }, { nameOnly: true });
  return Boolean(await cursor.next());
}

async function existingCollections(db, names = []) {
  const checks = await Promise.all(names.map((name) => collectionExists(db, name)));
  return names.filter((_name, index) => checks[index]);
}

function buildIdentifierSet(...values) {
  return [...new Set(
    values
      .flat()
      .map((value) => String(value || "").trim())
      .filter(Boolean)
  )];
}

function buildFieldOr(fieldNames = [], identifiers = []) {
  const ids = buildIdentifierSet(identifiers);
  if (!ids.length) return [];

  return fieldNames.flatMap((field) => ids.map((value) => ({ [field]: value })));
}

async function findRoleAccountRecord(db, role, identifier) {
  const cleanId = String(identifier || "").trim();
  if (!cleanId) return null;

  const objectId = parseMongoId(cleanId);
  const accountFields = role === "student"
    ? ["id", "studentId", "userId"]
    : ["id", "facultyId", "userId"];

  const roleCollection = role === "student" ? "students" : "faculties";
  if (await collectionExists(db, roleCollection)) {
    const doc = await db.collection(roleCollection).findOne({
      $or: [
        ...(objectId ? [{ _id: objectId }] : []),
        ...buildFieldOr(accountFields, [cleanId])
      ]
    });
    if (doc) return { collectionName: roleCollection, doc };
  }

  if (await collectionExists(db, "users")) {
    const doc = await db.collection("users").findOne({
      role: { $in: [role, role[0].toUpperCase() + role.slice(1)] },
      $or: [
        ...(objectId ? [{ _id: objectId }] : []),
        ...buildFieldOr(accountFields, [cleanId])
      ]
    });
    if (doc) return { collectionName: "users", doc };
  }

  return null;
}

async function feedbackCollections(db) {
  return existingCollections(db, ["assignmentFeedback", "feedback"]);
}

function deriveAssignmentsFromSections(sectionDocs = []) {
  const derived = [];

  sectionDocs.forEach((section) => {
    const classId = toId(pickFirst(section, ["id", "sectionId", "_id"], ""));
    const className = pickFirst(section, ["name", "sectionName"], classId);
    const facultyId = toId(pickFirst(section, ["facultyId", "instructorId", "teacherId"], ""));
    const topicFallback = pickFirst(section, ["course", "courseName", "subject"], "");

    pickArray(section, ["assignments", "tasks", "assignmentList"]).forEach((assignment, index) => {
      derived.push(normalizeAssignment({
        ...assignment,
        facultyId,
        classId,
        className,
        topic: pickFirst(assignment, ["topic"], topicFallback),
        id: pickFirst(assignment, ["id", "assignmentId", "_id"], `${classId || "CLS"}-ASG-${index + 1}`)
      }, derived.length));
    });
  });

  const unique = new Map();
  derived.forEach((item) => {
    unique.set(String(item.id), item);
  });

  return [...unique.values()];
}

function mergeAssignmentsForSection(sectionDocs = [], assignmentDocs = [], sectionId = "") {
  const normalizedSectionId = String(sectionId || "").trim();
  const fromCollection = assignmentDocs.map((doc, index) => normalizeAssignment(doc, index));
  const fromSections = deriveAssignmentsFromSections(
    sectionDocs.filter((section) => {
      const currentSectionId = toId(pickFirst(section, ["id", "sectionId", "_id"], ""));
      return !normalizedSectionId || currentSectionId === normalizedSectionId;
    })
  );

  const merged = new Map();

  [...fromSections, ...fromCollection].forEach((assignment) => {
    const normalized = {
      ...assignment,
      sectionId: assignment.sectionId || assignment.classId || normalizedSectionId,
      classId: assignment.classId || assignment.sectionId || normalizedSectionId
    };
    const key = String(normalized.id || "").trim()
      || `${normalized.sectionId || normalized.classId || "section"}::${String(normalized.title || "").trim().toLowerCase()}`;
    if (!key) return;
    merged.set(key, normalized);
  });

  return [...merged.values()];
}

async function loadDataset(options = {}) {
  const forceRefresh = Boolean(options.forceRefresh);
  if (!forceRefresh && datasetCache.value && datasetCache.expiresAt > Date.now()) {
    return datasetCache.value;
  }

  if (!forceRefresh && datasetCache.pending) {
    return datasetCache.pending;
  }

  datasetCache.pending = (async () => {
  const db = await getDb();

  const [sectionDocs, assignmentDocs, submissionDocs] = await Promise.all([
    (await collectionExists(db, "sections")) ? sectionModel.findAll() : [],
    assignmentModel.findAll(),
    submissionModel.findAll()
  ]);

  const sections = sectionDocs.map((doc, index) => ({
    id: toId(pickFirst(doc, ["id", "sectionId", "_id"], `SEC-${index + 1}`)),
    name: pickFirst(doc, ["name", "sectionName"], `Section ${index + 1}`),
    course: pickFirst(doc, ["course", "subject"], ""),
    facultyId: toId(pickFirst(doc, ["facultyId"], "")),
    mistakeTags: pickArray(doc, ["mistakeTags", "tags", "mistakeTagList"]).map((tag) => String(tag).trim()).filter(Boolean),
    raw: doc
  }));

  const hasSplitAccounts = (await collectionExists(db, "students")) || (await collectionExists(db, "faculties"));
  const [facultyDocs, studentDocs, legacyUserDocs] = await Promise.all([
    hasSplitAccounts && (await collectionExists(db, "faculties")) ? facultyModel.findAll() : [],
    hasSplitAccounts && (await collectionExists(db, "students")) ? studentModel.findAll() : [],
    !hasSplitAccounts ? userModel.findAll() : []
  ]);

  let users = [];
  if (hasSplitAccounts) {
    users = [
      ...facultyDocs.map((doc) => ({ ...doc, role: doc.role || "faculty" })),
      ...studentDocs.map((doc) => ({ ...doc, role: doc.role || "student" }))
    ].map((doc, index) => {
      const normalized = normalizeUser(doc, index);
      const sectionId = toId(pickFirst(doc, ["sectionId", "classId", "section", "batchId"], ""));
      if (normalized.role === "student") normalized.classId = normalized.classId || sectionId;
      const section = sections.find((item) => item.id === (normalized.classId || sectionId));
      if (section) normalized.className = normalized.className || section.name;
      return normalized;
    });
  } else {
    users = legacyUserDocs.map(normalizeUser);
  }

  let assignments = assignmentDocs.map((doc, index) => {
    const normalized = normalizeAssignment(doc, index);
    const sectionId = toId(pickFirst(doc, ["sectionId", "classId", "section"], normalized.classId || ""));
    normalized.classId = normalized.classId || sectionId;
    const section = sections.find((item) => item.id === normalized.classId);
    if (section) normalized.className = normalized.className || section.name;
    normalized.dueDate = pickFirst(doc, ["dueDate", "deadline", "dueAt"], "");
    normalized.maxScore = Number(pickFirst(doc, ["maxScore", "totalMarks", "points"], 100)) || 100;
    return normalized;
  });

  if (!assignments.length && sections.length) {
    assignments = deriveAssignmentsFromSections(sections.map((item) => item.raw));
  }

  const submissions = submissionDocs.map((doc) => {
    const normalized = normalizeSubmission(doc);
    const sectionId = toId(pickFirst(doc, ["sectionId", "classId", "section"], normalized.classId || ""));
    normalized.classId = normalized.classId || sectionId;
    const section = sections.find((item) => item.id === normalized.classId);
    if (section) normalized.className = normalized.className || section.name;
    normalized.submittedLate = Boolean(pickFirst(doc, ["submittedLate", "isLate"], false));
    return normalized;
  });

  const feedbackSources = await feedbackCollections(db);
  const feedbackDocs = (
    await Promise.all(feedbackSources.map((name) => db.collection(name).find({}).toArray()))
  ).flat();

  const feedback = feedbackDocs.map((doc) => normalizeFeedback({
    ...doc,
    tags: pickArray(doc, ["tags", "mistakeTags"]),
    classId: pickFirst(doc, ["classId", "sectionId"], ""),
    className: pickFirst(doc, ["className", "sectionName"], "")
  }));

  const [courseEvaluationDocs, evaluationEntryDocs] = await Promise.all([
    (await collectionExists(db, "courseEvaluations")) ? courseEvaluationModel.findAll() : [],
    (await collectionExists(db, "evaluationEntries")) ? evaluationEntryModel.findAll() : []
  ]);

    const snapshot = {
      source: "mongo",
      users,
      sections,
      assignments,
      submissions,
      feedback,
      courseEvaluations: courseEvaluationDocs,
      evaluationEntries: evaluationEntryDocs
    };

    datasetCache.value = snapshot;
    datasetCache.expiresAt = Date.now() + DATASET_CACHE_TTL_MS;
    datasetCache.refreshedAt = Date.now();
    return snapshot;
  })();

  try {
    return await datasetCache.pending;
  } finally {
    datasetCache.pending = null;
  }
}

function buildAdminOverview(dataset) {
  const topCategories = summarizeTopTags(dataset.feedback)
    .slice(0, 7)
    .map((item) => ({ label: item.label, count: item.hits }));

  const facultyCount = dataset.users.filter((user) => user.role === "faculty").length;
  const studentCount = dataset.users.filter((user) => user.role === "student").length;

  const counts = {
    faculties: facultyCount,
    students: studentCount,
    sections: dataset.sections?.length || 0,
    assignments: dataset.assignments.length,
    submissions: dataset.submissions.length,
    assignmentFeedback: dataset.feedback.length,
    courseEvaluations: dataset.courseEvaluations?.length || 0,
    evaluationEntries: dataset.evaluationEntries?.length || 0
  };

  const totalRecords = Object.values(counts).reduce((sum, value) => sum + Number(value || 0), 0);
  const collectionCards = [
    ["faculties", "Faculty", "Faculty account records"],
    ["students", "Students", "Student account records"],
    ["sections", "Sections", "Teaching sections and courses"],
    ["assignments", "Assignments", "Assigned work published by faculty"],
    ["submissions", "Submissions", "Student submissions collected"],
    ["assignmentFeedback", "Feedback", "Structured grading entries"],
    ["courseEvaluations", "Evaluations", "Course evaluation forms"],
    ["evaluationEntries", "Ratings", "Evaluation responses"]
  ].map(([key, label, description]) => ({
    key,
    label,
    description,
    value: counts[key] || 0,
    status: counts[key] ? "live" : "empty"
  }));

  const latestTimestamps = [
    ...dataset.assignments.map((item) => item.updatedAt || item.createdAt),
    ...dataset.submissions.map((item) => item.updatedAt || item.submittedAt || item.createdAt),
    ...dataset.feedback.map((item) => item.updatedAt || item.createdAt),
    ...(dataset.courseEvaluations || []).map((item) => item.updatedAt || item.createdAt),
    ...(dataset.evaluationEntries || []).map((item) => item.updatedAt || item.createdAt)
  ].filter(Boolean);

  const lastUpdated = latestTimestamps.length
    ? latestTimestamps.sort((a, b) => new Date(b) - new Date(a))[0]
    : null;

  const recentActivity = [
    ...dataset.assignments.map((item) => ({
      type: "assignment",
      title: item.title || "Assignment",
      meta: item.sectionName || item.className || item.topic || "Assignment created",
      timestamp: item.updatedAt || item.createdAt
    })),
    ...dataset.submissions.map((item) => ({
      type: "submission",
      title: item.assignmentTitle || "Submission",
      meta: item.sectionName || item.className || item.studentId || "Submission received",
      timestamp: item.updatedAt || item.submittedAt || item.createdAt
    })),
    ...dataset.feedback.map((item) => ({
      type: "feedback",
      title: item.assignmentTitle || "Feedback",
      meta: `${item.score}% scored`,
      timestamp: item.updatedAt || item.createdAt
    }))
  ]
    .filter((item) => item.timestamp)
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .slice(0, 10)
    .map((item) => ({
      ...item,
      time: formatActivityTime(item.timestamp)
    }));

  const emptyCollections = collectionCards.filter((item) => item.value === 0).map((item) => item.key);

  return {
    source: dataset.source,
    counts,
    totalRecords,
    collectionCards,
    topCategories,
    recentActivity,
    lastUpdated,
    emptyCollections
  };
}

function buildStudentReport(dataset, studentId) {
  const student = dataset.users.find((user) => user.id === studentId && user.role === "student");
  if (!student) return null;

  const submissions = dataset.submissions
    .filter((item) => item.studentId === studentId)
    .sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));

  const feedbackEntries = dataset.feedback
    .filter((entry) => entry.studentId === studentId)
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt))
    .map((entry) => {
      const assignment = dataset.assignments.find((asg) => asg.id === entry.assignmentId);
      return {
        ...entry,
        tone: detectTone(entry.comments),
        topic: assignment?.topic || "",
        assignmentTitle: entry.assignmentTitle || assignment?.title || "Assignment"
      };
    });

  const latestFeedback = feedbackEntries.length ? feedbackEntries[feedbackEntries.length - 1] : null;
  const averageScore = computeAverage(feedbackEntries, 0);

  const topMistakes = summarizeTopTags(feedbackEntries).slice(0, 5);
  const scoreHistory = feedbackEntries.map((entry) => ({
    assignmentId: entry.assignmentId,
    assignmentTitle: entry.assignmentTitle,
    score: entry.score,
    recordedAt: entry.createdAt
  }));

  const strengths = [];
  const improvements = [];
  feedbackEntries.forEach((entry) => {
    if (entry.tone === "Positive") strengths.push(...entry.tags);
    else improvements.push(...entry.tags);
  });

  const suggestions = topMistakes.length
    ? topMistakes.map((item) => `Weak Area: ${item.label}. Suggestion: Practice 10 problems focused on ${item.label.toLowerCase()}.`)
    : ["Submit assignments regularly to unlock personalized suggestions."];

  const assignments = mergeAssignmentsForSection(
    (dataset.sections || []).filter((section) => String(section.id) === String(student.classId || "")),
    dataset.assignments.filter((asg) => {
      if (student.classId) return asg.classId === student.classId;
      return true;
    }),
    student.classId
  );

  const assignedTasks = assignments.map((assignment) => {
    const latestSubmission = submissions.find((item) => String(item.assignmentId) === String(assignment.id)) || null;
    const latestReview = [...feedbackEntries].reverse().find((item) => String(item.assignmentId) === String(assignment.id)) || null;
    const dueDate = assignment.dueDate ? new Date(assignment.dueDate) : null;
    const dueValid = Boolean(dueDate && !Number.isNaN(dueDate.getTime()));
    const isOverdue = dueValid && dueDate < new Date() && !latestSubmission;

    let status = "Not Submitted";
    if (latestReview) status = "Reviewed";
    else if (latestSubmission?.status === "late") status = "Submitted Late";
    else if (latestSubmission) status = "Submitted";
    else if (isOverdue) status = "Overdue";

    return {
      ...assignment,
      status,
      submitted: Boolean(latestSubmission),
      reviewed: Boolean(latestReview),
      isOverdue,
      latestSubmission,
      latestReview
    };
  });

  return {
    source: dataset.source,
    student: {
      id: student.id,
      name: student.name,
      email: student.email,
      classId: student.classId,
      className: student.className,
      averageScore
    },
    assignments,
    assignedTasks,
    latestFeedback,
    strengths: [...new Set(strengths)].slice(0, 6),
    improvements: [...new Set(improvements)].slice(0, 6),
    counts: {
      submissionsCreated: submissions.length,
      submissionsReviewed: feedbackEntries.length,
      averageScore,
      constructiveNotes: feedbackEntries.filter((entry) => entry.tone === "Constructive").length
    },
    toneBreakdown: {
      positive: feedbackEntries.filter((entry) => entry.tone === "Positive").length,
      neutral: feedbackEntries.filter((entry) => entry.tone === "Neutral").length,
      constructive: feedbackEntries.filter((entry) => entry.tone === "Constructive").length
    },
    feedbackHistory: [...feedbackEntries].reverse(),
    submissions,
    scoreHistory,
    topMistakes,
    suggestions,
    reportGeneratedAt: new Date().toISOString()
  };
}

async function feedbackCollectionName(db) {
  if (await collectionExists(db, "assignmentFeedback")) return "assignmentFeedback";
  if (await collectionExists(db, "feedback")) return "feedback";
  return "assignmentFeedback";
}

async function loadFeedbackDocuments(db, filter = {}, options = {}) {
  const collections = await feedbackCollections(db);
  if (!collections.length) return [];

  const docs = (
    await Promise.all(collections.map((name) => db.collection(name).find(filter, options).toArray()))
  ).flat();

  return docs.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
}

async function findStudentAccount(db, studentId) {
  const studentObjectId = parseMongoId(studentId);
  const candidates = [
    ...(await collectionExists(db, "students")
      ? [await db.collection("students").findOne({
        $or: [
          ...(studentObjectId ? [{ _id: studentObjectId }] : []),
          { id: studentId },
          { studentId }
        ]
      })]
      : []),
    ...(await collectionExists(db, "users")
      ? [await db.collection("users").findOne({
        role: { $in: ["student", "Student"] },
        $or: [
          ...(studentObjectId ? [{ _id: studentObjectId }] : []),
          { id: studentId },
          { userId: studentId }
        ]
      })]
      : [])
  ].filter(Boolean);

  return candidates[0] || null;
}

function studentIdentifierAliases(studentDoc = {}, normalizedStudent = {}) {
  return buildIdentifierSet(
    normalizedStudent.id,
    studentDoc?._id,
    studentDoc?.id,
    studentDoc?.studentId,
    studentDoc?.userId
  );
}

function sectionIdentifierAliases(sectionDoc = {}, fallback = "") {
  return buildIdentifierSet(
    fallback,
    sectionDoc?._id,
    sectionDoc?.id,
    sectionDoc?.sectionId,
    sectionDoc?.classId
  );
}

async function buildStudentReportAggregated(studentId) {
  const db = await getDb();
  const studentDoc = await findStudentAccount(db, String(studentId || "").trim());
  if (!studentDoc) return null;

  const student = normalizeUser({ ...studentDoc, role: "student" });
  const sectionId = String(studentDoc.sectionId || studentDoc.classId || student.classId || "").trim();
  const [sectionDoc] = await Promise.all([
    sectionId && (await collectionExists(db, "sections"))
      ? db.collection("sections").findOne({ $or: [{ _id: parseMongoId(sectionId) }, { id: sectionId }, { sectionId }] })
      : null
  ]);

  const studentIds = studentIdentifierAliases(studentDoc, student);
  const sectionIds = sectionIdentifierAliases(sectionDoc, sectionId);

  const [assignmentDocs, submissionDocs, feedbackDocs] = await Promise.all([
    db.collection("assignments").find(sectionIds.length ? { $or: buildFieldOr(["sectionId", "classId"], sectionIds) } : {}).toArray(),
    db.collection("submissions").find(studentIds.length ? { $or: buildFieldOr(["studentId"], studentIds) } : {}).sort({ submittedAt: -1 }).limit(200).toArray(),
    loadFeedbackDocuments(db, studentIds.length ? { $or: buildFieldOr(["studentId"], studentIds) } : {})
  ]);

  const assignments = mergeAssignmentsForSection(sectionDoc ? [sectionDoc] : [], assignmentDocs, sectionId);
  const submissions = submissionDocs.map(normalizeSubmission);

  const feedbackEntries = feedbackDocs
    .map((doc) => normalizeFeedback(doc))
    .map((entry) => {
      const assignment = assignments.find((asg) => asg.id === entry.assignmentId);
      return {
        ...entry,
        tone: detectTone(entry.comments),
        topic: assignment?.topic || "",
        assignmentTitle: entry.assignmentTitle || assignment?.title || "Assignment"
      };
    });

  const latestFeedback = feedbackEntries.length ? feedbackEntries[feedbackEntries.length - 1] : null;
  const averageScore = computeAverage(feedbackEntries, 0);
  const sectionFeedbackEntries = sectionIds.length
    ? (await loadFeedbackDocuments(db, { $or: buildFieldOr(["sectionId", "classId"], sectionIds) })).map((doc) => normalizeFeedback(doc))
    : [];
  const classAverageScore = Math.round(computeAverage(sectionFeedbackEntries, 0) * 10) / 10;

  const scoreHistory = feedbackEntries.map((entry) => ({
    assignmentId: entry.assignmentId,
    assignmentTitle: entry.assignmentTitle,
    score: entry.score,
    recordedAt: entry.createdAt
  }));

  const strengths = [];
  const improvements = [];
  feedbackEntries.forEach((entry) => {
    if (entry.tone === "Positive") strengths.push(...entry.tags);
    else improvements.push(...entry.tags);
  });

  const topMistakes = summarizeTopTags(feedbackEntries).slice(0, 5).map((item, index) => ({
    ...item,
    score: Math.min(100, 22 + item.hits * 14 + index * 2)
  }));

  const suggestions = topMistakes.length
    ? topMistakes.slice(0, 3).map((item) => `You have been flagged for "${item.label}" ${item.hits} times — focus on that before your next submission.`)
    : ["Submit assignments regularly to unlock personalized suggestions."];

  const assignedTasks = assignments.map((assignment) => {
    const latestSubmission = submissions.find((item) => String(item.assignmentId) === String(assignment.id)) || null;
    const latestReview = [...feedbackEntries].reverse().find((item) => String(item.assignmentId) === String(assignment.id)) || null;
    const dueDate = assignment.dueDate ? new Date(assignment.dueDate) : null;
    const dueValid = Boolean(dueDate && !Number.isNaN(dueDate.getTime()));
    const isOverdue = dueValid && dueDate < new Date() && !latestSubmission;

    let status = "Not Submitted";
    if (latestReview) status = "Reviewed";
    else if (latestSubmission?.status === "late") status = "Submitted Late";
    else if (latestSubmission) status = "Submitted";
    else if (isOverdue) status = "Overdue";

    return {
      ...assignment,
      status,
      submitted: Boolean(latestSubmission),
      reviewed: Boolean(latestReview),
      isOverdue,
      latestSubmission,
      latestReview
    };
  });

  return {
    source: "mongo",
    student: {
      id: student.id,
      name: student.name,
      email: student.email,
      sectionId: sectionId || student.classId || "",
      sectionName: sectionDoc?.name || student.className || "",
      averageScore,
      classAverageScore
    },
    section: sectionDoc ? { id: toId(sectionDoc._id), name: sectionDoc.name, course: sectionDoc.course || "" } : null,
    assignments,
    assignedTasks,
    submissions,
    latestFeedback,
    strengths: [...new Set(strengths)].slice(0, 6),
    improvements: [...new Set(improvements)].slice(0, 6),
    counts: {
      submissionsCreated: submissions.length,
      submissionsReviewed: feedbackEntries.length,
      averageScore,
      classAverageScore
    },
    toneBreakdown: {
      positive: feedbackEntries.filter((entry) => entry.tone === "Positive").length,
      neutral: feedbackEntries.filter((entry) => entry.tone === "Neutral").length,
      constructive: feedbackEntries.filter((entry) => entry.tone === "Constructive").length
    },
    feedbackHistory: [...feedbackEntries].reverse(),
    scoreHistory,
    topMistakes,
    suggestions,
    reportGeneratedAt: new Date().toISOString()
  };
}

function buildFacultyDashboard(dataset, facultyId, classId) {
  const faculty = dataset.users.find((user) => user.id === String(facultyId) && user.role === "faculty")
    || dataset.users.find((user) => user.role === "faculty")
    || null;

  if (!faculty) {
    return {
      source: dataset.source,
      error: "No faculty accounts available."
    };
  }

  const effectiveClassId = String(classId || "").trim();
  const facultySections = (dataset.sections || [])
    .filter((section) => String(section.facultyId || "") === String(faculty.id))
    .map((section) => ({
      id: section.id,
      name: section.name || section.id,
      course: section.course || ""
    }));

  const facultyAssignments = dataset.assignments.filter((asg) => String(asg.facultyId || "") === String(faculty.id));

  // Prefer sections as the source of truth; fall back to deriving from assignments for older DBs.
  const classes = facultySections.length
    ? facultySections
    : [...new Map(
      facultyAssignments
        .filter((asg) => asg.classId)
        .map((asg) => [asg.classId, { id: asg.classId, name: asg.className || asg.classId, course: "" }])
    ).values()];

  const activeClass = effectiveClassId
    ? classes.find((item) => item.id === effectiveClassId) || { id: effectiveClassId, name: effectiveClassId, course: "" }
    : classes[0] || null;

  const activeAssignments = facultyAssignments.filter((asg) => {
    if (!activeClass?.id) return true;
    return asg.classId === activeClass.id;
  });

  const students = dataset.users.filter((user) => {
    if (user.role !== "student") return false;
    if (!activeClass?.id) return true;
    return user.classId === activeClass.id;
  });

  const studentIds = new Set(students.map((s) => s.id));

  const feedbackEntries = dataset.feedback
    .filter((entry) => {
      if (activeClass?.id) return entry.classId === activeClass.id || studentIds.has(entry.studentId);
      return entry.facultyId === faculty.id || studentIds.has(entry.studentId);
    })
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map((entry) => {
      const student = dataset.users.find((user) => user.id === entry.studentId);
      const assignment = dataset.assignments.find((asg) => asg.id === entry.assignmentId);
      return {
        ...entry,
        studentName: student?.name || "Unknown Student",
        studentEmail: student?.email || "",
        assignmentTitle: entry.assignmentTitle || assignment?.title || "Assignment",
        topic: assignment?.topic || "",
        tone: detectTone(entry.comments)
      };
    });

  const submissions = dataset.submissions
    .filter((submission) => {
      if (activeClass?.id) return submission.classId === activeClass.id || studentIds.has(submission.studentId);
      return studentIds.has(submission.studentId);
    })
    .sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt))
    .map((submission) => {
      const student = dataset.users.find((user) => user.id === submission.studentId);
      const reviewEntry = feedbackEntries.find((entry) => entry.submissionId === submission.id);
      return {
        ...submission,
        studentName: student?.name || "Unknown Student",
        studentEmail: student?.email || "",
        reviewStatus: reviewEntry ? "reviewed" : "pending"
      };
    });

  const reviewedSubmissionIds = new Set(feedbackEntries.map((entry) => entry.submissionId).filter(Boolean));
  const pendingSubmissions = submissions.filter((submission) => !reviewedSubmissionIds.has(submission.id) && submission.status !== "reviewed");

  const averageScore = computeAverage(feedbackEntries, 0).toFixed(1);
  const toneCounts = { Positive: 0, Neutral: 0, Constructive: 0 };
  feedbackEntries.forEach((entry) => {
    toneCounts[entry.tone] += 1;
  });
  const toneTotal = Math.max(1, feedbackEntries.length);

  const commonMistakes = summarizeTopTags(feedbackEntries).slice(0, 8);

  const topicMistakes = new Map();
  feedbackEntries.forEach((entry) => {
    const topic = entry.topic || "Unknown Topic";
    const current = topicMistakes.get(topic) || 0;
    topicMistakes.set(topic, current + entry.tags.length);
  });

  const weakTopics = [...topicMistakes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([topic, count]) => ({ topic, mistakeCount: count }));

  return {
    source: dataset.source,
    faculty: sanitizeUser(faculty),
    class: activeClass,
    classes,
    assignments: activeAssignments.map((asg) => ({
      id: asg.id,
      title: asg.title,
      topic: asg.topic,
      description: asg.description || "",
      dueDate: asg.dueDate || "",
      maxScore: asg.maxScore || 100,
      fileUrl: asg.fileUrl || "",
      fileOriginalName: asg.fileOriginalName || ""
    })),
    summaryCards: [
      { title: "Pending Reviews", value: String(pendingSubmissions.length), note: "Submissions awaiting grading", icon: "PR", toneClass: "tone-warn" },
      { title: "Average Marks", value: `${averageScore}%`, note: "Average of graded submissions", icon: "AM", toneClass: "tone-green" },
      { title: "Feedback Logged", value: String(feedbackEntries.length), note: "Structured feedback entries", icon: "FB", toneClass: "tone-emerald" },
      { title: "Students", value: String(students.length), note: "Students in this class", icon: "ST", toneClass: "tone-slate" }
    ],
    commonMistakes: commonMistakes.length ? commonMistakes : [{ label: "No repeated gaps yet", hits: 0, score: 14 }],
    weakTopics,
    toneDistribution: {
      positive: Math.round((toneCounts.Positive / toneTotal) * 100),
      neutral: Math.round((toneCounts.Neutral / toneTotal) * 100),
      constructive: Math.max(0, 100 - Math.round((toneCounts.Positive / toneTotal) * 100) - Math.round((toneCounts.Neutral / toneTotal) * 100))
    },
    learningGaps: (commonMistakes.length ? commonMistakes : [{ label: "General Feedback", hits: 1 }]).slice(0, 4).map((item, index) => ({
      title: item.label,
      impact: `${Math.min(94, 42 + item.hits * 10)}% of learners`,
      level: index < 2 ? "critical" : "watch",
      actions: [
        "Re-teach the concept with examples",
        "Add one targeted practice sheet",
        "Track improvement in next grading round"
      ]
    })),
    needsAttention: students
      .map((student) => {
        const studentEntries = feedbackEntries.filter((entry) => entry.studentId === student.id);
        return {
          id: student.id,
          name: student.name,
          email: student.email,
          score: computeAverage(studentEntries, 0),
          summary: studentEntries[0]?.comments || "No graded submission recorded yet."
        };
      })
      .sort((a, b) => a.score - b.score)
      .slice(0, 5),
    recentActivity: feedbackEntries.slice(0, 6).map((entry) => ({
      icon: "FB",
      title: `${faculty.name} graded ${entry.studentName} for "${entry.assignmentTitle}"`,
      time: formatActivityTime(entry.createdAt),
      score: `${entry.score}%`
    })),
    students: students.map(sanitizeUser),
    submissions,
    pendingSubmissions,
    feedbackEntries
  };
}

async function buildClassInsightsAggregated(sectionId, assignmentId = "") {
  const db = await getDb();
  const cleanSectionId = String(sectionId || "").trim();
  const cleanAssignmentId = String(assignmentId || "").trim();

  if (!cleanSectionId) {
    const error = new Error("sectionId is required.");
    error.statusCode = 400;
    throw error;
  }

  const sectionDoc = (await collectionExists(db, "sections"))
    ? await db.collection("sections").findOne({ $or: [{ _id: parseMongoId(cleanSectionId) }, { id: cleanSectionId }, { sectionId: cleanSectionId }] })
    : null;
  const sectionIds = sectionIdentifierAliases(sectionDoc, cleanSectionId);
  const sectionFeedback = (await loadFeedbackDocuments(
    db,
    sectionIds.length ? { $or: buildFieldOr(["sectionId", "classId"], sectionIds) } : {}
  )).map((doc) => normalizeFeedback(doc));

  const filteredFeedback = cleanAssignmentId
    ? sectionFeedback.filter((entry) => String(entry.assignmentId) === cleanAssignmentId)
    : sectionFeedback;

  const bucketMap = new Map();
  filteredFeedback.forEach((entry) => {
    const score = Number(entry.score || 0);
    const bucketStart = Math.max(0, Math.min(100, Math.floor(score / 10) * 10));
    const label = `${bucketStart}-${Math.min(100, bucketStart + 9)}`;
    bucketMap.set(label, (bucketMap.get(label) || 0) + 1);
  });

  const scoreBuckets = [...bucketMap.entries()].map(([range, count]) => ({ range, count }));
  const commonMistakes = summarizeTopTags(filteredFeedback).slice(0, 12).map(({ label, hits }) => ({ label, hits }));

  const heatPairMap = new Map();
  sectionFeedback.forEach((entry) => {
    (entry.tags || []).forEach((tag) => {
      const key = `${entry.studentId}::${tag}`;
      const current = heatPairMap.get(key) || { studentId: entry.studentId, tag, hits: 0 };
      current.hits += 1;
      heatPairMap.set(key, current);
    });
  });
  const heatmapPairs = [...heatPairMap.values()].sort((a, b) => b.hits - a.hits).slice(0, 500);

  const scoreByStudent = new Map();
  sectionFeedback
    .slice()
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .forEach((entry) => {
      const current = scoreByStudent.get(entry.studentId) || [];
      current.push(Number(entry.score || 0));
      scoreByStudent.set(entry.studentId, current);
    });

  const atRiskAgg = [...scoreByStudent.entries()]
    .map(([studentId, scores]) => {
      const last3 = scores.slice(0, 3);
      return {
        studentId,
        averageScore: Math.round(computeAverage(scores.map((score) => ({ score })), 0) * 10) / 10,
        last3,
        gradedCount: scores.length
      };
    })
    .filter((item) => item.last3.length === 3 && item.last3[0] < item.last3[1] && item.last3[1] < item.last3[2])
    .sort((a, b) => a.averageScore - b.averageScore)
    .slice(0, 20);

  return {
    source: "mongo",
    section: sectionDoc ? { id: toId(sectionDoc._id), name: sectionDoc.name, course: sectionDoc.course || "" } : { id: cleanSectionId, name: cleanSectionId },
    assignmentId: cleanAssignmentId || null,
    scoreDistribution: scoreBuckets,
    commonMistakes,
    learningGapPairs: heatmapPairs,
    atRiskStudents: atRiskAgg
  };
}

async function ensureSubmissionRecord({ submissionId, studentId, assignmentId, assignmentTitle, classId, className, content }) {
  if (submissionId) {
    const existing = await submissionModel.findById(submissionId);
    if (existing) return normalizeSubmission(existing);
  }

  const record = await submissionModel.create({
    studentId: String(studentId),
    assignmentId: String(assignmentId),
    assignmentTitle: assignmentTitle || "",
    classId: String(classId || ""),
    className: className || "",
    content: content || "Submission recorded during grading.",
    fileUrl: "",
    status: "pending",
    submittedAt: new Date().toISOString()
  });

  return normalizeSubmission(record);
}

async function updateSubmissionStatus(submissionId, status) {
  if (!submissionId) return;
  await submissionModel.update(submissionId, { status });
}

async function passwordMatches(user, password) {
  if (!user.password) return true;
  if (!password) return false;
  const current = String(user.password);
  if (!current.startsWith("$2")) return String(password) === current;
  return bcrypt.compare(String(password), current);
}

app.get("/api/metadata/tags", validateRequest(schemas.metadataTags), (_req, res) => {
  (async () => {
    const sectionId = String(_req.query.sectionId || _req.query.classId || "").trim();
    if (sectionId) {
      const db = await getDb();
      const section = (await collectionExists(db, "sections"))
        ? await db.collection("sections").findOne({ $or: [{ _id: parseMongoId(sectionId) }, { id: sectionId }, { sectionId }] })
        : null;
      const tags = section ? pickArray(section, ["mistakeTags", "tags"]).map((t) => String(t).trim()).filter(Boolean) : [];
      return sendSuccess(res, { tags: tags.length ? tags : DEFAULT_TAGS });
    }
    sendSuccess(res, { tags: DEFAULT_TAGS });
  })().catch((error) => sendFailure(res, error.message || "Failed to load tags.", 500));
});

app.get("/api/platform/summary", async (_req, res) => {
  const dataset = await loadDataset();
  const overview = buildAdminOverview(dataset);
  sendSuccess(res, { source: dataset.source, counts: overview.counts });
});

app.get("/api/admin/status", async (req, res) => {
  const token = bearerToken(req);
  const auth = token ? verifyToken(token) : null;
  const adminAccess = Boolean(auth && auth.role === "faculty" && auth.admin === true);

  const dataset = await loadDataset();
  const overview = buildAdminOverview(dataset);

  sendSuccess(res, {
    enabled: ENABLE_ADMIN,
    authenticated: Boolean(auth && auth.role === "faculty"),
    adminAccess,
    source: dataset.source,
    counts: overview.counts,
    totalRecords: overview.totalRecords,
    emptyCollections: overview.emptyCollections,
    lastUpdated: overview.lastUpdated,
    adminAllowlistEnabled: Boolean(ADMIN_EMAIL_ALLOWLIST.length)
  });
});

app.get("/api/auth/accounts", authIpLimiter, validateRequest(schemas.authAccounts), async (req, res) => {
  const role = req.query.role === "student" ? "student" : "faculty";
  const dataset = await loadDataset();
  const accounts = dataset.users.filter((user) => user.role === role);
  sendSuccess(res, {
    source: dataset.source,
    role,
    accounts: accounts.map((user) => ({
      ...sanitizeUser(user),
      hasPassword: Boolean(user.password)
    }))
  });
});

app.get("/api/debug/login-hints", async (req, res) => {
  if (!ENABLE_ADMIN) return sendFailure(res, "Debug endpoint disabled.", 403);
  const token = bearerToken(req);
  const auth = token ? verifyToken(token) : null;
  if (!auth || auth.role !== "faculty") return sendFailure(res, "Authentication required.", 401);

  const role = req.query.role === "student" ? "student" : "faculty";
  const dataset = await loadDataset();
  const accounts = dataset.users
    .filter((user) => user.role === role)
    .slice(0, 12)
    .map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email,
      hasPassword: Boolean(user.password)
    }));

  sendSuccess(res, {
    source: dataset.source,
    role,
    count: dataset.users.filter((user) => user.role === role).length,
    accounts
  });
});

app.post("/api/auth/login", authIpLimiter, validateRequest(schemas.authLogin), async (req, res) => {
  const { role, identifier, password } = req.body || {};
  if (!role || !identifier) {
    return sendFailure(res, "Role and identifier are required.", 400);
  }

  const dataset = await loadDataset();
  const value = String(identifier).trim().toLowerCase();
  const candidates = dataset.users.filter((user) => user.role === String(role).toLowerCase());

  const matchingCandidates = candidates.filter((item) => {
    return [item.id, item.email, item.name]
      .filter(Boolean)
      .map((entry) => String(entry).trim().toLowerCase())
      .includes(value);
  });

  let user = null;
  for (const candidate of matchingCandidates) {
    if (await passwordMatches(candidate, password)) {
      user = candidate;
      break;
    }
  }

  if (!user) return sendFailure(res, "Invalid login details.", 401);

  const now = Math.floor(Date.now() / 1000);
  const admin = canAccessAdmin(user);
  const token = signToken({
    sub: user.id,
    role: user.role,
    admin,
    iat: now,
    exp: now + TOKEN_TTL_SECONDS
  });

  sendSuccess(res, {
    source: dataset.source,
    user: sanitizeUser(user),
    admin,
    token,
    nextPage: user.role === "student" ? "student.html" : "faculty.html"
  });
});

app.post("/api/auth/change-password", requireAuth(), validateRequest(schemas.changePassword), async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const nextPassword = String(newPassword || "");
  if (nextPassword.trim().length < 8) {
    return sendFailure(res, "New password must be at least 8 characters long.", 400);
  }

  const db = await getDb();
  const account = await findRoleAccountRecord(db, String(req.auth.role), String(req.auth.sub));
  if (!account?.doc) return sendFailure(res, "Account not found.", 404);
  if (!(await passwordMatches(account.doc, currentPassword))) {
    return sendFailure(res, "Current password is incorrect.", 401);
  }

  const collection = db.collection(account.collectionName);
  await collection.updateOne(
    { _id: account.doc._id },
    { $set: { password: await hashIfNeeded(nextPassword), updatedAt: new Date().toISOString() } }
  );
  invalidateDatasetCache();

  sendSuccess(res, { message: "Password updated successfully." });
});

app.get("/api/sections", requireAuth("faculty"), validateRequest(schemas.sectionList), async (req, res) => {
  const db = await getDb();
  const facultyId = String(req.auth.sub);
  const facultyObjectId = parseMongoId(facultyId);
  const sections = await db.collection("sections").find({
    $or: [
      { facultyId },
      ...(facultyObjectId ? [{ facultyId: facultyObjectId }] : [])
    ]
  }).toArray();

  sendSuccess(res, {
    source: "mongo",
    sections: sections.map((doc) => ({
      id: toId(doc._id || doc.id || doc.sectionId),
      name: doc.name || doc.sectionName || "",
      course: doc.course || doc.subject || "",
      facultyId: toId(doc.facultyId),
      mistakeTags: pickArray(doc, ["mistakeTags", "tags"]).map((t) => String(t).trim()).filter(Boolean)
    }))
  });
});

app.post("/api/sections", requireAuth("faculty"), validateRequest(schemas.sectionCreate), async (req, res) => {
  const { name, course, mistakeTags } = req.body || {};
  if (!String(name || "").trim()) return sendFailure(res, "Section name is required.", 400);

  const payload = {
    name: String(name).trim(),
    course: String(course || "").trim(),
    facultyId: String(req.auth.sub),
    mistakeTags: (Array.isArray(mistakeTags) ? mistakeTags : String(mistakeTags || "").split(",")).map((t) => String(t).trim()).filter(Boolean),
    assignments: []
  };

  const record = await sectionModel.create(payload);
  invalidateDatasetCache();
  sendSuccess(res, { section: record }, 201);
});

app.get("/api/sections/:id", requireAuth("faculty"), validateRequest(schemas.idParam), async (req, res) => {
  const record = await sectionModel.findById(req.params.id);
  if (!record) return sendFailure(res, "Section not found.", 404);
  sendSuccess(res, { section: record });
});

app.put("/api/sections/:id", requireAuth("faculty"), validateRequest(schemas.sectionUpdate), async (req, res) => {
  const payload = { ...req.body };
  delete payload._id;
  const record = await sectionModel.update(req.params.id, payload);
  invalidateDatasetCache();
  sendSuccess(res, { section: record });
});

app.delete("/api/sections/:id", requireAuth("faculty"), validateRequest(schemas.idParam), async (req, res) => {
  await sectionModel.remove(req.params.id);
  invalidateDatasetCache();
  sendSuccess(res, { ok: true });
});

app.get("/api/assignments", requireAuth(), validateRequest(schemas.assignmentList), async (req, res) => {
  const auth = req.auth;

  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const db = await getDb();

  if (auth?.role === "student") {
    const student = await db.collection("students").findOne({
      $or: [
        { _id: parseMongoId(auth.sub) },
        { id: auth.sub },
        { studentId: auth.sub }
      ].filter(Boolean)
    });
    const effectiveSectionId = sectionId || String(student?.sectionId || student?.classId || "").trim();
    const docs = await db.collection("assignments").find({
      $or: [
        { sectionId: effectiveSectionId },
        { classId: effectiveSectionId }
      ]
    }).toArray();
    const sectionDoc = effectiveSectionId && (await collectionExists(db, "sections"))
      ? await db.collection("sections").findOne({
        $or: [
          { _id: parseMongoId(effectiveSectionId) },
          { id: effectiveSectionId },
          { sectionId: effectiveSectionId }
        ].filter(Boolean)
      })
      : null;
    return sendSuccess(res, { assignments: mergeAssignmentsForSection(sectionDoc ? [sectionDoc] : [], docs, effectiveSectionId) });
  }

  if (auth?.role === "faculty") {
    const docs = await db.collection("assignments").find({
      $or: [
        { facultyId: String(auth.sub) },
        ...(parseMongoId(auth.sub) ? [{ facultyId: parseMongoId(auth.sub) }] : [])
      ]
    }).toArray();
    const filtered = sectionId
      ? docs.filter((doc) => String(doc.sectionId || doc.classId || "") === sectionId)
      : docs;
    return sendSuccess(res, { assignments: filtered.map(normalizeAssignment) });
  }

  const docs = await assignmentModel.findAll(sectionId ? { $or: [{ sectionId }, { classId: sectionId }] } : {});
  sendSuccess(res, { assignments: docs.map(normalizeAssignment) });
});

app.post("/api/assignments", requireAuth("faculty"), validateRequest(schemas.assignmentCreate), async (req, res) => {
  const { title, description, dueDate, maxScore, sectionId, topic, fileName, fileDataBase64, fileMimeType } = req.body || {};
  if (!String(title || "").trim()) return sendFailure(res, "Assignment title is required.", 400);
  if (!String(sectionId || "").trim()) return sendFailure(res, "sectionId is required.", 400);

  const db = await getDb();
  const owns = await facultyOwnsSection(db, String(req.auth.sub), String(sectionId).trim());
  if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);

  let storedFileUrl = "";
  const cleanFileName = String(fileName || "").trim();
  const cleanFileMimeType = String(fileMimeType || "").trim();
  const cleanFileData = String(fileDataBase64 || "").trim();

  if (cleanFileData) {
    const uploadsDir = path.join(__dirname, "uploads");
    await fsp.mkdir(uploadsDir, { recursive: true });

    const safeOriginal = cleanFileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "assignment-file.bin";
    const unique = crypto.randomBytes(8).toString("hex");
    const fileKey = `${unique}-${Date.now()}-${safeOriginal}`;
    const absolute = path.join(uploadsDir, fileKey);
    const buffer = Buffer.from(cleanFileData, "base64");

    if (buffer.length > 5 * 1024 * 1024) {
      return sendFailure(res, "File too large. Max 5MB.", 413);
    }

    await fsp.writeFile(absolute, buffer);
    storedFileUrl = `/uploads/${fileKey}`;
  }

  const payload = {
    title: String(title).trim(),
    description: String(description || "").trim(),
    dueDate: String(dueDate || "").trim(),
    maxScore: Number(maxScore ?? 100) || 100,
    sectionId: String(sectionId).trim(),
    classId: String(sectionId).trim(),
    facultyId: String(req.auth.sub),
    topic: String(topic || "").trim(),
    fileUrl: storedFileUrl,
    fileOriginalName: cleanFileName || "",
    fileMimeType: cleanFileMimeType || ""
  };

  const record = await assignmentModel.create(payload);

  await db.collection("sections").updateOne(
    { $or: [{ _id: parseMongoId(sectionId) }, { id: sectionId }, { sectionId }] },
    {
      $push: {
        assignments: {
          assignmentId: toId(record._id),
          title: record.title,
          description: record.description || "",
          dueDate: record.dueDate || "",
          maxScore: record.maxScore || payload.maxScore,
          topic: record.topic || "",
          fileUrl: record.fileUrl || "",
          fileOriginalName: record.fileOriginalName || "",
          fileMimeType: record.fileMimeType || "",
          createdAt: record.createdAt || new Date().toISOString()
        }
      },
      $set: { updatedAt: new Date().toISOString() }
    }
  );

  invalidateDatasetCache();
  sendSuccess(res, { assignment: record }, 201);
});

app.put("/api/assignments/:id", requireAuth("faculty"), validateRequest(schemas.assignmentUpdate), async (req, res) => {
  const payload = { ...req.body };
  delete payload._id;
  const record = await assignmentModel.update(req.params.id, payload);
  invalidateDatasetCache();
  sendSuccess(res, { assignment: record });
});

app.delete("/api/assignments/:id", requireAuth("faculty"), validateRequest(schemas.idParam), async (req, res) => {
  await assignmentModel.remove(req.params.id);
  invalidateDatasetCache();
  sendSuccess(res, { ok: true });
});

app.get("/api/submissions", requireAuth(), validateRequest(schemas.submissionList), async (req, res) => {
  const auth = req.auth;
  const db = await getDb();

  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const studentId = String(req.query.studentId || "").trim();

  const clauses = [];
  if (assignmentId) clauses.push({ assignmentId });

  if (auth.role === "student") {
    clauses.push({ studentId: String(auth.sub) });
  } else if (auth.role === "faculty") {
    if (!sectionId) return sendFailure(res, "sectionId is required for faculty.", 400);
    const owns = await facultyOwnsSection(db, String(auth.sub), sectionId);
    if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
    clauses.push({ $or: [{ sectionId }, { classId: sectionId }] });
  } else {
    return sendFailure(res, "Forbidden.", 403);
  }

  if (studentId && auth.role === "faculty") {
    clauses.push({ studentId });
  }

  const filter = clauses.length ? { $and: clauses } : {};

  const docs = await db.collection("submissions").find(filter).sort({ submittedAt: -1 }).limit(200).toArray();
  sendSuccess(res, { submissions: docs.map(normalizeSubmission) });
});

app.get("/api/assignment-feedback", requireAuth(), validateRequest(schemas.assignmentFeedbackList), async (req, res) => {
  const auth = req.auth;
  const db = await getDb();

  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const studentId = String(req.query.studentId || "").trim();

  if (!["student", "faculty"].includes(auth.role)) {
    return sendFailure(res, "Forbidden.", 403);
  }

  let feedback = (await loadFeedbackDocuments(db)).map((doc) => normalizeFeedback(doc));

  if (auth.role === "student") {
    const account = await findStudentAccount(db, String(auth.sub));
    const ids = studentIdentifierAliases(account || {}, { id: String(auth.sub) });
    feedback = feedback.filter((entry) => ids.includes(String(entry.studentId)));
  }

  if (auth.role === "faculty") {
    if (!sectionId) return sendFailure(res, "sectionId is required for faculty.", 400);
    const owns = await facultyOwnsSection(db, String(auth.sub), sectionId);
    if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
    feedback = feedback.filter((entry) => String(entry.facultyId) === String(auth.sub));
  }

  if (assignmentId) {
    feedback = feedback.filter((entry) => String(entry.assignmentId) === assignmentId);
  }

  if (studentId) {
    const account = await findStudentAccount(db, studentId);
    const ids = studentIdentifierAliases(account || {}, { id: studentId });
    feedback = feedback.filter((entry) => ids.includes(String(entry.studentId)));
  }

  if (sectionId) {
    const sectionDoc = (await collectionExists(db, "sections"))
      ? await db.collection("sections").findOne({ $or: [{ _id: parseMongoId(sectionId) }, { id: sectionId }, { sectionId }] })
      : null;
    const sectionIds = sectionIdentifierAliases(sectionDoc, sectionId);
    feedback = feedback.filter((entry) => sectionIds.includes(String(entry.sectionId || entry.classId)));
  }

  sendSuccess(res, { feedback: feedback.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 200) });
});

app.post("/api/course-evaluations", requireAuth("faculty"), validateRequest(schemas.courseEvaluationCreate), async (req, res) => {
  const { sectionId, title } = req.body || {};
  if (!String(sectionId || "").trim()) return sendFailure(res, "sectionId is required.", 400);

  const db = await getDb();
  const owns = await facultyOwnsSection(db, String(req.auth.sub), String(sectionId).trim());
  if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);

  const record = await courseEvaluationModel.create({
    facultyId: String(req.auth.sub),
    sectionId: String(sectionId).trim(),
    title: String(title || "Course Evaluation").trim()
  });

  invalidateDatasetCache();
  sendSuccess(res, { evaluation: record }, 201);
});

app.post("/api/evaluation-entries", requireAuth("student"), validateRequest(schemas.evaluationEntryCreate), async (req, res) => {
  const { evaluationId, rating, comment } = req.body || {};
  if (!String(evaluationId || "").trim()) return sendFailure(res, "evaluationId is required.", 400);
  const numericRating = Number(rating);
  if (!numericRating || numericRating < 1 || numericRating > 5) return sendFailure(res, "rating must be 1-5.", 400);

  const record = await evaluationEntryModel.create({
    evaluationId: String(evaluationId).trim(),
    studentId: String(req.auth.sub),
    rating: numericRating,
    comment: String(comment || "").trim()
  });

  invalidateDatasetCache();
  sendSuccess(res, { entry: record }, 201);
});

app.get("/api/course-evaluations/:id/summary", requireAuth("faculty"), validateRequest(schemas.idParam), async (req, res) => {
  const db = await getDb();
  const evaluationId = String(req.params.id);
  const entries = await db.collection("evaluationEntries").find({ evaluationId }).toArray();
  const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  entries.forEach((entry) => {
    const key = String(entry.rating || "");
    if (distribution[key] !== undefined) distribution[key] += 1;
  });
  const total = entries.length || 1;
  const average = Math.round((entries.reduce((sum, entry) => sum + Number(entry.rating || 0), 0) / total) * 10) / 10;

  sendSuccess(res, {
    evaluationId,
    count: entries.length,
    averageRating: average,
    distribution,
    comments: entries.filter((e) => String(e.comment || "").trim()).slice(0, 50).map((e) => ({
      rating: e.rating,
      comment: e.comment,
      createdAt: e.createdAt
    }))
  });
});

app.get("/api/faculty/dashboard", requireAuth("faculty"), validateRequest(schemas.facultyDashboard), async (req, res) => {
  const dataset = await loadDataset();
  const classId = req.query.classId || req.query.section || "";
  const facultyId = String(req.auth.sub);

  const dashboard = buildFacultyDashboard(dataset, facultyId, classId);
  const insightsSectionId = String(classId || dashboard.class?.id || "").trim();
  if (insightsSectionId) {
    try {
      dashboard.classInsights = await buildClassInsightsAggregated(insightsSectionId, String(req.query.assignmentId || ""));
    } catch (_error) {
      dashboard.classInsights = null;
    }
  }

  sendSuccess(res, dashboard);
});

app.get("/api/student/report", requireAuth("student"), async (req, res) => {
  const studentId = String(req.auth.sub);
  const report = await buildStudentReportAggregated(studentId)
    || buildStudentReport(await loadDataset(), studentId);
  if (!report) return sendFailure(res, "Student not found.", 404);
  sendSuccess(res, report);
});

app.get("/api/faculty/student-report", requireAuth("faculty"), validateRequest(schemas.facultyStudentReport), async (req, res) => {
  const studentId = String(req.query.studentId || "").trim();
  if (!studentId) return sendFailure(res, "studentId is required.", 400);

  const db = await getDb();
  const studentObjectId = parseMongoId(studentId);
  let studentDoc = (await collectionExists(db, "students"))
    ? await db.collection("students").findOne({
      $or: [
        ...(studentObjectId ? [{ _id: studentObjectId }] : []),
        { id: studentId },
        { studentId }
      ]
    })
    : null;

  if (!studentDoc && (await collectionExists(db, "users"))) {
    studentDoc = await db.collection("users").findOne({
      role: { $in: ["student", "Student"] },
      $or: [
        ...(studentObjectId ? [{ _id: studentObjectId }] : []),
        { id: studentId },
        { userId: studentId }
      ]
    });
  }

  const sectionId = String(studentDoc?.sectionId || studentDoc?.classId || "").trim();
  if (!sectionId) return sendFailure(res, "Student has no section assigned.", 400);

  const owns = await facultyOwnsSection(db, String(req.auth.sub), sectionId);
  if (!owns) return sendFailure(res, "Forbidden: student does not belong to your section.", 403);

  const report = await buildStudentReportAggregated(studentId)
    || buildStudentReport(await loadDataset(), studentId);
  if (!report) return sendFailure(res, "Student not found.", 404);
  sendSuccess(res, report);
});

app.get("/api/analytics/student-report", requireAuth(), validateRequest(schemas.analyticsStudentReport), async (req, res) => {
  const auth = req.auth;
  const studentId = auth.role === "student" ? String(auth.sub) : String(req.query.studentId || "").trim();
  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  if (auth.role === "faculty" && (!studentId || !sectionId)) return sendFailure(res, "studentId and sectionId are required.", 400);
  if (!["student", "faculty"].includes(auth.role)) return sendFailure(res, "Forbidden.", 403);

  if (auth.role === "faculty") {
    const db = await getDb();
    const owns = await facultyOwnsSection(db, String(auth.sub), sectionId);
    if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
  }

  const report = await buildStudentReportAggregated(studentId);
  if (!report) return sendFailure(res, "Student not found.", 404);
  sendSuccess(res, report);
});

app.get("/api/analytics/class-insights", requireAuth("faculty"), validateRequest(schemas.analyticsClassInsights), async (req, res) => {
  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const db = await getDb();
  const owns = await facultyOwnsSection(db, String(req.auth.sub), sectionId);
  if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
  const insights = await buildClassInsightsAggregated(sectionId, assignmentId);
  sendSuccess(res, insights);
});

app.get("/api/analytics/at-risk", requireAuth("faculty"), validateRequest(schemas.analyticsClassInsights), async (req, res) => {
  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const db = await getDb();
  const owns = await facultyOwnsSection(db, String(req.auth.sub), sectionId);
  if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
  const insights = await buildClassInsightsAggregated(sectionId, assignmentId);
  sendSuccess(res, { section: insights.section, atRiskStudents: insights.atRiskStudents });
});

app.get("/api/analytics/mistake-tags", requireAuth("faculty"), validateRequest(schemas.analyticsClassInsights), async (req, res) => {
  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const db = await getDb();
  const owns = await facultyOwnsSection(db, String(req.auth.sub), sectionId);
  if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
  const insights = await buildClassInsightsAggregated(sectionId, assignmentId);
  sendSuccess(res, { section: insights.section, commonMistakes: insights.commonMistakes });
});

app.get("/api/admin/overview", requireAdminAccess(), async (_req, res) => {
  const dataset = await loadDataset();
  sendSuccess(res, buildAdminOverview(dataset));
});

app.get("/api/admin/collections", requireAdminAccess(), (_req, res) => {
  sendSuccess(res, {
    collections: Object.keys(allowedCollections),
    metadata: {
      faculties: { label: "Faculty Accounts", description: "Faculty profiles, passwords, and department ownership." },
      students: { label: "Student Accounts", description: "Student records mapped to sections." },
      sections: { label: "Sections", description: "Teaching groups, courses, and section-level mistake tags." },
      assignments: { label: "Assignments", description: "Assignments with due dates, topics, and file details." },
      submissions: { label: "Submissions", description: "Student work, status, timestamps, and upload links." },
      assignmentFeedback: { label: "Assignment Feedback", description: "Scores, comments, and mistake tags used for analytics." },
      courseEvaluations: { label: "Course Evaluations", description: "Evaluation forms issued for sections." },
      evaluationEntries: { label: "Evaluation Entries", description: "Rating responses submitted by students." }
    },
    templates: {
      faculties: { name: "", email: "", password: "", department: "", role: "faculty", sectionIds: [] },
      students: { name: "", email: "", password: "", sectionId: "", role: "student" },
      sections: { name: "", course: "", facultyId: "", mistakeTags: DEFAULT_TAGS, assignments: [] },
      assignments: { title: "", description: "", dueDate: "", maxScore: 100, facultyId: "", sectionId: "", topic: "" },
      submissions: { studentId: "", assignmentId: "", assignmentTitle: "", sectionId: "", sectionName: "", content: "", fileUrl: "", status: "pending", submittedLate: false },
      assignmentFeedback: { submissionId: "", facultyId: "", studentId: "", assignmentId: "", assignmentTitle: "", sectionId: "", sectionName: "", score: 0, comment: "", mistakeTags: [] },
      courseEvaluations: { facultyId: "", sectionId: "", title: "Course Evaluation" },
      evaluationEntries: { evaluationId: "", studentId: "", rating: 5, comment: "" }
    }
  });
});

app.get("/api/admin/records/:collection", requireAdminAccess(), validateRequest(schemas.adminCollectionParams), async (req, res) => {
  const model = getModel(req.params.collection);
  const records = await model.findAll();
  sendSuccess(res, { records: records.map((record) => sanitizeAdminRecord(req.params.collection, record)) });
});

app.post("/api/admin/records/:collection", requireAdminAccess(), validateRequest(schemas.adminCollectionParams), async (req, res) => {
  const model = getModel(req.params.collection);
  const payload = await preprocessAdminDocument(req.params.collection, req.body || {});
  const record = await model.create(payload);
  invalidateDatasetCache();
  sendSuccess(res, { record: sanitizeAdminRecord(req.params.collection, record) }, 201);
});

app.put("/api/admin/records/:collection/:id", requireAdminAccess(), validateRequest(schemas.adminRecordParams), async (req, res) => {
  const model = getModel(req.params.collection);
  const payload = await preprocessAdminDocument(req.params.collection, req.body || {});
  const record = await model.update(req.params.id, payload);
  invalidateDatasetCache();
  sendSuccess(res, { record: sanitizeAdminRecord(req.params.collection, record) });
});

app.delete("/api/admin/records/:collection/:id", requireAdminAccess(), validateRequest(schemas.adminRecordParams), async (req, res) => {
  const model = getModel(req.params.collection);
  await model.remove(req.params.id);
  invalidateDatasetCache();
  sendSuccess(res, { ok: true });
});

app.post("/api/submissions", requireAuth("student"), validateRequest(schemas.studentSubmissionCreate), async (req, res) => {
  const { assignmentId, content, fileUrl, fileName, fileDataBase64, fileMimeType } = req.body || {};
  const studentId = String(req.auth.sub);

  const cleanContent = String(content || "").trim();
  const cleanFileUrl = String(fileUrl || "").trim();
  const cleanFileName = String(fileName || "").trim();
  const cleanFileMimeType = String(fileMimeType || "").trim();
  const cleanFileData = String(fileDataBase64 || "").trim();

  if (!studentId || !assignmentId || (!cleanContent && !cleanFileUrl && !cleanFileData)) {
    return sendFailure(res, "assignmentId and either content or a file are required.", 400);
  }

  const db = await getDb();
  const dataset = await loadDataset();
  const student = dataset.users.find((user) => user.id === String(studentId) && user.role === "student");
  const assignmentObjectId = parseMongoId(assignmentId);
  let assignmentDoc = await db.collection("assignments").findOne({
    $or: [
      ...(assignmentObjectId ? [{ _id: assignmentObjectId }] : []),
      { id: String(assignmentId) },
      { assignmentId: String(assignmentId) }
    ]
  });

  if (!assignmentDoc && student?.classId && await collectionExists(db, "sections")) {
    const sectionDoc = await db.collection("sections").findOne({
      $or: [
        { _id: parseMongoId(student.classId) },
        { id: student.classId },
        { sectionId: student.classId }
      ].filter(Boolean)
    });
    const sectionAssignment = pickArray(sectionDoc || {}, ["assignments", "tasks", "assignmentList"])
      .find((item) => String(pickFirst(item, ["assignmentId", "id", "_id"], "")) === String(assignmentId));
    if (sectionAssignment) {
      assignmentDoc = {
        ...sectionAssignment,
        _id: pickFirst(sectionAssignment, ["assignmentId", "id", "_id"], assignmentId),
        sectionId: student.classId,
        classId: student.classId,
        sectionName: student.className,
        className: student.className
      };
    }
  }

  const assignment = assignmentDoc ? normalizeAssignment(assignmentDoc) : null;
  if (!student) return sendFailure(res, "Invalid studentId.", 400);
  if (!assignment) return sendFailure(res, "Invalid assignmentId.", 400);
  if (student.classId && assignment.classId && String(student.classId) !== String(assignment.classId)) {
    return sendFailure(res, "This assignment does not belong to your section.", 403);
  }

  const submittedAt = new Date().toISOString();
  const dueDate = assignment.dueDate ? new Date(assignment.dueDate) : null;
  const submittedLate = Boolean(dueDate && !Number.isNaN(dueDate.getTime()) && new Date(submittedAt) > dueDate);
  const status = submittedLate ? "late" : "pending";

  let storedFileUrl = cleanFileUrl;

  if (cleanFileData) {
    const uploadsDir = path.join(__dirname, "uploads");
    await fsp.mkdir(uploadsDir, { recursive: true });

    const safeOriginal = cleanFileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "upload.bin";
    const unique = crypto.randomBytes(8).toString("hex");
    const fileKey = `${unique}-${Date.now()}-${safeOriginal}`;
    const absolute = path.join(uploadsDir, fileKey);

    const buffer = Buffer.from(cleanFileData, "base64");
    if (buffer.length > 5 * 1024 * 1024) {
      return sendFailure(res, "File too large. Max 5MB.", 413);
    }

    await fsp.writeFile(absolute, buffer);
    storedFileUrl = `/uploads/${fileKey}`;
  }

  const record = await submissionModel.create({
    studentId: String(studentId),
    assignmentId: String(assignmentId),
    assignmentTitle: assignment.title,
    sectionId: assignment.classId || student.classId || "",
    sectionName: assignment.className || student.className || "",
    classId: assignment.classId || student.classId || "",
    className: assignment.className || student.className || "",
    content: cleanContent,
    fileUrl: storedFileUrl,
    fileOriginalName: cleanFileName || "",
    fileMimeType: cleanFileMimeType || "",
    status,
    submittedLate,
    submittedAt
  });
  invalidateDatasetCache();

  const report = await buildStudentReportAggregated(String(studentId))
    || buildStudentReport(await loadDataset(), String(studentId));

  sendSuccess(res, {
    message: "Submission saved successfully.",
    submission: normalizeSubmission(record),
    report
  }, 201);
});

app.post("/api/feedback", requireAuth("faculty"), validateRequest(schemas.feedbackCreate), async (req, res) => {
  const { studentId, assignmentId, assignmentTitle, comments, score, tags, submissionId, content } = req.body || {};
  const facultyId = String(req.auth.sub);
  const feedbackText = String(comments || "").trim();

  if (!facultyId || !studentId || !assignmentId || !feedbackText || Number.isNaN(Number(score))) {
    return sendFailure(res, "Missing required grading fields.", 400);
  }

  const dataset = await loadDataset();
  const faculty = dataset.users.find((user) => user.id === String(facultyId) && user.role === "faculty");
  const student = dataset.users.find((user) => user.id === String(studentId) && user.role === "student");
  const assignment = dataset.assignments.find((asg) => asg.id === String(assignmentId));

  if (!faculty) return sendFailure(res, "Invalid facultyId.", 400);
  if (!student) return sendFailure(res, "Invalid studentId.", 400);
  if (!assignment) return sendFailure(res, "Invalid assignmentId.", 400);
  if (String(assignment.facultyId || "") && String(assignment.facultyId) !== String(faculty.id)) {
    return sendFailure(res, "Forbidden: assignment does not belong to this faculty.", 403);
  }

  const tagList = Array.isArray(tags)
    ? tags.map((t) => String(t).trim()).filter(Boolean)
    : String(tags || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

  const submission = await ensureSubmissionRecord({
    submissionId,
    studentId,
    assignmentId,
    assignmentTitle: assignmentTitle || assignment.title,
    classId: assignment.classId || student.classId || "",
    className: assignment.className || student.className || "",
    content
  });

  const record = await assignmentFeedbackModel.create({
    submissionId: submission.id,
    facultyId: String(facultyId),
    studentId: String(studentId),
    assignmentId: String(assignmentId),
    assignmentTitle: assignmentTitle || assignment.title,
    sectionId: assignment.classId || student.classId || "",
    sectionName: assignment.className || student.className || "",
    classId: assignment.classId || student.classId || "",
    className: assignment.className || student.className || "",
    score: Number(score),
    comment: feedbackText,
    comments: feedbackText,
    mistakeTags: tagList.length ? tagList : deriveTagsFromText(feedbackText),
    tags: tagList.length ? tagList : deriveTagsFromText(feedbackText)
  });

  await updateSubmissionStatus(submission.id, "reviewed");
  invalidateDatasetCache();
  const refreshed = await loadDataset();
  const report = buildStudentReport(refreshed, String(studentId));

  sendSuccess(res, {
    message: "Feedback saved successfully.",
    entry: normalizeFeedback(record),
    dashboard: buildFacultyDashboard(refreshed, facultyId, assignment.classId || student.classId || ""),
    report
  });
});

app.get("/api/health", async (_req, res) => {
  await getDb();
  sendSuccess(res, {
    ok: true,
    port: PORT,
    dataSource: "mongo",
    dbName: DB_NAME,
    uptimeSeconds: Math.round(process.uptime()),
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    cache: {
      enabled: true,
      ttlMs: DATASET_CACHE_TTL_MS,
      warm: Boolean(datasetCache.value),
      refreshedAt: datasetCache.refreshedAt ? new Date(datasetCache.refreshedAt).toISOString() : null
    },
    memory: {
      rssMb: Math.round(process.memoryUsage().rss / 1024 / 1024),
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / 1024 / 1024)
    }
  });
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((error, _req, res, _next) => {
  const status = error.statusCode || 500;
  const message = status === 408 ? "Request timed out." : (error.message || "Internal server error.");
  const details = Array.isArray(error.details) ? error.details : undefined;
  if (status >= 500) {
    logger.error("request.failed", {
      requestId: _req.requestId || "",
      method: _req.method,
      path: _req.originalUrl,
      statusCode: status,
      error
    });
  } else {
    logger.warn("request.rejected", {
      requestId: _req.requestId || "",
      method: _req.method,
      path: _req.originalUrl,
      statusCode: status,
      reason: message,
      details
    });
  }
  sendFailure(res, message, status, { requestId: _req.requestId || "", ...(details ? { details } : {}) });
});

app.listen(PORT, () => {
  logger.info("server.started", {
    port: PORT,
    dbName: DB_NAME,
    requestTimeoutMs: REQUEST_TIMEOUT_MS,
    rateLimitWindowMs: config.rateLimitWindowMs
  });
});

process.on("unhandledRejection", (error) => {
  logger.error("process.unhandledRejection", { error });
});

process.on("uncaughtException", (error) => {
  logger.error("process.uncaughtException", { error });
});
