const env = require("./config/env");
const { connectDb } = require("./config/db");
const app = require("./app");
const { createLogger } = require("./utils/logger");
const { ensureMlServiceStarted, stopMlService } = require("./services/mlClient");

const log = createLogger("server");

async function start() {
  await connectDb();
  ensureMlServiceStarted().catch((err) => {
    log.warn(`Python ML auto-start deferred: ${err.message}`);
  });
  const server = app.listen(env.port, () => {
    log.info(`TrustAid Stage 1 listening on http://localhost:${env.port}`);
  });
  const shutdown = () => {
    stopMlService();
    server.close(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

start().catch((error) => {
  log.error("Failed to start server", error);
  process.exit(1);
});
