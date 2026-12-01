const { connectDb, isDbConnected } = require("../backend/src/config/db");
const app = require("../backend/src/app");

let dbConnectPromise = null;

function ensureDb() {
  if (isDbConnected()) return Promise.resolve();
  if (!dbConnectPromise) {
    dbConnectPromise = connectDb().finally(() => {
      dbConnectPromise = null;
    });
  }
  return dbConnectPromise;
}

module.exports = (req, res) => {
  const url = req.url || "/";
  if (!url.startsWith("/api")) {
    return app(req, res);
  }

  ensureDb()
    .then(() => app(req, res))
    .catch((err) => {
      console.error("Serverless handler error:", err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ error: "Internal server error" }));
      }
    });
};
