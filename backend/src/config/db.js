const mongoose = require("mongoose");
const env = require("./env");
const { createLogger } = require("../utils/logger");

const log = createLogger("db");
let connected = false;

async function connectDb() {
  mongoose.set("strictQuery", true);

  try {
    await mongoose.connect(env.mongodbUri, {
      serverSelectionTimeoutMS: 4000,
    });
    connected = true;
    log.info(`MongoDB connected (${mongoose.connection.name})`);
  } catch (error) {
    connected = false;
    log.warn(
      `MongoDB unavailable: ${error.message}. API will start; geospatial queries will fail until a database is running.`
    );
  }

  mongoose.connection.on("disconnected", () => {
    connected = false;
    log.warn("MongoDB disconnected");
  });

  mongoose.connection.on("connected", () => {
    connected = true;
    log.info("MongoDB reconnected");
  });
}

function isDbConnected() {
  return connected && mongoose.connection.readyState === 1;
}

module.exports = { connectDb, isDbConnected };
