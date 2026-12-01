/**
 * enrichmentQueue.js — Background NGO enrichment queue.
 *
 * When a search returns NGOs, those with a website URL that haven't been
 * scraped (or whose scrape is older than SCRAPE_TTL_DAYS) are added here.
 *
 * The queue runs with limited concurrency (default 3 workers) so it never
 * slams the server or external sites. Each job:
 *   1. Scrapes the NGO's website (scraperService)
 *   2. Runs AI trust analysis (aiTrustService)
 *   3. Upserts results into NgoEnrichment MongoDB collection
 *
 * This module is a singleton — import and use from anywhere.
 */

const { isDbConnected } = require("../config/db");
const NgoEnrichment = require("../models/NgoEnrichment");
const { scrapeNgoWebsite } = require("./scraperService");
const { analyzeTrust } = require("./aiTrustService");
const { createLogger } = require("../utils/logger");
const env = require("../config/env");

const log = createLogger("enrichment-queue");

// ─── Queue state ───────────────────────────────────────────────────────────────
const queue = [];           // Array of job objects
const inProgress = new Set(); // placeIds currently being processed
let activeWorkers = 0;

const CONCURRENCY = env.scrapeConcurrency || 3;
const ANALYSIS_VERSION = 2;
const TTL_MS = (env.scrapeTtlDays || 14) * 24 * 60 * 60 * 1000;
const RETRY_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000; // 7 days for failed sites

// ─── Queue management ──────────────────────────────────────────────────────────

/**
 * Check if an NGO needs enrichment based on its stored scrape record.
 */
function needsEnrichment(ngo, existing) {
  if (existing?.analysisVersion !== ANALYSIS_VERSION || existing.website !== (ngo.website || "")) return true;
  if (["pending", "queued"].includes(existing.scrapeStatus)) return true;
  const age = Date.now() - new Date(existing.lastScrapedAt || 0).getTime();
  const retry = ["failed", "blocked"].includes(existing.scrapeStatus);
  return age >= (retry ? RETRY_COOLDOWN_MS : TTL_MS);
}

// The database contains completed results. Queued/running ownership stays
// in this process, so an interrupted job is eligible on the next search.
function enqueueMany(ngos, cached) {
  if (!isDbConnected()) return;
  for (const ngo of ngos) {
    if (!ngo.placeId || inProgress.has(ngo.placeId) || !needsEnrichment(ngo, cached.get(ngo.placeId))) continue;
    inProgress.add(ngo.placeId);
    queue.push({ placeId: ngo.placeId, name: ngo.name, website: ngo.website, ngo });
  }
  drain();
}

/**
 * Process jobs from the queue up to CONCURRENCY limit.
 */
function drain() {
  while (activeWorkers < CONCURRENCY && queue.length > 0) {
    const job = queue.shift();
    activeWorkers++;
    processJob(job)
      .catch((err) => log.warn(`Job failed for ${job.placeId}: ${err.message}`))
      .finally(() => {
        inProgress.delete(job.placeId);
        activeWorkers--;
        drain(); // process next
      });
  }
}

/**
 * Run the full scrape + AI trust pipeline for one NGO.
 */
async function processJob(job) {
  log.info(`Processing: ${job.name} — ${job.website || "Google Places only"}`);

  try {
    // 1. Scrape website (if NGO has a website)
    const scraped = job.website
      ? await scrapeNgoWebsite({ websiteUrl: job.website, ngoName: job.name })
      : {
          scrapeStatus: "no_website",
          scrapeHttpStatus: null,
          scrapeError: "",
          isHttps: false,
          registrations: {},
          socialLinks: [],
          discoveredPages: [],
          phoneNumbers: [],
          impactStats: [],
          rawText: "",
        };

    // 2. AI trust analysis (website + Google rating/reviews)
    const enriched = await analyzeTrust({ scraped, ngo: job.ngo });

    // 3. Save to MongoDB
    await NgoEnrichment.findOneAndReplace(
      { placeId: job.placeId },
      {
        ...enriched, placeId: job.placeId, analysisVersion: ANALYSIS_VERSION,
        scrapeStatus: scraped.scrapeStatus, lastScrapedAt: new Date(),
        scrapeHttpStatus: scraped.scrapeHttpStatus, scrapeError: scraped.scrapeError || "",
      },
      { upsert: true, runValidators: true }
    );

    log.info(`Enriched ${job.name}: score=${enriched.trustScore} tier=${enriched.trustTier}`);
  } catch (err) {
    const failed = await analyzeTrust({ scraped: { scrapeStatus: "failed", registrations: {}, socialLinks: [] }, ngo: job.ngo });
    await NgoEnrichment.findOneAndReplace(
      { placeId: job.placeId },
      { ...failed, placeId: job.placeId, analysisVersion: ANALYSIS_VERSION, scrapeStatus: "failed", lastScrapedAt: new Date(), scrapeError: err.message },
      { upsert: true }
    ).catch(() => {});
    throw err;
  }
}

/**
 * Get enrichment data for a list of placeIds (for frontend polling).
 * Returns a Map of placeId → enrichment record.
 */
async function getEnrichmentByPlaceIds(placeIds) {
  if (!isDbConnected() || !placeIds || !placeIds.length) return new Map();
  try {
    const docs = await NgoEnrichment.find({ placeId: { $in: placeIds } }).lean();
    return new Map(docs.map((d) => [d.placeId, d]));
  } catch {
    return new Map();
  }
}

/**
 * Get queue status info (for /api/admin/enrichment-status or debugging).
 */
function queueStatus() {
  return {
    queued: queue.length,
    activeWorkers,
  };
}

function isRefreshing(placeId) { return inProgress.has(placeId); }

module.exports = { ANALYSIS_VERSION, isRefreshing, enqueueMany, getEnrichmentByPlaceIds, queueStatus };
