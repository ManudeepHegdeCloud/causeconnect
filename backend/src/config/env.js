const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "../../../.env") });

function numberFromEnv(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

function boundedInt(name, fallback, min, max) {
  return Math.min(max, Math.max(min, Math.floor(numberFromEnv(name, fallback))));
}

function parseKeyList(multiName, singleName) {
  const combined = [process.env[singleName] || "", process.env[multiName] || ""]
    .join(",")
    .split(/[\s,;]+/)
    .map((k) => k.trim())
    .filter(Boolean);
  return [...new Set(combined)];
}

const googleMapsServerKeys = parseKeyList("GOOGLE_MAPS_SERVER_KEYS", "GOOGLE_MAPS_SERVER_KEY");
const geminiApiKeys = parseKeyList("GEMINI_API_KEYS", "GEMINI_API_KEY");
const groqAiApiKeys = parseKeyList("GROQ_AI_API_KEYS", "GROQ_AI_API_KEY");
const grokApiKeys = parseKeyList("GROK_API_KEYS", "GROK_API_KEY");

const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: numberFromEnv("PORT", 3000),
  mongodbUri: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/trustaid",
  defaultRadiusKm: numberFromEnv("DEFAULT_RADIUS_KM", 15),
  maxRadiusKm: numberFromEnv("MAX_RADIUS_KM", 50),
  overpassApiUrl:
    process.env.OVERPASS_API_URL || "https://overpass-api.de/api/interpreter",
  // Google Maps / Places API (New) — supports single key or comma-separated multi-account keys
  googleMapsServerKeys,
  googleMapsServerKey: googleMapsServerKeys[0] || "",
  // Browser key is embedded in the Maps JS API loader URL served to the client.
  googleMapsBrowserKey: process.env.GOOGLE_MAPS_BROWSER_KEY || "",
  // IMD API key — register free at https://mausam.imd.gov.in/api-portal
  // Leave blank to skip IMD alerts (GDACS + ReliefWeb still work without it).
  imdApiKey: process.env.IMD_API_KEY || "",
  // Grok (xAI) API key(s)
  grokApiKeys,
  grokApiKey: grokApiKeys[0] || "",
  // Gemini (Google AI) API key(s) — FREE tier at https://aistudio.google.com/apikey
  geminiApiKeys,
  geminiApiKey: geminiApiKeys[0] || "",
  // Groq AI — FREE tier at https://console.groq.com (no credit card)
  groqAiApiKeys,
  groqAiApiKey: groqAiApiKeys[0] || "",
  // Web scraping config
  scrapeTtlDays: boundedInt("SCRAPE_TTL_DAYS", 14, 1, 30),
  scrapeConcurrency: boundedInt("SCRAPE_CONCURRENCY", 3, 1, 4),
  scrapeTimeoutMs: boundedInt("SCRAPE_TIMEOUT_MS", 4500, 500, 15000),
  // Python scikit-learn ML microservice
  mlServiceUrl: (process.env.ML_SERVICE_URL || "http://127.0.0.1:8001").replace(/\/+$/, ""),
  mlAutoStart: process.env.ML_AUTO_START !== "false",
  mlRequestTimeoutMs: boundedInt("ML_REQUEST_TIMEOUT_MS", 2500, 500, 10000),
  devOwnerEmail: (process.env.DEV_OWNER_EMAIL || "manudeephegde8@gmail.com").trim().toLowerCase(),
  googleClientId: (process.env.GOOGLE_CLIENT_ID || "").trim(),
  emailUser: (process.env.EMAIL_USER || "").trim(),
  emailPass: (process.env.EMAIL_PASSWORD || process.env.EMAIL_PASS || "").trim(),
  adminJwtSecret: process.env.ADMIN_JWT_SECRET || "",
  adminBootstrapEmail: process.env.ADMIN_BOOTSTRAP_EMAIL || "",
  adminBootstrapPassword: process.env.ADMIN_BOOTSTRAP_PASSWORD || "",
};

module.exports = env;
