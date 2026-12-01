const env = require("../config/env");
const { createLogger } = require("../utils/logger");

const log = createLogger("http");

function notFound(req, res, next) {
  if (req.path.startsWith("/api")) {
    res.status(404).json({
      error: "Not found",
      path: req.path,
    });
    return;
  }
  next();
}

function errorHandler(err, req, res, _next) {
  log.error(err.message, err);
  const status = err.statusCode || 500;
  res.status(status).json({
    error: err.publicMessage || "Unexpected server error",
    ...(env.nodeEnv === "development" ? { detail: err.message } : {}),
  });
}

module.exports = { notFound, errorHandler };
