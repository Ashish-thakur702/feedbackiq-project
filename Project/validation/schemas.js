function stringField(options = {}) {
  return { type: "string", trim: true, ...options };
}

function numberField(options = {}) {
  return { type: "number", ...options };
}

function csvArrayField(options = {}) {
  return {
    type: "array",
    sanitize(value) {
      if (Array.isArray(value)) return value;
      if (value === undefined || value === null || value === "") return [];
      return String(value)
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    },
    items: stringField({ maxLength: 80 }),
    ...options
  };
}

module.exports = {
  metadataTags: {
    query: {
      sectionId: stringField({ maxLength: 64 })
    }
  },
  authAccounts: {
    query: {
      role: stringField({ required: true, lowercase: true, enum: ["faculty", "student"] })
    }
  },
  authLogin: {
    body: {
      role: stringField({ required: true, lowercase: true, enum: ["faculty", "student"] }),
      identifier: stringField({ required: true, maxLength: 160 }),
      password: stringField({ maxLength: 200 })
    }
  },
  changePassword: {
    body: {
      currentPassword: stringField({ required: true, maxLength: 200 }),
      newPassword: stringField({ required: true, minLength: 8, maxLength: 200 })
    }
  },
  idParam: {
    params: {
      id: stringField({ required: true, maxLength: 64 })
    }
  },
  sectionList: {
    query: {}
  },
  sectionCreate: {
    body: {
      name: stringField({ required: true, maxLength: 120 }),
      course: stringField({ maxLength: 120 }),
      mistakeTags: csvArrayField()
    }
  },
  sectionUpdate: {
    params: {
      id: stringField({ required: true, maxLength: 64 })
    },
    body: {
      name: stringField({ maxLength: 120 }),
      course: stringField({ maxLength: 120 }),
      facultyId: stringField({ maxLength: 64 }),
      mistakeTags: csvArrayField(),
      assignments: {
        type: "array",
        default: [],
        items: { type: "object", passthrough: true }
      }
    }
  },
  assignmentList: {
    query: {
      sectionId: stringField({ maxLength: 64 }),
      classId: stringField({ maxLength: 64 })
    }
  },
  assignmentCreate: {
    body: {
      title: stringField({ required: true, maxLength: 160 }),
      description: stringField({ maxLength: 8_000 }),
      dueDate: stringField({ maxLength: 80 }),
      maxScore: numberField({ min: 0, max: 10_000, default: 100 }),
      sectionId: stringField({ required: true, maxLength: 64 }),
      topic: stringField({ maxLength: 120 }),
      fileName: stringField({ maxLength: 255 }),
      fileDataBase64: stringField({ maxLength: 7_000_000 }),
      fileMimeType: stringField({ maxLength: 160 })
    }
  },
  assignmentUpdate: {
    params: {
      id: stringField({ required: true, maxLength: 64 })
    },
    body: {
      title: stringField({ maxLength: 160 }),
      description: stringField({ maxLength: 8_000 }),
      dueDate: stringField({ maxLength: 80 }),
      maxScore: numberField({ min: 0, max: 10_000 }),
      sectionId: stringField({ maxLength: 64 }),
      classId: stringField({ maxLength: 64 }),
      facultyId: stringField({ maxLength: 64 }),
      topic: stringField({ maxLength: 120 }),
      fileUrl: stringField({ maxLength: 500 }),
      fileOriginalName: stringField({ maxLength: 255 }),
      fileMimeType: stringField({ maxLength: 160 })
    }
  },
  submissionList: {
    query: {
      sectionId: stringField({ maxLength: 64 }),
      classId: stringField({ maxLength: 64 }),
      assignmentId: stringField({ maxLength: 64 }),
      studentId: stringField({ maxLength: 64 })
    }
  },
  assignmentFeedbackList: {
    query: {
      sectionId: stringField({ maxLength: 64 }),
      classId: stringField({ maxLength: 64 }),
      assignmentId: stringField({ maxLength: 64 }),
      studentId: stringField({ maxLength: 64 })
    }
  },
  courseEvaluationCreate: {
    body: {
      sectionId: stringField({ required: true, maxLength: 64 }),
      title: stringField({ maxLength: 160 })
    }
  },
  evaluationEntryCreate: {
    body: {
      evaluationId: stringField({ required: true, maxLength: 64 }),
      rating: numberField({ required: true, integer: true, min: 1, max: 5 }),
      comment: stringField({ maxLength: 2_000 })
    }
  },
  facultyDashboard: {
    query: {
      facultyId: stringField({ maxLength: 64 }),
      classId: stringField({ maxLength: 64 }),
      section: stringField({ maxLength: 64 }),
      assignmentId: stringField({ maxLength: 64 })
    }
  },
  facultyStudentReport: {
    query: {
      studentId: stringField({ required: true, maxLength: 64 })
    }
  },
  analyticsStudentReport: {
    query: {
      studentId: stringField({ maxLength: 64 }),
      sectionId: stringField({ maxLength: 64 }),
      classId: stringField({ maxLength: 64 })
    }
  },
  analyticsClassInsights: {
    query: {
      sectionId: stringField({ maxLength: 64 }),
      classId: stringField({ maxLength: 64 }),
      assignmentId: stringField({ maxLength: 64 })
    }
  },
  adminCollectionParams: {
    params: {
      collection: stringField({
        required: true,
        enum: [
          "faculties",
          "students",
          "sections",
          "assignments",
          "submissions",
          "assignmentFeedback",
          "courseEvaluations",
          "evaluationEntries"
        ]
      })
    }
  },
  adminRecordParams: {
    params: {
      collection: stringField({
        required: true,
        enum: [
          "faculties",
          "students",
          "sections",
          "assignments",
          "submissions",
          "assignmentFeedback",
          "courseEvaluations",
          "evaluationEntries"
        ]
      }),
      id: stringField({ required: true, maxLength: 64 })
    }
  },
  studentSubmissionCreate: {
    body: {
      assignmentId: stringField({ required: true, maxLength: 64 }),
      content: stringField({ maxLength: 25_000 }),
      fileUrl: stringField({ maxLength: 500 }),
      fileName: stringField({ maxLength: 255 }),
      fileDataBase64: stringField({ maxLength: 7_000_000 }),
      fileMimeType: stringField({ maxLength: 160 })
    }
  },
  feedbackCreate: {
    body: {
      studentId: stringField({ required: true, maxLength: 64 }),
      assignmentId: stringField({ required: true, maxLength: 64 }),
      assignmentTitle: stringField({ maxLength: 160 }),
      comments: stringField({ required: true, maxLength: 8_000 }),
      score: numberField({ required: true, min: 0, max: 10_000 }),
      tags: csvArrayField(),
      submissionId: stringField({ maxLength: 64 }),
      content: stringField({ maxLength: 25_000 })
    }
  }
};
