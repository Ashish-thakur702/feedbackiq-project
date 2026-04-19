const BaseModel = require("./BaseModel");

class ReportModel extends BaseModel {
  constructor() {
    super("reports");
  }

  async upsertByStudentId(studentId, document) {
    const collection = await this.collection();
    const now = new Date().toISOString();
    const payload = {
      ...document,
      studentId: String(studentId),
      generatedAt: now,
      updatedAt: now
    };

    await collection.updateOne(
      { studentId: String(studentId) },
      {
        $set: payload,
        $setOnInsert: {
          createdAt: now
        }
      },
      { upsert: true }
    );

    return collection.findOne({ studentId: String(studentId) });
  }
}

module.exports = new ReportModel();
