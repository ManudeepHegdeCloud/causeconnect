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

const RELIEFWEB_URL = "https://api.reliefweb.int/v2/disasters";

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

/**
 * Resolve a human-readable city/district/state name from coordinates (free, no key).
 * Cached for 24h; returns "" cleanly on failure.
 */
async function resolvePlaceName(lat, lng) {
  if (lat == null || lng == null) return "";
  const key = cacheKey(["rev-place", Math.round(lat * 20) / 20, Math.round(lng * 20) / 20]);
  const cached = getCached(key);
  if (cached !== null && cached !== undefined) return cached;

  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}&localityLanguage=en`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) return "";
    const d = await res.json();
    const parts = [
      d.city || d.locality || "",
      d.principalSubdivision || "",
      d.countryName && d.countryName !== "India" ? d.countryName : "",
    ].filter(Boolean);
    const label = [...new Set(parts)].join(", ");
    setCached(key, label, 24 * 60 * 60 * 1000);
    return label;
  } catch {
    return "";
  }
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

// ─── USGS Earthquake Feed (free, no key, coordinate-based) ────────────────────

async function fetchUsgsEarthquakes(lat, lng, radiusKm = 300) {
  try {
    const startDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const url =
      `https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson` +
      `&latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}` +
      `&maxradiuskm=${Math.min(500, Math.max(50, Math.round(radiusKm)))}` +
      `&minmagnitude=3.5&starttime=${startDate}&limit=5`;

    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    const meta = disasterMeta("EQ");

    return (data.features || []).map((f) => {
      const p = f.properties || {};
      const coords = f.geometry?.coordinates || []; // [lng, lat, depthKm]
      const qLng = coords[0] != null ? Number(coords[0]) : null;
      const qLat = coords[1] != null ? Number(coords[1]) : null;
      const depthKm = coords[2] != null ? Math.round(Number(coords[2])) : null;
      const mag = p.mag != null ? Number(p.mag) : 0;
      const distKm = qLat != null && qLng != null ? Math.round(haversineKm(lat, lng, qLat, qLng)) : null;

      let severityLabel = "Green";
      if (mag >= 5.5) severityLabel = "Red";
      else if (mag >= 4.5) severityLabel = "Orange";
      const sev = GDACS_SEVERITY[severityLabel] || GDACS_SEVERITY.Green;

      const metrics = [`Magnitude ${mag.toFixed(1)}`];
      if (distKm != null) metrics.push(`${distKm} km away`);
      if (depthKm != null) metrics.push(`Depth ${depthKm} km`);
      if (p.tsunami) metrics.push("Tsunami watch");

      return {
        id: `usgs-${f.id || Math.random()}`,
        source: "USGS Seismic Network",
        type: "EQ",
        name: meta.name,
        emoji: meta.emoji,
        title: `M ${mag.toFixed(1)} Earthquake — ${p.place || "Nearby"}`,
        severity: sev.level,
        severityLabel,
        severityColor: sev.color,
        severityEmoji: sev.emoji,
        lat: qLat,
        lng: qLng,
        distanceKm: distKm,
        metrics,
        details: `Detected ${mag.toFixed(1)} magnitude seismic event${distKm != null ? ` ${distKm} km from searched location` : ""}${depthKm != null ? ` at ${depthKm} km depth` : ""}.`,
        actionChecklist: [
          "Prioritise medical relief, trauma care, and search-and-rescue NGOs.",
          "Verify local shelter capacity and clean water supply organisations.",
          "Avoid damaged structures and check aftershock updates before travelling.",
        ],
        country: "India",
        region: p.place || "Nearby",
        startDate: p.time ? new Date(p.time).toISOString() : null,
        url: p.url || "",
        recommendation: meta.recommendation,
        ngoCategories: meta.ngoCategories,
      };
    });
  } catch (err) {
    log.warn(`USGS fetch failed: ${err.message}`);
    return [];
  }
}

// ─── Open-Meteo Real-Time Weather Hazard Feed (free, no key) ─────────────────
// Scans the searched coordinate PLUS nearby regional/state monitoring hubs in one batch call
// so searches in e.g. Bengaluru cover the entire state of Karnataka (Coastal, Malnad, North, South).

const REGIONAL_WEATHER_HUBS = [
  { name: "Bengaluru, Karnataka", lat: 12.9716, lng: 77.5946 },
  { name: "Mangaluru, Karnataka", lat: 12.9141, lng: 74.8560 },
  { name: "Kodagu, Karnataka", lat: 12.4244, lng: 75.7382 },
  { name: "Shivamogga, Karnataka", lat: 13.9299, lng: 75.5681 },
  { name: "Karwar, Karnataka", lat: 14.8136, lng: 74.1297 },
  { name: "Belagavi, Karnataka", lat: 15.8497, lng: 74.4977 },
  { name: "Kalaburagi, Karnataka", lat: 17.3297, lng: 76.8343 },
  { name: "Ballari, Karnataka", lat: 15.1394, lng: 76.9214 },
  { name: "Mysuru, Karnataka", lat: 12.2958, lng: 76.6394 },
  { name: "Chennai, Tamil Nadu", lat: 13.0827, lng: 80.2707 },
  { name: "Kochi, Kerala", lat: 9.9312, lng: 76.2673 },
  { name: "Wayanad, Kerala", lat: 11.6854, lng: 76.1320 },
  { name: "Hyderabad, Telangana", lat: 17.3850, lng: 78.4867 },
  { name: "Visakhapatnam, Andhra Pradesh", lat: 17.6868, lng: 83.2185 },
  { name: "Mumbai, Maharashtra", lat: 19.0760, lng: 72.8777 },
  { name: "Pune, Maharashtra", lat: 18.5204, lng: 73.8567 },
  { name: "Panaji, Goa", lat: 15.4909, lng: 73.8278 },
  { name: "Delhi NCR", lat: 28.6139, lng: 77.2090 },
  { name: "Kolkata, West Bengal", lat: 22.5726, lng: 88.3639 },
  { name: "Guwahati, Assam", lat: 26.1445, lng: 91.7362 },
  { name: "Bhubaneswar, Odisha", lat: 20.2961, lng: 85.8245 },
];

function evaluateWeatherPoint(pointData, pointMeta, searchLat, searchLng) {
  const cur = pointData?.current || {};
  const daily = pointData?.daily || {};

  const rain24h = Number(daily.precipitation_sum?.[0] || 0);
  const windNow = Number(cur.wind_speed_10m || 0);
  const gustsMax = Number(cur.wind_gusts_10m || 0);
  const windMax = Math.max(windNow, Number(daily.wind_speed_10m_max?.[0] || 0));
  const tempMax = Math.max(Number(cur.temperature_2m || 0), Number(daily.temperature_2m_max?.[0] || 0));
  const weatherCode = Number(cur.weather_code || 0);

  const distKm = pointMeta.isSearchPoint
    ? 0
    : Math.round(haversineKm(searchLat, searchLng, pointMeta.lat, pointMeta.lng));
  const distMetric = distKm === 0 ? "At searched location" : `${distKm} km away`;
  const placeLabel = pointMeta.label || "";
  const hazards = [];

  if (rain24h >= 50 || Number(cur.rain || 0) >= 15) {
    const isCrit = rain24h >= 115;
    const sev = isCrit ? GDACS_SEVERITY.Red : GDACS_SEVERITY.Orange;
    const meta = disasterMeta("FL");
    hazards.push({
      id: `meteo-fl-${Math.round(pointMeta.lat * 10)}-${Math.round(pointMeta.lng * 10)}`,
      source: "Open-Meteo Live Telemetry",
      type: "FL",
      name: meta.name,
      emoji: meta.emoji,
      title: isCrit ? "Extreme Rainfall & Flood Warning" : "Heavy Rain / Waterlogging Alert",
      severity: sev.level,
      severityLabel: isCrit ? "Red" : "Orange",
      severityColor: sev.color,
      severityEmoji: sev.emoji,
      lat: pointMeta.lat,
      lng: pointMeta.lng,
      distanceKm: distKm,
      metrics: [`24h Rain: ${Math.round(rain24h)} mm`, `Wind: ${Math.round(windNow)} km/h`, distMetric],
      details: `Live weather telemetry shows ${Math.round(rain24h)} mm forecast precipitation in 24h${placeLabel ? ` in ${placeLabel}` : ""}, creating localized flooding or waterlogging risk.`,
      actionChecklist: [
        "Support NGOs distributing dry rations, clean drinking water, and tarpaulins.",
        "Look for healthcare NGOs prepared for waterborne illness prevention.",
        "Check low-lying wards for evacuation or temporary shelter needs.",
      ],
      country: "India",
      region: placeLabel || "Local Forecast",
      startDate: new Date().toISOString(),
      url: "",
      recommendation: meta.recommendation,
      ngoCategories: meta.ngoCategories,
    });
  }

  if (windMax >= 55 || gustsMax >= 75 || weatherCode >= 95) {
    const isCrit = windMax >= 85 || gustsMax >= 100;
    const sev = isCrit ? GDACS_SEVERITY.Red : GDACS_SEVERITY.Orange;
    const meta = disasterMeta("TC");
    hazards.push({
      id: `meteo-tc-${Math.round(pointMeta.lat * 10)}-${Math.round(pointMeta.lng * 10)}`,
      source: "Open-Meteo Live Telemetry",
      type: "TC",
      name: meta.name,
      emoji: meta.emoji,
      title: weatherCode >= 95 ? "Severe Thunderstorm & Squall Alert" : "High Wind / Storm Warning",
      severity: sev.level,
      severityLabel: isCrit ? "Red" : "Orange",
      severityColor: sev.color,
      severityEmoji: sev.emoji,
      lat: pointMeta.lat,
      lng: pointMeta.lng,
      distanceKm: distKm,
      metrics: [
        `Peak Wind: ${Math.round(windMax)} km/h`,
        ...(gustsMax ? [`Gusts: ${Math.round(gustsMax)} km/h`] : []),
        distMetric,
      ],
      details: `Live weather telemetry detects severe storm conditions (peak wind ${Math.round(windMax)} km/h)${placeLabel ? ` around ${placeLabel}` : ""}.`,
      actionChecklist: [
        "Prioritise NGOs operating emergency shelters and fallen-tree / power-outage relief.",
        "Check food and medical first-aid NGOs active in vulnerable settlements.",
      ],
      country: "India",
      region: placeLabel || "Local Forecast",
      startDate: new Date().toISOString(),
      url: "",
      recommendation: meta.recommendation,
      ngoCategories: meta.ngoCategories,
    });
  }

  if (tempMax >= 42) {
    const isCrit = tempMax >= 45;
    const sev = isCrit ? GDACS_SEVERITY.Red : GDACS_SEVERITY.Orange;
    hazards.push({
      id: `meteo-wf-${Math.round(pointMeta.lat * 10)}-${Math.round(pointMeta.lng * 10)}`,
      source: "Open-Meteo Live Telemetry",
      type: "WF",
      name: "Extreme Heatwave",
      emoji: "🌡️",
      title: `Extreme Heatwave Alert (${Math.round(tempMax)}°C)`,
      severity: sev.level,
      severityLabel: isCrit ? "Red" : "Orange",
      severityColor: sev.color,
      severityEmoji: sev.emoji,
      lat: pointMeta.lat,
      lng: pointMeta.lng,
      distanceKm: distKm,
      metrics: [`Peak Temp: ${Math.round(tempMax)}°C`, distMetric],
      details: `Forecast maximum temperature reaches ${Math.round(tempMax)}°C${placeLabel ? ` in ${placeLabel}` : ""}, posing heatstroke risk for outdoor workers and unhoused communities.`,
      actionChecklist: [
        "Look for NGOs running ORS / drinking-water kiosks and cooling shelters.",
        "Support mobile medical vans treating heat exhaustion.",
      ],
      country: "India",
      region: placeLabel || "Local Forecast",
      startDate: new Date().toISOString(),
      url: "",
      recommendation: "Extreme heat conditions detected. Look for NGOs providing hydration kiosks, ORS packets, cooling shelters, and mobile healthcare.",
      ngoCategories: ["healthcare", "food", "other"],
    });
  }

  return hazards;
}

async function fetchOpenMeteoHazards(lat, lng, radiusKm = 450) {
  try {
    const nearbyHubs = REGIONAL_WEATHER_HUBS
      .filter((h) => haversineKm(lat, lng, h.lat, h.lng) <= Math.max(radiusKm, 450))
      .slice(0, 10);

    const points = [
      { lat, lng, label: "", isSearchPoint: true },
      ...nearbyHubs
        .filter((h) => haversineKm(lat, lng, h.lat, h.lng) > 15)
        .map((h) => ({ lat: h.lat, lng: h.lng, label: h.name, isSearchPoint: false })),
    ];

    const lats = points.map((p) => p.lat.toFixed(4)).join(",");
    const lngs = points.map((p) => p.lng.toFixed(4)).join(",");

    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lngs}` +
      `&current=temperature_2m,precipitation,rain,wind_speed_10m,wind_gusts_10m,weather_code` +
      `&daily=precipitation_sum,wind_speed_10m_max,temperature_2m_max&forecast_days=2&timezone=auto`;

    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const raw = await res.json();
    const list = Array.isArray(raw) ? raw : [raw];

    const allHazards = [];
    list.forEach((item, idx) => {
      const meta = points[idx];
      if (!meta) return;
      allHazards.push(...evaluateWeatherPoint(item, meta, lat, lng));
    });
    return allHazards;
  } catch (err) {
    log.warn(`Open-Meteo fetch failed: ${err.message}`);
    return [];
  }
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
    const activeCutoffMs = Date.now() - 48 * 60 * 60 * 1000;

    // GDACS returns { features: [...] } (GeoJSON FeatureCollection)
    // Only keep truly active India events (iscurrent === "true" or ended within last 48h)
    return (data.features || [])
      .filter((f) => {
        const p = f.properties || {};
        const country = String(p.country || "").toLowerCase();
        if (country && !country.includes("india")) return false;
        if (String(p.iscurrent).toLowerCase() === "true") return true;
        const endMs = p.todate ? Date.parse(p.todate) : NaN;
        return Number.isFinite(endMs) && endMs >= activeCutoffMs;
      })
      .map((f) => {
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
          title: p.eventname || p.name || `${meta.name} in India`,
          severity: severityInfo.level,
          severityLabel: p.alertlevel || "Green",
          severityColor: severityInfo.color,
          severityEmoji: severityInfo.emoji,
          lat: coords ? Number(coords[1]) : null,
          lng: coords ? Number(coords[0]) : null,
          isCurrent: String(p.iscurrent).toLowerCase() === "true",
          country: "India",
          region: p.country || "India",
          startDate: p.fromdate || null,
          endDate: p.todate || null,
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
  const appname = (process.env.RELIEFWEB_APPNAME || "").trim();
  if (!appname) return [];
  try {
    const res = await fetch(`${RELIEFWEB_URL}?appname=${encodeURIComponent(appname)}`, {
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
async function getAlertsNear({ lat, lng, radiusKm = 450, query = "" }) {
  const key = cacheKey(["crisis-alerts-v3", Math.round(lat * 2) / 2, Math.round(lng * 2) / 2, String(query).toLowerCase().trim()]);
  const cached = getCached(key);
  if (cached) return cached;

  const [gdacsAlerts, reliefWebAlerts, imdWarnings, imdCyclones, usgsAlerts, meteoHazards] = await Promise.all([
    fetchGdacs(),
    fetchReliefWeb(),
    fetchImdWarnings(),
    fetchImdCyclones(),
    fetchUsgsEarthquakes(lat, lng, radiusKm),
    fetchOpenMeteoHazards(lat, lng, radiusKm),
  ]);

  // Attach distanceKm and filter coordinate-based alerts by proximity
  const filterByProximity = (alerts) =>
    alerts
      .map((a) => {
        if (a.lat == null || a.lng == null) return a;
        const dist = Math.round(haversineKm(lat, lng, a.lat, a.lng));
        const metrics = Array.isArray(a.metrics) && a.metrics.length ? a.metrics : [`${dist} km away`];
        return { ...a, distanceKm: dist, metrics };
      })
      .filter((a) => a.distanceKm == null || a.distanceKm <= radiusKm);

  const nearbyGdacs   = filterByProximity(gdacsAlerts);
  const nearbyImdWarn = filterByProximity(imdWarnings);
  const nearbyImdCyc  = filterByProximity(imdCyclones);

  // Filter ReliefWeb (no coordinates): only include if recent (<= 30 days) AND specifically matches the searched region
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const qLower = String(query || "").trim().toLowerCase();
  const relevantReliefWeb = reliefWebAlerts.filter((a) => {
    const dt = a.startDate ? Date.parse(a.startDate) : NaN;
    if (Number.isFinite(dt) && dt < thirtyDaysAgo) return false;
    if (!qLower || qLower.length < 3) return false;
    const hay = `${a.title} ${a.region}`.toLowerCase();
    return hay.includes(qLower);
  });

  // Deduplicate by disaster type — keep one alert per type (prefer local telemetry & higher severity)
  const severityOrder = { critical: 3, high: 2, moderate: 1 };
  const byType = new Map();

  // Priority order (later overwrites earlier on equal/higher severity):
  // ReliefWeb < GDACS < IMD Cyclones < IMD Warnings < Open-Meteo / USGS (exact local coordinates)
  [
    ...relevantReliefWeb,
    ...nearbyGdacs,
    ...nearbyImdCyc,
    ...nearbyImdWarn,
    ...meteoHazards,
    ...usgsAlerts,
  ].forEach((alert) => {
    const existing = byType.get(alert.type);
    const nextRank = (severityOrder[alert.severity] || 0) + (alert.distanceKm != null ? 0.5 : 0);
    const prevRank = existing ? (severityOrder[existing.severity] || 0) + (existing.distanceKm != null ? 0.5 : 0) : -1;
    if (!existing || nextRank >= prevRank) {
      byType.set(alert.type, alert);
    }
  });

  const alerts = [...byType.values()].sort(
    (a, b) => (severityOrder[b.severity] || 0) - (severityOrder[a.severity] || 0)
  );

  // Enrich each alert with an exact human-readable locationName ("Where it is")
  const enrichedAlerts = await Promise.all(
    alerts.map(async (a) => {
      let locationName = a.region && a.region !== "India" && a.region !== "Local Forecast" ? a.region : "";
      if (!locationName && a.lat != null && a.lng != null) {
        locationName = await resolvePlaceName(a.lat, a.lng);
      }
      if (!locationName && a.lat != null && a.lng != null) {
        locationName = `${a.lat.toFixed(2)}°N, ${a.lng.toFixed(2)}°E`;
      }
      if (!locationName) {
        locationName = a.region || "India";
      }
      return {
        ...a,
        locationName,
      };
    })
  );

  setCached(key, enrichedAlerts, CACHE_TTL_MS);
  return enrichedAlerts;
}

module.exports = { getAlertsNear };
