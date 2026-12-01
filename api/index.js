const { connectDb, isDbConnected } = require("../backend/src/config/db");
const app = require("../backend/src/app");

let dbConnectPromise = null;

module.exports = async (req, res) => {
  if (!isDbConnected()) {
    if (!dbConnectPromise) {
      dbConnectPromise = connectDb().finally(() => {
        dbConnectPromise = null;
      });
    }
    await dbConnectPromise;
  }

  return app(req, res);
};
