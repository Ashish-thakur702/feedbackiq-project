require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });

const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { ObjectId } = require("mongodb");
const { getDb, DB_NAME } = require("../models/db");

const PASSWORD_ROUNDS = 12;

function nowPlusMinutes(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString();
}

function makePassword(prefix) {
  const tail = crypto.randomBytes(6).toString("base64url");
  return `${prefix}-${tail}-!`;
}

async function hash(password) {
  return bcrypt.hash(String(password), PASSWORD_ROUNDS);
}

async function resetCollections(db) {
  const collections = [
    "faculties",
    "students",
    "sections",
    "assignments",
    "submissions",
    "assignmentFeedback",
    "courseEvaluations",
    "evaluationEntries",
    "users",
    "feedback"
  ];

  for (const name of collections) {
    const exists = await db.listCollections({ name }, { nameOnly: true }).hasNext();
    if (!exists) continue;
    await db.collection(name).deleteMany({});
  }
}

async function main() {
  const db = await getDb();
  const shouldReset = String(process.env.SEED_RESET || "").toLowerCase() === "true";
  if (shouldReset) await resetCollections(db);

  const faculties = [
    { name: "Dr. Ananya Sharma", email: "ananya.sharma@demo.edu", department: "CSE" },
    { name: "Prof. Rohan Verma", email: "rohan.verma@demo.edu", department: "IT" }
  ];

  const facultyAccounts = [];
  for (const faculty of faculties) {
    const password = makePassword("Faculty");
    const passwordHash = await hash(password);
    const result = await db.collection("faculties").insertOne({
      name: faculty.name,
      email: faculty.email.toLowerCase(),
      password: passwordHash,
      department: faculty.department,
      role: "faculty",
      sectionIds: [],
      createdAt: nowPlusMinutes(-300),
      updatedAt: nowPlusMinutes(-300)
    });

    facultyAccounts.push({ id: String(result.insertedId), ...faculty, password });
  }

  const tagSets = {
    dbms: ["Wrong Normalization", "Missing Join Condition", "Incorrect Schema", "Off-topic Answer", "Incomplete Query"],
    dsa: ["Logic Error", "Missing Edge Case", "Time Complexity", "Wrong Data Structure", "Incorrect Output"],
    oop: ["Poor Structure", "Wrong Abstraction", "Missing Encapsulation", "Naming Issues", "Incomplete Solution"]
  };

  const sections = [
    { name: "CSE-A", course: "DBMS", facultyEmail: "ananya.sharma@demo.edu", mistakeTags: tagSets.dbms },
    { name: "CSE-B", course: "DSA", facultyEmail: "ananya.sharma@demo.edu", mistakeTags: tagSets.dsa },
    { name: "IT-A", course: "OOP", facultyEmail: "rohan.verma@demo.edu", mistakeTags: tagSets.oop }
  ];

  const sectionDocs = [];
  for (const section of sections) {
    const faculty = facultyAccounts.find((f) => f.email === section.facultyEmail);
    const insert = await db.collection("sections").insertOne({
      name: section.name,
      course: section.course,
      facultyId: faculty.id,
      mistakeTags: section.mistakeTags,
      assignments: [],
      createdAt: nowPlusMinutes(-280),
      updatedAt: nowPlusMinutes(-280)
    });

    sectionDocs.push({
      id: String(insert.insertedId),
      ...section,
      facultyId: faculty.id
    });

    await db.collection("faculties").updateOne(
      { _id: ObjectId.isValid(faculty.id) ? new ObjectId(faculty.id) : faculty.id },
      { $addToSet: { sectionIds: String(insert.insertedId) }, $set: { updatedAt: nowPlusMinutes(-280) } }
    );
  }

  const students = [];
  for (const section of sectionDocs) {
    for (let i = 1; i <= 6; i += 1) {
      students.push({
        name: `${section.name} Student ${i}`,
        email: `${section.name.toLowerCase()}-student${i}@demo.edu`,
        sectionId: section.id
      });
    }
  }

  const studentAccounts = [];
  for (const student of students) {
    const password = makePassword("Student");
    const passwordHash = await hash(password);
    const result = await db.collection("students").insertOne({
      name: student.name,
      email: student.email.toLowerCase(),
      password: passwordHash,
      sectionId: student.sectionId,
      role: "student",
      createdAt: nowPlusMinutes(-260),
      updatedAt: nowPlusMinutes(-260)
    });
    studentAccounts.push({ id: String(result.insertedId), ...student, password });
  }

  const assignments = [];
  for (const section of sectionDocs) {
    const faculty = facultyAccounts.find((f) => f.id === section.facultyId);
    const baseDue = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const list = [
      { title: `${section.course} Assignment 1`, description: "Solve the required questions.", topic: section.course },
      { title: `${section.course} Assignment 2`, description: "Edge cases and optimization focus.", topic: section.course },
      { title: `${section.course} Assignment 3`, description: "Cumulative review assignment.", topic: section.course }
    ];

    for (let index = 0; index < list.length; index += 1) {
      const asg = list[index];
      const dueDate = new Date(baseDue.getTime() + index * 24 * 60 * 60 * 1000).toISOString();
      const insert = await db.collection("assignments").insertOne({
        title: asg.title,
        description: asg.description,
        dueDate,
        maxScore: 100,
        facultyId: faculty.id,
        sectionId: section.id,
        classId: section.id,
        topic: asg.topic,
        createdAt: nowPlusMinutes(-240),
        updatedAt: nowPlusMinutes(-240)
      });
      assignments.push({ id: String(insert.insertedId), sectionId: section.id, title: asg.title });

      await db.collection("sections").updateOne(
        { _id: new ObjectId(section.id) },
        {
          $push: {
            assignments: {
              assignmentId: String(insert.insertedId),
              title: asg.title,
              dueDate,
              maxScore: 100,
              createdAt: nowPlusMinutes(-240)
            }
          },
          $set: { updatedAt: nowPlusMinutes(-240) }
        }
      );
    }
  }

  const submissions = [];
  for (const student of studentAccounts) {
    const sectionAssignments = assignments.filter((a) => a.sectionId === student.sectionId);
    for (const asg of sectionAssignments.slice(0, 1)) {
      const insert = await db.collection("submissions").insertOne({
        studentId: student.id,
        assignmentId: asg.id,
        assignmentTitle: asg.title,
        sectionId: student.sectionId,
        sectionName: "",
        classId: student.sectionId,
        className: "",
        content: `Submission by ${student.name} for ${asg.title}.`,
        fileUrl: "",
        status: "pending",
        submittedLate: false,
        submittedAt: nowPlusMinutes(-120),
        createdAt: nowPlusMinutes(-120),
        updatedAt: nowPlusMinutes(-120)
      });
      submissions.push({ id: String(insert.insertedId), studentId: student.id, assignmentId: asg.id, sectionId: student.sectionId, assignmentTitle: asg.title });
    }
  }

  // Create graded feedback for a subset, including one "at-risk" pattern (last 3 scores decreasing).
  const feedbackEntries = [];
  const atRiskStudent = studentAccounts[0];
  const atRiskAssignments = assignments.filter((a) => a.sectionId === atRiskStudent.sectionId);
  const facultyForAtRisk = facultyAccounts.find((f) => f.id === sectionDocs.find((s) => s.id === atRiskStudent.sectionId).facultyId);

  const atRiskScores = [78, 66, 52];
  for (let i = 0; i < Math.min(3, atRiskAssignments.length); i += 1) {
    const asg = atRiskAssignments[i];
    const submission = await db.collection("submissions").insertOne({
      studentId: atRiskStudent.id,
      assignmentId: asg.id,
      assignmentTitle: asg.title,
      sectionId: atRiskStudent.sectionId,
      sectionName: "",
      classId: atRiskStudent.sectionId,
      className: "",
      content: `At-risk trend submission ${i + 1} by ${atRiskStudent.name}.`,
      fileUrl: "",
      status: "reviewed",
      submittedLate: false,
      submittedAt: nowPlusMinutes(-(110 - i * 10)),
      createdAt: nowPlusMinutes(-(110 - i * 10)),
      updatedAt: nowPlusMinutes(-(110 - i * 10))
    });

    const tagPool = tagSets.dbms;
    const chosen = [tagPool[i % tagPool.length], tagPool[(i + 1) % tagPool.length]];
    const feedbackInsert = await db.collection("assignmentFeedback").insertOne({
      submissionId: String(submission.insertedId),
      facultyId: facultyForAtRisk.id,
      studentId: atRiskStudent.id,
      assignmentId: asg.id,
      assignmentTitle: asg.title,
      sectionId: atRiskStudent.sectionId,
      sectionName: "",
      classId: atRiskStudent.sectionId,
      className: "",
      score: atRiskScores[i],
      comment: `Review ${i + 1}: focus on ${chosen.join(" and ")}.`,
      comments: `Review ${i + 1}: focus on ${chosen.join(" and ")}.`,
      mistakeTags: chosen,
      tags: chosen,
      createdAt: nowPlusMinutes(-(100 - i * 10)),
      updatedAt: nowPlusMinutes(-(100 - i * 10))
    });
    feedbackEntries.push(String(feedbackInsert.insertedId));
  }

  // Grade some random submissions for everyone else.
  for (const submission of submissions.slice(0, 18)) {
    const section = sectionDocs.find((s) => s.id === submission.sectionId);
    const faculty = facultyAccounts.find((f) => f.id === section.facultyId);
    const score = 60 + Math.round(Math.random() * 35);
    const pool = (section.course === "DBMS" ? tagSets.dbms : section.course === "DSA" ? tagSets.dsa : tagSets.oop);
    const chosen = [pool[Math.floor(Math.random() * pool.length)]];

    await db.collection("assignmentFeedback").insertOne({
      submissionId: submission.id,
      facultyId: faculty.id,
      studentId: submission.studentId,
      assignmentId: submission.assignmentId,
      assignmentTitle: submission.assignmentTitle,
      sectionId: section.id,
      sectionName: section.name,
      classId: section.id,
      className: section.name,
      score,
      comment: `Good attempt. Improve: ${chosen[0]}.`,
      comments: `Good attempt. Improve: ${chosen[0]}.`,
      mistakeTags: chosen,
      tags: chosen,
      createdAt: nowPlusMinutes(-90),
      updatedAt: nowPlusMinutes(-90)
    });
  }

  // Course evaluation per section + some entries.
  for (const section of sectionDocs) {
    const faculty = facultyAccounts.find((f) => f.id === section.facultyId);
    const evaluation = await db.collection("courseEvaluations").insertOne({
      facultyId: faculty.id,
      sectionId: section.id,
      title: `${section.course} Teaching Evaluation`,
      createdAt: nowPlusMinutes(-60),
      updatedAt: nowPlusMinutes(-60)
    });

    const sectionStudents = studentAccounts.filter((s) => s.sectionId === section.id).slice(0, 4);
    for (const student of sectionStudents) {
      const rating = 3 + Math.floor(Math.random() * 3);
      await db.collection("evaluationEntries").insertOne({
        evaluationId: String(evaluation.insertedId),
        studentId: student.id,
        rating,
        comment: rating >= 4 ? "Helpful explanations." : "Could add more examples.",
        createdAt: nowPlusMinutes(-55),
        updatedAt: nowPlusMinutes(-55)
      });
    }
  }

  console.log(JSON.stringify({
    ok: true,
    dbName: DB_NAME,
    seeded: {
      faculties: facultyAccounts.length,
      students: studentAccounts.length,
      sections: sectionDocs.length,
      assignments: assignments.length,
      submissions: submissions.length,
      assignmentFeedback: feedbackEntries.length
    },
    demoCredentials: {
      faculties: facultyAccounts.map(({ password, ...rest }) => ({ ...rest, password })),
      students: studentAccounts.slice(0, 10).map(({ password, ...rest }) => ({ ...rest, password }))
    },
    notes: [
      "Passwords are hashed with bcrypt in MongoDB; this output prints the plain passwords only for demo login.",
      "Use SEED_RESET=true to wipe collections before seeding."
    ]
  }, null, 2));

  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
