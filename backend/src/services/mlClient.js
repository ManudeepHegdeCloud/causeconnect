/**
 * Client & lightweight process manager for TrustAid's local Python scikit-learn
 * FastAPI microservice (ml/service.py on port 8001 by default).
 *
 * Non-blocking and fault-tolerant: if the Python service is disabled or unavailable,
 * prediction calls return null so the rule engine + Gemini continue seamlessly.
 */

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const env = require("../config/env");
const { createLogger } = require("../utils/logger");

const log = createLogger("ml-client");
const ML_DIR = path.resolve(__dirname, "../../../ml");
const ARTIFACT_CHECK_PATH = path.join(ML_DIR, "artifacts", "cause_model.joblib");

let mlProcess = null;
let startPromise = null;

function isLocalUrl(urlString) {
  try {
    const parsed = new URL(urlString);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return false;
  }
}

async function fetchJson(endpointPath, { method = "GET", body = null, timeoutMs = 1500 } = {}) {
  if (!env.mlServiceUrl) return null;
  try {
    const options = {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    };
    const res = await fetch(`${env.mlServiceUrl}${endpointPath}`, options);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function getMlHealth() {
  return fetchJson("/health", { timeoutMs: 1200 });
}

async function getMlMetrics() {
  return fetchJson("/metrics", { timeoutMs: 1500 });
}

function stopMlService() {
  if (mlProcess && !mlProcess.killed) {
    try {
      mlProcess.kill();
    } catch {
      // ignore teardown errors
    }
    mlProcess = null;
  }
}

async function ensureMlServiceStarted() {
  if (!env.mlServiceUrl) return false;
  const existing = await getMlHealth();
  if (existing && existing.modelsLoaded) {
    return true;
  }

  if (!env.mlAutoStart || !isLocalUrl(env.mlServiceUrl)) {
    return false;
  }

  if (!fs.existsSync(ARTIFACT_CHECK_PATH)) {
    log.warn("ML artifacts not found; skipping Python ML auto-start", {
      expectedPath: ARTIFACT_CHECK_PATH,
    });
    return false;
  }

  if (startPromise) return startPromise;

  startPromise = (async () => {
    try {
      const parsed = new URL(env.mlServiceUrl);
      const port = parsed.port || "8001";
      const host = parsed.hostname === "localhost" ? "127.0.0.1" : parsed.hostname;
      const pythonBin = process.env.PYTHON_BIN || "python";

      const child = spawn(
        pythonBin,
        ["-m", "uvicorn", "service:app", "--host", host, "--port", String(port)],
        {
          cwd: ML_DIR,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        }
      );

      mlProcess = child;
      child.stdout.on("data", (chunk) => {
        const line = String(chunk).trim();
        if (line) log.info(`[py] ${line}`);
      });
      child.stderr.on("data", (chunk) => {
        const line = String(chunk).trim();
        if (line && !line.includes("INFO:")) log.info(`[py] ${line}`);
      });
      child.on("exit", (code) => {
        if (mlProcess === child) mlProcess = null;
        if (code && code !== 0) {
          log.warn(`Python ML service exited with code ${code}`);
        }
      });

      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const health = await getMlHealth();
        if (health && health.modelsLoaded) {
          log.info(`Python ML service ready at ${env.mlServiceUrl}`);
          return true;
        }
        await new Promise((r) => setTimeout(r, 400));
      }

      log.warn("Python ML service did not become ready within 8s; continuing with fallback");
      return false;
    } catch (err) {
      log.warn(`Unable to start Python ML service: ${err.message}`);
      return false;
    } finally {
      startPromise = null;
    }
  })();

  return startPromise;
}

function buildMlPayload({ scraped = {}, ngo = {} }) {
  const reg = scraped.registrations || {};
  return {
    ngoName: String(ngo.name || ""),
    address: String(ngo.address || ""),
    siteTitle: String(scraped.siteTitle || ""),
    metaDescription: String(scraped.metaDescription || ""),
    missionStatement: String(scraped.missionStatement || ""),
    aboutExcerpt: String(scraped.aboutExcerpt || ""),
    leadershipNotes: String(scraped.leadershipNotes || ""),
    rawText: String(scraped.rawText || "").slice(0, 2200),
    impactStats: Array.isArray(scraped.impactStats) ? scraped.impactStats : [],
    discoveredPageLabels: Array.isArray(scraped.discoveredPages)
      ? scraped.discoveredPages.map((p) => String(p?.label || p?.key || "")).filter(Boolean)
      : [],
    isHttps: Boolean(scraped.isHttps),
    foundedYear: typeof scraped.foundedYear === "number" ? scraped.foundedYear : null,
    hasAnnualReport: Boolean(scraped.hasAnnualReport),
    hasTeamPage: Boolean(scraped.hasTeamPage),
    hasFinancialPage: Boolean(scraped.hasFinancialPage),
    hasDonateUrl: Boolean(scraped.donateUrl),
    hasVolunteerUrl: Boolean(scraped.volunteerUrl),
    hasAnnualReportUrl: Boolean(scraped.annualReportUrl),
    hasTeamUrl: Boolean(scraped.teamUrl),
    hasEmail: Boolean(scraped.contactEmail),
    phoneCount: Array.isArray(scraped.phoneNumbers) ? scraped.phoneNumbers.length : 0,
    hasContactAddress: Boolean(scraped.contactAddress),
    socialCount: Array.isArray(scraped.socialLinks) ? scraped.socialLinks.length : 0,
    discoveredPagesCount: Array.isArray(scraped.discoveredPages) ? scraped.discoveredPages.length : 0,
    has80G: Boolean(reg.has80G),
    has12A: Boolean(reg.has12A),
    hasFcra: Boolean(reg.hasFcra),
    hasCsr1: Boolean(reg.hasCsr1),
    hasDarpan: Boolean(reg.hasDarpan),
    hasEntityReg: Boolean(reg.hasEntityReg),
    googleRating: typeof ngo.rating === "number" ? ngo.rating : null,
    googleReviewCount: Number(ngo.userRatingCount || 0),
  };
}

async function predictWithPythonMl({ scraped, ngo }) {
  if (!scraped || scraped.scrapeStatus !== "success") return null;
  const payload = buildMlPayload({ scraped, ngo });
  return fetchJson("/predict", {
    method: "POST",
    body: payload,
    timeoutMs: env.mlRequestTimeoutMs || 2500,
  });
}

process.once("exit", stopMlService);
process.once("SIGINT", stopMlService);
process.once("SIGTERM", stopMlService);

module.exports = {
  ensureMlServiceStarted,
  stopMlService,
  predictWithPythonMl,
  getMlMetrics,
  getMlHealth,
  buildMlPayload,
};
