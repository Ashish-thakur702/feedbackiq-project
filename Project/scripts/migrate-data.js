require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });

const bcrypt = require("bcryptjs");
const { getDb, DB_NAME } = require("../models/db");

const PASSWORD_ROUNDS = 10;

async function hashIfNeeded(password) {
  if (!password) return password;
  const value = String(password);
  if (value.startsWith("$2")) return value;
  return bcrypt.hash(value, PASSWORD_ROUNDS);
}

async function collectionExists(db, name) {
  const cursor = db.listCollections({ name }, { nameOnly: true });
  return Boolean(await cursor.next());
}

function normalizeRole(role, fallback) {
  const value = String(role || fallback || "").toLowerCase();
  if (value === "faculty" || value === "teacher") return "faculty";
  return "student";
}

async function upsertUser(users, payload) {
  const email = String(payload.email || "").trim().toLowerCase();
  const name = String(payload.name || "").trim();
  const key = email || name;
  if (!key) return null;

  const existing = await users.findOne({
    $or: [
      ...(email ? [{ email }] : []),
      ...(name ? [{ name }] : [])
    ]
  });

  if (existing) {
    await users.updateOne({ _id: existing._id }, { $set: { ...payload, updatedAt: new Date().toISOString() } });
    return existing._id;
  }

  const now = new Date().toISOString();
  const result = await users.insertOne({ ...payload, createdAt: now, updatedAt: now });
  return result.insertedId;
}

async function migrateLegacyAccounts(db) {
  const users = db.collection("users");
  const migrated = { students: 0, faculties: 0, usersUpdated: 0 };

  const hasLegacyStudents = await collectionExists(db, "students");
  const hasLegacyFaculties = await collectionExists(db, "faculties");

  if (!hasLegacyStudents && !hasLegacyFaculties) return migrated;

  if (hasLegacyStudents) {
    const legacy = db.collection("students");
    const docs = await legacy.find({}).toArray();
    for (const doc of docs) {
      const password = await hashIfNeeded(doc.password || doc.pass || doc.pin || "");
      const role = normalizeRole(doc.role, "student");
      const payload = {
        name: doc.name || doc.fullName || doc.studentName || "",
        email: String(doc.email || doc.mail || doc.username || "").trim().toLowerCase(),
        password: password || "",
        role,
        classId: String(doc.classId || doc.sectionId || doc.batchId || "").trim(),
        className: String(doc.className || doc.sectionName || doc.batchName || "").trim()
      };
      await upsertUser(users, payload);
      migrated.students += 1;
    }
  }

  if (hasLegacyFaculties) {
    const legacy = db.collection("faculties");
    const docs = await legacy.find({}).toArray();
    for (const doc of docs) {
      const password = await hashIfNeeded(doc.password || doc.pass || doc.pin || "");
      const role = normalizeRole(doc.role, "faculty");
      const payload = {
        name: doc.name || doc.fullName || doc.facultyName || "",
        email: String(doc.email || doc.mail || doc.username || "").trim().toLowerCase(),
        password: password || "",
        role,
        department: String(doc.department || doc.dept || "").trim()
      };
      await upsertUser(users, payload);
      migrated.faculties += 1;
    }
  }

  return migrated;
}

async function ensureAssignmentsFromSections(db) {
  const assignments = db.collection("assignments");
  const count = await assignments.countDocuments();
  if (count > 0) return { created: 0, skipped: count };

  const hasSections = await collectionExists(db, "sections");
  if (!hasSections) return { created: 0, skipped: 0 };

  const sections = await db.collection("sections").find({}).toArray();
  let created = 0;

  for (const section of sections) {
    const classId = String(section.id || section.sectionId || section._id || "").trim();
    const className = String(section.name || section.sectionName || classId).trim();
    const facultyId = String(section.facultyId || section.instructorId || "").trim();
    const topicFallback = String(section.course || section.courseName || section.subject || "").trim();

    const rawAssignments = Array.isArray(section.assignments) ? section.assignments : [];
    for (const item of rawAssignments) {
      const assignmentId = String(item.id || item.assignmentId || item._id || "").trim();
      const title = String(item.title || item.name || item.assignmentTitle || "").trim();
      const doc = {
        assignmentId: assignmentId || undefined,
        title: title || "Assignment",
        topic: String(item.topic || topicFallback || "").trim(),
        description: String(item.description || item.details || "").trim(),
        facultyId,
        classId,
        className
      };

      const duplicate = assignmentId ? await assignments.findOne({ assignmentId }) : null;
      if (duplicate) continue;

      await assignments.insertOne({
        ...doc,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      });
      created += 1;
    }
  }

  return { created, skipped: 0 };
}

async function migrateSubmissions(db) {
  const migrated = { updated: 0, total: 0 };
  const hasSubmissions = await collectionExists(db, "submissions");
  if (!hasSubmissions) return migrated;

  const submissions = db.collection("submissions");
  const docs = await submissions.find({}).toArray();
  migrated.total = docs.length;

  for (const doc of docs) {
    const updates = {};

    if (doc.sectionId && !doc.classId) updates.classId = String(doc.sectionId);
    if (doc.sectionName && !doc.className) updates.className = String(doc.sectionName);

    if (!doc.assignmentTitle && doc.assignmentId) {
      const asg = await db.collection("assignments").findOne({ $or: [{ assignmentId: String(doc.assignmentId) }, { _id: doc.assignmentId }] });
      if (asg?.title) updates.assignmentTitle = asg.title;
    }

    if (doc.status === "submitted") updates.status = "pending";
    if (doc.status === "graded") updates.status = "reviewed";
    if (!doc.fileUrl) updates.fileUrl = "";
    if (!doc.submittedAt) updates.submittedAt = doc.createdAt || new Date().toISOString();
    if (!doc.createdAt) updates.createdAt = doc.submittedAt || new Date().toISOString();
    if (!doc.updatedAt) updates.updatedAt = new Date().toISOString();

    if (Object.keys(updates).length) {
      await submissions.updateOne({ _id: doc._id }, { $set: updates });
      migrated.updated += 1;
    }
  }

  return migrated;
}

async function migrateFeedback(db) {
  const migrated = { created: 0, totalLegacy: 0, sourceCollection: "", targetCollection: "assignmentFeedback" };

  const hasLegacyFeedback = await collectionExists(db, "feedback");
  const hasLegacyAssignmentFeedback = await collectionExists(db, "assignmentFeedback");

  if (!hasLegacyFeedback && !hasLegacyAssignmentFeedback) return migrated;

  // Prefer migrating from `feedback` (older app naming) into the canonical `assignmentFeedback` collection.
  // If `assignmentFeedback` already exists, we treat it as canonical and do not duplicate.
  if (!hasLegacyFeedback || hasLegacyAssignmentFeedback) {
    migrated.sourceCollection = hasLegacyAssignmentFeedback ? "assignmentFeedback" : "none";
    return migrated;
  }

  migrated.sourceCollection = "feedback";

  const legacy = db.collection("feedback");
  const target = db.collection("assignmentFeedback");
  const docs = await legacy.find({}).toArray();
  migrated.totalLegacy = docs.length;

  for (const doc of docs) {
    const assignmentId = String(doc.assignmentId || "").trim();
    const studentId = String(doc.studentId || "").trim();
    const facultyId = String(doc.facultyId || "").trim();
    const comments = String(doc.comments || doc.comment || doc.text || "").trim();
    const score = Number(doc.score || doc.marks || 0) || 0;

    const tags = Array.isArray(doc.tags) && doc.tags.length
      ? doc.tags
      : Array.isArray(doc.mistakeTags) && doc.mistakeTags.length
        ? doc.mistakeTags
        : [];

    const submissionId = String(doc.submissionId || "").trim();
    const sectionId = String(doc.sectionId || doc.classId || "").trim();
    const sectionName = String(doc.sectionName || doc.className || "").trim();

    const key = `${submissionId}:${facultyId}:${studentId}:${assignmentId}:${doc.createdAt || ""}`;
    const duplicate = await target.findOne({ legacyKey: key });
    if (duplicate) continue;

    await target.insertOne({
      legacyKey: key,
      submissionId,
      facultyId,
      studentId,
      assignmentId,
      assignmentTitle: String(doc.assignmentTitle || "").trim(),
      sectionId,
      sectionName,
      classId: sectionId,
      className: sectionName,
      score,
      comment: comments,
      comments,
      mistakeTags: tags.map((t) => String(t).trim()).filter(Boolean),
      tags: tags.map((t) => String(t).trim()).filter(Boolean),
      createdAt: doc.createdAt || new Date().toISOString(),
      updatedAt: doc.updatedAt || new Date().toISOString()
    });

    migrated.created += 1;
  }

  return migrated;
}

async function normalizeUsersPasswords(db) {
  const users = db.collection("users");
  const docs = await users.find({}).toArray();
  let updated = 0;

  for (const doc of docs) {
    const updates = {};
    if (doc.password && !String(doc.password).startsWith("$2")) {
      updates.password = await hashIfNeeded(doc.password);
    }
    if (doc.role) updates.role = normalizeRole(doc.role, doc.role);
    if (Object.keys(updates).length) {
      updates.updatedAt = new Date().toISOString();
      await users.updateOne({ _id: doc._id }, { $set: updates });
      updated += 1;
    }
  }

  return updated;
}

async function main() {
  const db = await getDb();

  const accounts = await migrateLegacyAccounts(db);
  const assignmentSeed = await ensureAssignmentsFromSections(db);
  const submissions = await migrateSubmissions(db);
  const feedback = await migrateFeedback(db);
  const usersUpdated = await normalizeUsersPasswords(db);

  console.log(JSON.stringify({
    ok: true,
    dbName: DB_NAME,
    migrated: {
      legacyAccountsSeen: accounts,
      assignmentsSeededFromSections: assignmentSeed,
      submissions,
      feedback,
      usersPasswordNormalized: usersUpdated
    }
  }, null, 2));

  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
