const { getAlertsNear } = require("../services/crisisService");
const { isValidLatitude, isValidLongitude } = require("../utils/geo");

function parseCoordinate(value, label, validator) {
  const n = Number(value);
  if (!validator(n)) {
    const e = new Error(`Invalid ${label}`);
    e.statusCode = 400;
    e.publicMessage = `Provide a valid ${label}.`;
    throw e;
  }
  return n;
}

/**
 * GET /api/crisis/alerts?lat=&lng=&radius=
 *
 * Returns active crisis alerts near the given coordinates.
 * Uses GDACS + ReliefWeb — no API keys required.
 */
async function getAlerts(req, res) {
  const lat = parseCoordinate(req.query.lat, "latitude", isValidLatitude);
  const lng = parseCoordinate(req.query.lng, "longitude", isValidLongitude);
  const radiusKm = Math.min(Number(req.query.radius) || 300, 500);
  const query = req.query.query || req.query.location || "";

  const alerts = await getAlertsNear({ lat, lng, radiusKm, query });

  res.json({
    count: alerts.length,
    center: { lat, lng },
    radiusKm,
    alerts,
  });
}

module.exports = { getAlerts };

