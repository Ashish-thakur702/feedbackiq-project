require("dotenv").config();

const express = require("express");
const cors = require("cors");
const path = require("path");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { ObjectId } = require("mongodb");
const fsp = require("fs/promises");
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
const PORT = Number(process.env.PORT) || 3000;
const PASSWORD_ROUNDS = 10;

app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.static(__dirname));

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

function sendSuccess(res, data = {}, status = 200) {
  return res.status(status).json({ success: true, data });
}

function sendFailure(res, message, status = 400, data = undefined) {
  const payload = { success: false, message: String(message || "Request failed.") };
  if (data !== undefined) payload.data = data;
  return res.status(status).json(payload);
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
    next();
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
  if (payload.role) payload.role = String(payload.role).toLowerCase();
  return payload;
}

async function collectionExists(db, name) {
  const cursor = db.listCollections({ name }, { nameOnly: true });
  return Boolean(await cursor.next());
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

async function loadDataset() {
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

  let feedbackDocs = [];
  if (await collectionExists(db, "assignmentFeedback")) {
    feedbackDocs = await assignmentFeedbackModel.findAll();
  } else if (await collectionExists(db, "feedback")) {
    feedbackDocs = await legacyFeedbackModel.findAll();
  }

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

  return {
    source: "mongo",
    users,
    sections,
    assignments,
    submissions,
    feedback,
    courseEvaluations: courseEvaluationDocs,
    evaluationEntries: evaluationEntryDocs
  };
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

  return { source: dataset.source, counts, topCategories };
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

async function buildStudentReportAggregated(studentId) {
  const db = await getDb();
  const studentDoc = await findStudentAccount(db, String(studentId || "").trim());
  if (!studentDoc) return null;

  const student = normalizeUser({ ...studentDoc, role: "student" });
  const sectionId = String(studentDoc.sectionId || studentDoc.classId || student.classId || "").trim();
  const feedbackCollection = await feedbackCollectionName(db);

  const [sectionDoc, assignmentDocs, submissionDocs, feedbackDocs, topTags, sectionAverageAgg] = await Promise.all([
    sectionId && (await collectionExists(db, "sections"))
      ? db.collection("sections").findOne({ $or: [{ _id: parseMongoId(sectionId) }, { id: sectionId }, { sectionId }] })
      : null,
    db.collection("assignments").find({ $or: [{ sectionId }, { classId: sectionId }] }).toArray(),
    db.collection("submissions").find({ studentId: student.id }).sort({ submittedAt: -1 }).limit(200).toArray(),
    db.collection(feedbackCollection).find({ studentId: student.id }).sort({ createdAt: 1 }).limit(500).toArray(),
    db.collection(feedbackCollection).aggregate([
      { $match: { studentId: student.id } },
      { $project: { tags: { $ifNull: ["$mistakeTags", "$tags"] } } },
      { $unwind: "$tags" },
      { $group: { _id: "$tags", hits: { $sum: 1 } } },
      { $sort: { hits: -1 } },
      { $limit: 5 },
      { $project: { _id: 0, label: "$_id", hits: 1 } }
    ]).toArray(),
    sectionId
      ? db.collection(feedbackCollection).aggregate([
        { $match: { $or: [{ sectionId }, { classId: sectionId }] } },
        { $group: { _id: null, averageScore: { $avg: "$score" } } }
      ]).toArray()
      : []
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
  const classAverageScore = Math.round(((sectionAverageAgg[0]?.averageScore ?? 0) || 0) * 10) / 10;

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

  const topMistakes = topTags.map((item, index) => ({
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
      maxScore: asg.maxScore || 100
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
  const feedbackCollection = await feedbackCollectionName(db);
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

  const matchSection = { $or: [{ sectionId: cleanSectionId }, { classId: cleanSectionId }] };
  const match = cleanAssignmentId
    ? { $and: [matchSection, { assignmentId: cleanAssignmentId }] }
    : matchSection;

  const [scoreBuckets, commonMistakes, heatmapPairs, atRiskAgg] = await Promise.all([
    db.collection(feedbackCollection).aggregate([
      { $match: match },
      { $project: { score: { $ifNull: ["$score", 0] } } },
      { $project: { bucketStart: { $multiply: [{ $floor: { $divide: ["$score", 10] } }, 10] } } },
      { $group: { _id: "$bucketStart", count: { $sum: 1 } } },
      { $sort: { _id: 1 } },
      { $project: { _id: 0, range: { $concat: [{ $toString: "$_id" }, "-",
        { $toString: { $add: ["$_id", 9] } }] }, count: 1 } }
    ]).toArray(),
    db.collection(feedbackCollection).aggregate([
      { $match: match },
      { $project: { tags: { $ifNull: ["$mistakeTags", "$tags"] } } },
      { $unwind: "$tags" },
      { $group: { _id: "$tags", hits: { $sum: 1 } } },
      { $sort: { hits: -1 } },
      { $limit: 12 },
      { $project: { _id: 0, label: "$_id", hits: 1 } }
    ]).toArray(),
    db.collection(feedbackCollection).aggregate([
      { $match: matchSection },
      { $project: { studentId: 1, tags: { $ifNull: ["$mistakeTags", "$tags"] } } },
      { $unwind: "$tags" },
      { $group: { _id: { studentId: "$studentId", tag: "$tags" }, hits: { $sum: 1 } } },
      { $project: { _id: 0, studentId: "$_id.studentId", tag: "$_id.tag", hits: 1 } },
      { $sort: { hits: -1 } },
      { $limit: 500 }
    ]).toArray(),
    db.collection(feedbackCollection).aggregate([
      { $match: matchSection },
      { $sort: { createdAt: -1 } },
      { $group: { _id: "$studentId", scores: { $push: "$score" }, avg: { $avg: "$score" }, count: { $sum: 1 } } },
      { $project: { scores: { $slice: ["$scores", 3] }, avg: 1, count: 1 } },
      {
        $project: {
          avg: 1,
          count: 1,
          last3: "$scores",
          atRisk: {
            $and: [
              { $eq: [{ $size: "$scores" }, 3] },
              { $lt: [{ $arrayElemAt: ["$scores", 0] }, { $arrayElemAt: ["$scores", 1] }] },
              { $lt: [{ $arrayElemAt: ["$scores", 1] }, { $arrayElemAt: ["$scores", 2] }] }
            ]
          }
        }
      },
      { $match: { atRisk: true } },
      { $sort: { avg: 1 } },
      { $limit: 20 },
      { $project: { _id: 0, studentId: "$_id", averageScore: { $round: ["$avg", 1] }, last3: "$last3", gradedCount: "$count" } }
    ]).toArray()
  ]);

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

app.get("/api/metadata/tags", (_req, res) => {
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

app.get("/api/auth/accounts", async (req, res) => {
  const role = req.query.role === "student" ? "student" : "faculty";
  const dataset = await loadDataset();
  const accounts = dataset.users.filter((user) => user.role === role);
  sendSuccess(res, { source: dataset.source, role, accounts: accounts.map(sanitizeUser) });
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

app.post("/api/auth/login", async (req, res) => {
  const { role, identifier, password } = req.body || {};
  if (!role || !identifier) {
    return sendFailure(res, "Role and identifier are required.", 400);
  }

  const dataset = await loadDataset();
  const value = String(identifier).trim().toLowerCase();
  const candidates = dataset.users.filter((user) => user.role === String(role).toLowerCase());

  const user = candidates.find((item) => {
    return [item.id, item.email, item.name]
      .filter(Boolean)
      .map((entry) => String(entry).trim().toLowerCase())
      .includes(value);
  });

  if (!user || !(await passwordMatches(user, password))) return sendFailure(res, "Invalid login details.", 401);

  const now = Math.floor(Date.now() / 1000);
  const token = signToken({
    sub: user.id,
    role: user.role,
    iat: now,
    exp: now + TOKEN_TTL_SECONDS
  });

  sendSuccess(res, {
    source: dataset.source,
    user: sanitizeUser(user),
    token,
    nextPage: user.role === "student" ? "student.html" : "faculty.html"
  });
});

app.get("/api/sections", requireAuth("faculty"), async (req, res) => {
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

app.post("/api/sections", requireAuth("faculty"), async (req, res) => {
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
  sendSuccess(res, { section: record }, 201);
});

app.get("/api/sections/:id", requireAuth("faculty"), async (req, res) => {
  const record = await sectionModel.findById(req.params.id);
  if (!record) return sendFailure(res, "Section not found.", 404);
  sendSuccess(res, { section: record });
});

app.put("/api/sections/:id", requireAuth("faculty"), async (req, res) => {
  const payload = { ...req.body };
  delete payload._id;
  const record = await sectionModel.update(req.params.id, payload);
  sendSuccess(res, { section: record });
});

app.delete("/api/sections/:id", requireAuth("faculty"), async (req, res) => {
  await sectionModel.remove(req.params.id);
  sendSuccess(res, { ok: true });
});

app.get("/api/assignments", requireAuth(), async (req, res) => {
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

app.post("/api/assignments", requireAuth("faculty"), async (req, res) => {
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

  sendSuccess(res, { assignment: record }, 201);
});

app.put("/api/assignments/:id", requireAuth("faculty"), async (req, res) => {
  const payload = { ...req.body };
  delete payload._id;
  const record = await assignmentModel.update(req.params.id, payload);
  sendSuccess(res, { assignment: record });
});

app.delete("/api/assignments/:id", requireAuth("faculty"), async (req, res) => {
  await assignmentModel.remove(req.params.id);
  sendSuccess(res, { ok: true });
});

app.get("/api/submissions", requireAuth(), async (req, res) => {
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

app.get("/api/assignment-feedback", requireAuth(), async (req, res) => {
  const auth = req.auth;
  const db = await getDb();

  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const studentId = String(req.query.studentId || "").trim();

  const clauses = [];
  if (assignmentId) clauses.push({ assignmentId });
  if (studentId) clauses.push({ studentId });
  if (auth.role === "student") {
    clauses.push({ studentId: String(auth.sub) });
  } else if (auth.role === "faculty") {
    if (!sectionId) return sendFailure(res, "sectionId is required for faculty.", 400);
    const owns = await facultyOwnsSection(db, String(auth.sub), sectionId);
    if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
    clauses.push({ $or: [{ sectionId }, { classId: sectionId }] });
    const facultyObjectId = parseMongoId(auth.sub);
    clauses.push({
      $or: [
        { facultyId: String(auth.sub) },
        ...(facultyObjectId ? [{ facultyId: facultyObjectId }] : [])
      ]
    });
  } else {
    return sendFailure(res, "Forbidden.", 403);
  }
  if (sectionId && auth.role === "student") clauses.push({ $or: [{ sectionId }, { classId: sectionId }] });

  const filter = clauses.length ? { $and: clauses } : {};

  const docs = await db.collection("assignmentFeedback").find(filter).sort({ createdAt: -1 }).limit(200).toArray();
  sendSuccess(res, { feedback: docs.map(normalizeFeedback) });
});

app.post("/api/course-evaluations", requireAuth("faculty"), async (req, res) => {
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

  sendSuccess(res, { evaluation: record }, 201);
});

app.post("/api/evaluation-entries", requireAuth("student"), async (req, res) => {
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

  sendSuccess(res, { entry: record }, 201);
});

app.get("/api/course-evaluations/:id/summary", requireAuth("faculty"), async (req, res) => {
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

app.get("/api/faculty/dashboard", requireAuth("faculty"), async (req, res) => {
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

app.get("/api/faculty/student-report", requireAuth("faculty"), async (req, res) => {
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

app.get("/api/analytics/student-report", requireAuth(), async (req, res) => {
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

app.get("/api/analytics/class-insights", requireAuth("faculty"), async (req, res) => {
  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const db = await getDb();
  const owns = await facultyOwnsSection(db, String(req.auth.sub), sectionId);
  if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
  const insights = await buildClassInsightsAggregated(sectionId, assignmentId);
  sendSuccess(res, insights);
});

app.get("/api/analytics/at-risk", requireAuth("faculty"), async (req, res) => {
  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const db = await getDb();
  const owns = await facultyOwnsSection(db, String(req.auth.sub), sectionId);
  if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
  const insights = await buildClassInsightsAggregated(sectionId, assignmentId);
  sendSuccess(res, { section: insights.section, atRiskStudents: insights.atRiskStudents });
});

app.get("/api/analytics/mistake-tags", requireAuth("faculty"), async (req, res) => {
  const sectionId = String(req.query.sectionId || req.query.classId || "").trim();
  const assignmentId = String(req.query.assignmentId || "").trim();
  const db = await getDb();
  const owns = await facultyOwnsSection(db, String(req.auth.sub), sectionId);
  if (!owns) return sendFailure(res, "Forbidden: section does not belong to this faculty.", 403);
  const insights = await buildClassInsightsAggregated(sectionId, assignmentId);
  sendSuccess(res, { section: insights.section, commonMistakes: insights.commonMistakes });
});

app.get("/api/admin/overview", async (_req, res) => {
  const dataset = await loadDataset();
  if (!ENABLE_ADMIN) return sendFailure(res, "Admin API disabled.", 403);
  const token = bearerToken(_req);
  const auth = token ? verifyToken(token) : null;
  if (!auth || auth.role !== "faculty") return sendFailure(res, "Authentication required.", 401);
  sendSuccess(res, buildAdminOverview(dataset));
});

app.get("/api/admin/collections", (_req, res) => {
  if (!ENABLE_ADMIN) return sendFailure(res, "Admin API disabled.", 403);
  const token = bearerToken(_req);
  const auth = token ? verifyToken(token) : null;
  if (!auth || auth.role !== "faculty") return sendFailure(res, "Authentication required.", 401);

  sendSuccess(res, {
    collections: Object.keys(allowedCollections),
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

app.get("/api/admin/records/:collection", async (req, res) => {
  if (!ENABLE_ADMIN) return sendFailure(res, "Admin API disabled.", 403);
  const token = bearerToken(req);
  const auth = token ? verifyToken(token) : null;
  if (!auth || auth.role !== "faculty") return sendFailure(res, "Authentication required.", 401);
  const model = getModel(req.params.collection);
  const records = await model.findAll();
  sendSuccess(res, { records });
});

app.post("/api/admin/records/:collection", async (req, res) => {
  if (!ENABLE_ADMIN) return sendFailure(res, "Admin API disabled.", 403);
  const token = bearerToken(req);
  const auth = token ? verifyToken(token) : null;
  if (!auth || auth.role !== "faculty") return sendFailure(res, "Authentication required.", 401);
  const model = getModel(req.params.collection);
  const payload = await preprocessAdminDocument(req.params.collection, req.body || {});
  const record = await model.create(payload);
  sendSuccess(res, { record }, 201);
});

app.put("/api/admin/records/:collection/:id", async (req, res) => {
  if (!ENABLE_ADMIN) return sendFailure(res, "Admin API disabled.", 403);
  const token = bearerToken(req);
  const auth = token ? verifyToken(token) : null;
  if (!auth || auth.role !== "faculty") return sendFailure(res, "Authentication required.", 401);
  const model = getModel(req.params.collection);
  const payload = await preprocessAdminDocument(req.params.collection, req.body || {});
  const record = await model.update(req.params.id, payload);
  sendSuccess(res, { record });
});

app.delete("/api/admin/records/:collection/:id", async (req, res) => {
  if (!ENABLE_ADMIN) return sendFailure(res, "Admin API disabled.", 403);
  const token = bearerToken(req);
  const auth = token ? verifyToken(token) : null;
  if (!auth || auth.role !== "faculty") return sendFailure(res, "Authentication required.", 401);
  const model = getModel(req.params.collection);
  await model.remove(req.params.id);
  sendSuccess(res, { ok: true });
});

app.post("/api/submissions", requireAuth("student"), async (req, res) => {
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

  const report = await buildStudentReportAggregated(String(studentId))
    || buildStudentReport(await loadDataset(), String(studentId));

  sendSuccess(res, {
    message: "Submission saved successfully.",
    submission: normalizeSubmission(record),
    report
  }, 201);
});

app.post("/api/feedback", requireAuth("faculty"), async (req, res) => {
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
  sendSuccess(res, { ok: true, port: PORT, dataSource: "mongo", dbName: DB_NAME });
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((error, _req, res, _next) => {
  const status = error.statusCode || 500;
  if (status >= 500) console.error(error);
  sendFailure(res, error.message || "Internal server error.", status);
});

app.listen(PORT, () => {
  console.log(`Build a platform server running on http://localhost:${PORT}`);
});
