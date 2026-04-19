const { ObjectId } = require("mongodb");
const { getDb } = require("./db");

class BaseModel {
  constructor(collectionName) {
    this.collectionName = collectionName;
  }

  async collection() {
    const db = await getDb();
    return db.collection(this.collectionName);
  }

  parseId(id) {
    return ObjectId.isValid(id) ? new ObjectId(id) : id;
  }

  async findAll(filter = {}, options = {}) {
    const collection = await this.collection();
    return collection.find(filter, options).toArray();
  }

  async findById(id) {
    const collection = await this.collection();
    return collection.findOne({ _id: this.parseId(id) });
  }

  async create(document) {
    const collection = await this.collection();
    const payload = {
      ...document,
      createdAt: document.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    const result = await collection.insertOne(payload);
    return collection.findOne({ _id: result.insertedId });
  }

  async update(id, document) {
    const collection = await this.collection();
    const payload = {
      ...document,
      updatedAt: new Date().toISOString()
    };
    delete payload._id;

    await collection.updateOne(
      { _id: this.parseId(id) },
      { $set: payload }
    );

    return collection.findOne({ _id: this.parseId(id) });
  }

  async remove(id) {
    const collection = await this.collection();
    return collection.deleteOne({ _id: this.parseId(id) });
  }
}

module.exports = BaseModel;
