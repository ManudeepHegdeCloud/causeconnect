const hits = new Map();

function rateLimit({ windowMs = 60_000, max = 60 } = {}) {
  return function rateLimitMiddleware(req, res, next) {
    const key = req.ip || "unknown";
    const now = Date.now();
    const bucket = hits.get(key) || [];
    const recent = bucket.filter((ts) => now - ts < windowMs);
    if (recent.length >= max) {
      res.status(429).json({
        error: "Too many requests. Please wait and try again.",
      });
      return;
    }
    recent.push(now);
    hits.set(key, recent);
    next();
  };
}

module.exports = { rateLimit };
