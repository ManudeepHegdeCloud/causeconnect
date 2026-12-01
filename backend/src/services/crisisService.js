/**
 * Crisis Alert Service
 *
 * Fetches active disaster / crisis alerts from two free, open APIs:
 *   1. GDACS  — Global Disaster Alert and Coordination System (UN-backed)
 *      https://www.gdacs.org  — no key, no registration required
 *   2. ReliefWeb — UN Office for the Coordination of Humanitarian Affairs
 *      https://reliefweb.int  — no key, no registration required
 *
 * Both APIs are public and free. No API keys are needed in .env.
 *
 * Alerts are filtered by proximity to the user's coordinates and enriched
 * with human-readable recommendations about which NGO types to look for.
 */

const { getCached, setCached, cacheKey } = require("../utils/cache");
const { haversineKm } = require("../utils/geo");
const { createLogger } = require("../utils/logger");
const env = require("../config/env");

const log = createLogger("crisis");

const GDACS_URL = "https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?country=IND";

const RELIEFWEB_URL = "https://api.reliefweb.int/v1/disasters";

const RELIEFWEB_BODY = JSON.stringify({
  appname: "trustaid",
  profile: "list",
  preset: "latest",
  limit: 20,
  filter: {
    operator: "AND",
    conditions: [
      { field: "country.iso3", value: "IND" },
      { field: "status", value: "current" },
    ],
  },
  fields: {
    include: [
      "name", "status", "glide", "type", "date", "country",
      "primary_country", "description-html",
    ],
  },
});

const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes — alerts don't change by the minute

// ─── Severity helpers ─────────────────────────────────────────────────────────

const GDACS_SEVERITY = {
  Red:    { level: "critical", color: "#b42318", emoji: "🔴" },
  Orange: { level: "high",     color: "#b54708", emoji: "🟠" },
  Green:  { level: "moderate", color: "#067647", emoji: "🟢" },
};

// ─── Disaster type → user-facing info ────────────────────────────────────────

const DISASTER_META = {
  FL: {
    name: "Flood",
    emoji: "🌊",
    ngoCategories: ["food", "healthcare", "other"],
    recommendation:
      "Flood relief operations may be active in this area. Look for NGOs providing evacuation support, clean water, food packets, and temporary shelter.",
  },
  TC: {
    name: "Cyclone",
    emoji: "🌀",
    ngoCategories: ["food", "healthcare", "other"],
    recommendation:
      "Cyclone warning is active. Prioritise NGOs running emergency shelters, rescue operations, and post-storm relief distribution.",
  },
  EQ: {
    name: "Earthquake",
    emoji: "🌍",
    ngoCategories: ["healthcare", "other"],
    recommendation:
      "Earthquake reported nearby. Search-and-rescue and medical relief NGOs are most urgently needed.",
  },
  WF: {
    name: "Wildfire",
    emoji: "🔥",
    ngoCategories: ["healthcare", "other"],
    recommendation:
      "Wildfire alert active. NGOs providing evacuation assistance and healthcare for smoke/burn injuries are most relevant.",
  },
  DR: {
    name: "Drought",
    emoji: "🏜️",
    ngoCategories: ["food", "other"],
    recommendation:
      "Drought conditions reported. NGOs running food distribution and water supply programmes are most needed.",
  },
  VO: {
    name: "Volcanic Activity",
    emoji: "🌋",
    ngoCategories: ["healthcare", "other"],
    recommendation:
      "Volcanic activity reported. Evacuation support and healthcare NGOs are the highest priority.",
  },
  default: {
    name: "Disaster Alert",
    emoji: "⚠️",
    ngoCategories: ["other"],
    recommendation:
      "A disaster alert is active in this region. Check with local NGOs for the most up-to-date relief opportunities.",
  },
};

function disasterMeta(type) {
  return DISASTER_META[type] || DISASTER_META.default;
}

// ─── IMD (India Meteorological Department) ────────────────────────────────────
//
// IMD provides two tiers of APIs:
//   • Public (no key) — Cyclone Track data exposed via their public GIS layer
//   • Authenticated  — District Warnings, Forecasts, etc.  Requires registration
//     at https://mausam.imd.gov.in and an API key stored as IMD_API_KEY in .env
//
// All IMD calls fail silently — crisis alerts from GDACS/ReliefWeb still show.

const IMD_API_KEY = env.imdApiKey || "";

// IMD authenticated base URL (documented at mausam.imd.gov.in/api-portal)
const IMD_BASE = "https://api.mausam.imd.gov.in";

/**
 * Fetch district-wise weather warnings from IMD (requires API key).
 * Returns an array of normalised alert objects.
 */
async function fetchImdWarnings() {
  if (!IMD_API_KEY) return [];
  try {
    const url = `${IMD_BASE}/v1/warnings/district?apikey=${IMD_API_KEY}`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      log.warn(`IMD Warnings responded ${res.status}`);
      return [];
    }
    const data = await res.json();
    // IMD response shape: { data: [ { district, state, warning, lat, lon, ... } ] }
    const items = Array.isArray(data.data) ? data.data : (Array.isArray(data) ? data : []);
    return items.map((w) => {
      // Map IMD warning text to our disaster type codes
      const typeCode = imdWarningToType(w.warning || w.phenomenon || "");
      const meta = disasterMeta(typeCode);
      const severityCode = imdSeverityCode(w.color || w.severity || "");
      const severityInfo = GDACS_SEVERITY[severityCode] || GDACS_SEVERITY.Green;
      return {
        id: `imd-${w.district || w.station || Math.random()}`.replace(/\s/g, "-"),
        source: "IMD (India Met. Dept.)",
        type: typeCode,
        name: meta.name,
        emoji: meta.emoji,
        title: `${w.warning || meta.name} — ${w.district || w.state || "India"}`,
        severity: severityInfo.level,
        severityLabel: severityCode,
        severityColor: severityInfo.color,
        severityEmoji: severityInfo.emoji,
        lat: w.lat != null ? Number(w.lat) : null,
        lng: w.lon != null ? Number(w.lon) : (w.lng != null ? Number(w.lng) : null),
        country: "India",
        region: `${w.district || ""} ${w.state || ""}`.trim() || "India",
        startDate: w.issued_at || w.date || null,
        url: "https://mausam.imd.gov.in/",
        recommendation: meta.recommendation,
        ngoCategories: meta.ngoCategories,
      };
    });
  } catch (err) {
    log.warn(`IMD Warnings fetch failed: ${err.message}`);
    return [];
  }
}

/**
 * Fetch cyclone track data from IMD public bulletin.
 * IMD publishes active cyclone JSON at a known public URL (no key required).
 */
async function fetchImdCyclones() {
  try {
    // IMD public cyclone GIS layer (no authentication required)
    const url = "https://mausam.imd.gov.in/backend/assets/cyclone_data.json";
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    // Shape varies; handle array or { features } (GeoJSON)
    const items = Array.isArray(data)
      ? data
      : Array.isArray(data.features)
      ? data.features.map((f) => ({ ...f.properties, lat: f.geometry?.coordinates?.[1], lng: f.geometry?.coordinates?.[0] }))
      : [];
    return items
      .filter((c) => c && (c.name || c.cyclone_name))
      .map((c) => ({
        id: `imd-cyclone-${c.id || c.cyclone_name || Math.random()}`.replace(/\s/g, "-"),
        source: "IMD Cyclone Track",
        type: "TC",
        name: "Cyclone",
        emoji: "🌀",
        title: `Cyclone ${c.cyclone_name || c.name || "Active"}`,
        severity: "critical",
        severityLabel: "Red",
        severityColor: "#b42318",
        severityEmoji: "🔴",
        lat: c.lat != null ? Number(c.lat) : null,
        lng: c.lng != null ? Number(c.lng) : null,
        country: "India",
        region: c.basin || "Bay of Bengal / Arabian Sea",
        startDate: c.date || null,
        url: "https://mausam.imd.gov.in/",
        recommendation: DISASTER_META.TC.recommendation,
        ngoCategories: DISASTER_META.TC.ngoCategories,
      }));
  } catch (err) {
    log.warn(`IMD Cyclone fetch failed: ${err.message}`);
    return [];
  }
}

/** Map IMD warning text → GDACS event type code */
function imdWarningToType(text) {
  const t = text.toLowerCase();
  if (t.includes("flood") || t.includes("heavy rain")) return "FL";
  if (t.includes("cyclone") || t.includes("storm"))    return "TC";
  if (t.includes("earthquake") || t.includes("seismic")) return "EQ";
  if (t.includes("fire") || t.includes("heat wave"))   return "WF";
  if (t.includes("drought"))                           return "DR";
  return "default";
}

/** Map IMD color code → GDACS severity label */
function imdSeverityCode(color) {
  const c = (color || "").toLowerCase();
  if (c === "red")    return "Red";
  if (c === "orange") return "Orange";
  return "Green";
}

// ─── GDACS fetch ──────────────────────────────────────────────────────────────

async function fetchGdacs() {
  try {
    const res = await fetch(GDACS_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      log.warn(`GDACS responded ${res.status}`);
      return [];
    }
    const data = await res.json();
    // GDACS returns { features: [...] } (GeoJSON FeatureCollection)
    return (data.features || []).map((f) => {
      const p = f.properties || {};
      const coords = f.geometry?.coordinates; // [lng, lat] or null
      const severityInfo = GDACS_SEVERITY[p.alertlevel] || GDACS_SEVERITY.Green;
      const meta = disasterMeta(p.eventtype);

      return {
        id: `gdacs-${p.eventid}-${p.episodeid}`,
        source: "GDACS",
        type: p.eventtype || "unknown",
        name: meta.name,
        emoji: meta.emoji,
        title: p.eventname || `${meta.name} in India`,
        severity: severityInfo.level,
        severityLabel: p.alertlevel || "Green",
        severityColor: severityInfo.color,
        severityEmoji: severityInfo.emoji,
        lat: coords ? coords[1] : null,
        lng: coords ? coords[0] : null,
        country: "India",
        region: p.country || "India",
        startDate: p.fromdate || null,
        url: p.url?.report || `https://www.gdacs.org/report.aspx?eventtype=${p.eventtype}&eventid=${p.eventid}`,
        recommendation: meta.recommendation,
        ngoCategories: meta.ngoCategories,
      };
    });
  } catch (err) {
    log.warn(`GDACS fetch failed: ${err.message}`);
    return [];
  }
}

// ─── ReliefWeb fetch ──────────────────────────────────────────────────────────

async function fetchReliefWeb() {
  try {
    const res = await fetch(RELIEFWEB_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: RELIEFWEB_BODY,
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      log.warn(`ReliefWeb responded ${res.status}`);
      return [];
    }
    const data = await res.json();
    return (data.data || []).map((item) => {
      const f = item.fields || {};
      // ReliefWeb disasters have type array e.g. [{id,name}]
      const typeObj = (f.type || [])[0] || {};
      const typeCode = gdacsCodeFromReliefWebType(typeObj.name || "");
      const meta = disasterMeta(typeCode);

      return {
        id: `reliefweb-${item.id}`,
        source: "ReliefWeb (UN)",
        type: typeCode,
        name: meta.name,
        emoji: meta.emoji,
        title: f.name || `${meta.name} in India`,
        severity: "high",          // ReliefWeb only lists "current" (ongoing) events
        severityLabel: "Ongoing",
        severityColor: "#b54708",
        severityEmoji: "🟠",
        lat: null,                 // ReliefWeb does not provide point coordinates
        lng: null,
        country: "India",
        region: (f.primary_country || {}).name || "India",
        startDate: f.date?.created || null,
        url: `https://reliefweb.int/disaster/${item.id}`,
        recommendation: meta.recommendation,
        ngoCategories: meta.ngoCategories,
      };
    });
  } catch (err) {
    log.warn(`ReliefWeb fetch failed: ${err.message}`);
    return [];
  }
}

/** Map ReliefWeb natural-language type names to GDACS event type codes. */
function gdacsCodeFromReliefWebType(name) {
  const n = name.toLowerCase();
  if (n.includes("flood"))     return "FL";
  if (n.includes("cyclone") || n.includes("storm") || n.includes("typhoon")) return "TC";
  if (n.includes("earthquake") || n.includes("seismic")) return "EQ";
  if (n.includes("fire") || n.includes("wildfire")) return "WF";
  if (n.includes("drought"))   return "DR";
  if (n.includes("volcan"))    return "VO";
  return "default";
}

// ─── Main exported function ───────────────────────────────────────────────────

/**
 * Get active crisis alerts near a coordinate.
 *
 * Both APIs cover India. GDACS alerts include coordinates so they can be
 * filtered by radius. ReliefWeb alerts have no point coordinates so they are
 * included as country-level context when any India-wide alert is active.
 *
 * @param {{ lat: number, lng: number, radiusKm?: number }} params
 * @returns {Promise<object[]>} Sorted array of alert objects, most severe first
 */
async function getAlertsNear({ lat, lng, radiusKm = 300 }) {
  const key = cacheKey(["crisis-alerts", Math.round(lat), Math.round(lng)]);
  const cached = getCached(key);
  if (cached) return cached;

  const [gdacsAlerts, reliefWebAlerts, imdWarnings, imdCyclones] = await Promise.all([
    fetchGdacs(),
    fetchReliefWeb(),
    fetchImdWarnings(),
    fetchImdCyclones(),
  ]);

  // Filter GDACS + IMD alerts by proximity when coordinates are available
  const filterByProximity = (alerts) =>
    alerts.filter((a) => {
      if (a.lat == null || a.lng == null) return true;
      return haversineKm(lat, lng, a.lat, a.lng) <= radiusKm;
    });

  const nearbyGdacs    = filterByProximity(gdacsAlerts);
  const nearbyImdWarn  = filterByProximity(imdWarnings);
  const nearbyImdCyc   = filterByProximity(imdCyclones);

  // Deduplicate by disaster type — keep one alert per type (highest severity)
  const severityOrder = { critical: 3, high: 2, moderate: 1 };
  const byType = new Map();

  // Merge all sources — IMD takes precedence (more localised) over GDACS for same type
  // Priority order: IMD Warnings > IMD Cyclones > GDACS > ReliefWeb
  [...reliefWebAlerts, ...nearbyGdacs, ...nearbyImdCyc, ...nearbyImdWarn].forEach((alert) => {
    const existing = byType.get(alert.type);
    if (!existing || (severityOrder[alert.severity] || 0) > (severityOrder[existing.severity] || 0)) {
      byType.set(alert.type, alert);
    }
  });

  const alerts = [...byType.values()].sort(
    (a, b) => (severityOrder[b.severity] || 0) - (severityOrder[a.severity] || 0)
  );

  setCached(key, alerts, CACHE_TTL_MS);
  return alerts;
}

module.exports = { getAlertsNear };
