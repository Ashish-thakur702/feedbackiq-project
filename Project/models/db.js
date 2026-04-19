const { MongoClient } = require("mongodb");

const DB_NAME = process.env.DB_NAME || "test";
let clientPromise = null;

async function getDb() {
  if (!process.env.MONGO_URI) {
    throw new Error("MONGO_URI is missing in .env");
  }

  if (!clientPromise) {
    const client = new MongoClient(process.env.MONGO_URI, {
      serverSelectionTimeoutMS: 5000
    });
    clientPromise = client.connect();
  }

  const client = await clientPromise;
  return client.db(DB_NAME);
}

module.exports = { getDb, DB_NAME };
