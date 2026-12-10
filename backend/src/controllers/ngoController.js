const PlacesSearchCache = require("../models/PlacesSearchCache");
const { NGO_CATEGORIES, CATEGORY_LABELS, RADIUS_PRESETS_KM } = require("../config/constants");
const env = require("../config/env");
const { isDbConnected } = require("../config/db");
const { isValidLatitude, isValidLongitude } = require("../utils/geo");
const { discoverNearby } = require("../services/discoveryService");
const { searchNgosWithPlaces, resolveLocationName } = require("../services/placesService");
const { ANALYSIS_VERSION, isRefreshing, enqueueMany, getEnrichmentByPlaceIds, queueStatus } = require("../services/enrichmentQueue");
const { getMlHealth, getMlMetrics } = require("../services/mlClient");

function pickEnrichmentFields(e, includeDeepProfile = false) {
  if (!e) return {};
  const base = {
    enrichmentStatus: e.scrapeStatus,
    refreshPending: isRefreshing(e.placeId),
    scrapeStatus: e.scrapeStatus,
    aiSummary: e.aiSummary || "",
    causes: e.causes || [],
    programs: e.programs || [],
    impactHighlights: e.impactHighlights || [],
    beneficiaries: e.beneficiaries || "",
    reviewSentiment: e.reviewSentiment || "",
    ogImage: e.ogImage || "",
    siteTitle: e.siteTitle || "",
    metaDescription: e.metaDescription || "",
    missionStatement: e.missionStatement || "",
    impactStats: e.impactStats || [],
    foundedYear: e.foundedYear || null,
    registrations: e.registrations || {},
    summarySource: e.summarySource || "",
    isHttps: e.isHttps,
    lastScrapedAt: e.lastScrapedAt,
    hasAnnualReport: e.hasAnnualReport || false,
    hasTeamPage: e.hasTeamPage || false,
    hasFinancialPage: e.hasFinancialPage || false,
    donateUrl: e.donateUrl || "",
    volunteerUrl: e.volunteerUrl || "",
    annualReportUrl: e.annualReportUrl || "",
    teamUrl: e.teamUrl || "",
    contactEmail: e.contactEmail || "",
    phoneNumbers: e.phoneNumbers || [],
    socialLinks: e.socialLinks || [],
    trustScore: e.trustScore ?? null,
    trustTier: e.trustTier || null,
    trustBreakdown: e.trustBreakdown || null,
    trustReasons: e.trustReasons || [],
    aiInsight: e.aiInsight || "",
    crisisCapabilities: e.crisisCapabilities || [],
    mlCauses: e.mlCauses || [],
    mlAuthenticityScore: typeof e.mlAuthenticityScore === "number" ? e.mlAuthenticityScore : null,
    scoringProvider: e.scoringProvider || "",
  };

  if (e.ngoName) base.name = e.ngoName;
  if (e.address) base.address = e.address;
  if (e.phone) base.phone = e.phone;
  if (e.website) base.website = e.website;
  if (e.googleMapsUrl) base.googleMapsUrl = e.googleMapsUrl;
  if (e.googleRating != null) base.rating = e.googleRating;
  if (e.googleReviewCount) base.userRatingCount = e.googleReviewCount;
  if (Array.isArray(e.googleReviews) && e.googleReviews.length) base.reviews = e.googleReviews;

  if (includeDeepProfile) {
    base.placeId = e.placeId;
    base.lastScrapedAt = e.lastScrapedAt;
    base.isRealNgoSite = e.isRealNgoSite;
    base.isHttps = e.isHttps;
    base.registrationSources = e.registrationSources || {};
    base.aboutExcerpt = e.aboutExcerpt || "";
    base.leadershipNotes = e.leadershipNotes || "";
    base.contactAddress = e.contactAddress || "";
    base.discoveredPages = e.discoveredPages || [];
  }

  return base;
}

function parseCoordinate(value, label, validator) {
  const number = Number(value);
  if (!validator(number)) {
    const error = new Error(`Invalid ${label}`);
    error.statusCode = 400;
    error.publicMessage = `Provide a valid ${label}.`;
    throw error;
  }
  return number;
}

function getHealth(_req, res) {
  res.json({
    service: "trustaid-api",
    stage: 2,
    status: "ok",
    mongodb: isDbConnected() ? "connected" : "disconnected",
    defaultRadiusKm: env.defaultRadiusKm,
    placesApiConfigured: env.googleMapsServerKeys.length > 0,
    placesKeysCount: env.googleMapsServerKeys.length,
    geminiKeysCount: env.geminiApiKeys.length,
    mlServiceUrl: env.mlServiceUrl,
  });
}

async function getMlStatus(_req, res) {
  const [health, metrics] = await Promise.all([getMlHealth(), getMlMetrics()]);
  res.json({
    ok: Boolean(health && health.modelsLoaded),
    serviceUrl: env.mlServiceUrl,
    health: health || { status: "unavailable", modelsLoaded: false },
    metrics: metrics || null,
  });
}

function getCategories(_req, res) {
  res.json({
    categories: NGO_CATEGORIES.map((id) => ({ id, label: CATEGORY_LABELS[id] })),
    radiusPresetsKm: RADIUS_PRESETS_KM,
    defaultRadiusKm: env.defaultRadiusKm,
  });
}

async function enrichRecords(records) {
  // Merge any already-stored enrichment data (trust scores, AI summaries, scraped details)
  // from MongoDB into the Places API records — instant, no blocking.
  const placeIds = records.filter((r) => r.placeId).map((r) => r.placeId);
  const enrichmentMap = await getEnrichmentByPlaceIds(placeIds);
  enqueueMany(records, enrichmentMap);
  const enrichedRecords = records.map((ngo) => {
    const e = ngo.placeId ? enrichmentMap.get(ngo.placeId) : null;
    if (e?.analysisVersion !== ANALYSIS_VERSION || (e.website || "") !== (ngo.website || "") || e.scrapeStatus === "pending" || e.scrapeStatus === "queued") {
      return { ...ngo, enrichmentStatus: isDbConnected() ? "pending" : "unavailable" };
    }
    return {
      ...pickEnrichmentFields(e, false),
      ...ngo,
    };
  });

  return enrichedRecords;
}

/**
 * GET /api/ngos/nearby
 *
 * Accepts two modes:
 *   Mode A — coordinates:  ?lat=&lng=&radius=
 *   Mode B — location name: ?location=city_name&radius=
 *     If radius is omitted in Mode B, defaults to 50 km (city-wide).
 *
 * Coordinates are obtained from Places API (New) in both modes.
 * Geocoding API is never called.
 */
const CATEGORY_KEYWORDS = {
  education: /\b(education|school|literacy|scholarship|student|learning|vidya|shiksha|college|tuition|study)\b/i,
  healthcare: /\b(health|hospital|clinic|medical|doctor|blood|eye|cancer|palliative|medicine|ayush|mental)\b/i,
  food: /\b(food|meal|hunger|kitchen|ration|nutrition|annadanam|akshaya|feeding|grain)\b/i,
  environment: /\b(environment|ecology|forest|tree|climate|water|lake|river|sustainability|green|waste|solar|conservation)\b/i,
  animal_welfare: /\b(animal|wildlife|pet|dog|cat|cow|cattle|goshala|gaushala|bird|vet|veterinary|fauna|stray|cupa|spca|pfa|prani)\b/i,
  women_empowerment: /\b(women|woman|mahila|girl|mother|maternal|widow|self[- ]?help|shg|gender|domestic violence)\b/i,
  child_welfare: /\b(child|children|orphan|orphanage|bal|youth|juvenile|kid|balwadi|foster|adoption)\b/i,
};

function matchesCategory(ngo, category) {
  if (!category || category === "all" || category === "other") return true;
  const causes = [...(ngo.causes || []), ...(ngo.mlCauses || [])];
  if (causes.includes(category)) return true;

  const rx = CATEGORY_KEYWORDS[category];
  if (!rx) return true;
  const hay = [
    ngo.name,
    ngo.description,
    ngo.aiSummary,
    ngo.missionStatement,
    ...(ngo.programs || []),
  ]
    .filter(Boolean)
    .join(" ");
  return rx.test(hay);
}

function filterAndRankByCategory(records, category) {
  if (!category || category === "all" || category === "other") return records;
  const filtered = records.filter((ngo) => {
    if (matchesCategory(ngo, category)) return true;
    // Keep unenriched Places hits (no scraped causes yet) returned directly by category query
    const hasEnrichedCauses = Array.isArray(ngo.causes) && ngo.causes.length > 0;
    return !hasEnrichedCauses;
  });
  return filtered.sort((a, b) => {
    const aHit = matchesCategory(a, category) ? 1 : 0;
    const bHit = matchesCategory(b, category) ? 1 : 0;
    if (aHit !== bHit) return bHit - aHit;
    return (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity);
  });
}

async function getNearby(req, res) {
  const locationName = (req.query.location || "").trim();
  const hasLocationName = locationName.length > 0;
  const hasCoords = req.query.lat != null && req.query.lng != null;

  if (!hasLocationName && !hasCoords) {
    const error = new Error("Provide lat+lng or a location name");
    error.statusCode = 400;
    error.publicMessage = "Provide ?lat=&lng= coordinates or ?location=city name.";
    throw error;
  }

  let lat, lng, resolvedLocation = null;

  if (hasLocationName) {
    // Resolve location name → coordinates via Places API (no Geocoding API)
    resolvedLocation = await resolveLocationName(locationName);
    lat = resolvedLocation.lat;
    lng = resolvedLocation.lng;
  } else {
    lat = parseCoordinate(req.query.lat, "latitude", isValidLatitude);
    lng = parseCoordinate(req.query.lng, "longitude", isValidLongitude);
  }

  // When only a location name is given (no radius) → city-wide (50 km cap)
  const defaultRadius = hasLocationName && !req.query.radius
    ? env.maxRadiusKm
    : env.defaultRadiusKm;
  const radiusKm = Math.min(
    Number(req.query.radius) || defaultRadius,
    env.maxRadiusKm
  );

  const category = (req.query.category || "").trim();
  const records = await discoverNearby({ lat, lng, radiusKm, category });

  const enrichedRecords = filterAndRankByCategory(await enrichRecords(records), category);

  res.json({
    count: enrichedRecords.length,
    radiusKm,
    center: { lat, lng },
    resolvedLocation,
    ngos: enrichedRecords,
  });
}

/**
 * GET /api/ngos/search?q=&lat=&lng=&radius=
 * Text search backed by Places API (New) Text Search.
 */
async function searchNgos(req, res) {
  const query = (req.query.q || "").trim();
  if (!query) {
    const error = new Error("Missing search query");
    error.statusCode = 400;
    error.publicMessage = "Provide a search query via ?q=";
    throw error;
  }

  const lat = req.query.lat != null
    ? parseCoordinate(req.query.lat, "latitude", isValidLatitude) : null;
  const lng = req.query.lng != null
    ? parseCoordinate(req.query.lng, "longitude", isValidLongitude) : null;
  const radiusKm = Number(req.query.radius) || env.defaultRadiusKm;

  const records = await searchNgosWithPlaces({ query, lat, lng, radiusKm });
  res.json({ count: records.length, query, ngos: await enrichRecords(records) });
}

async function getNgoById(req, res) {
  const { id } = req.params;
  if (!id) {
    return res.status(400).json({ error: "Missing NGO id" });
  }

  // Look up cached place snapshot (if available) + enrichment doc
  let cachedPlace = null;
  if (isDbConnected()) {
    const cacheDoc = await PlacesSearchCache.findOne(
      { "records.placeId": id },
      { "records.$": 1 }
    ).lean().catch(() => null);
    cachedPlace = cacheDoc?.records?.[0] || null;
  }

  const enrichmentMap = await getEnrichmentByPlaceIds([id]);
  const previous = enrichmentMap.get(id);
  const enrichment = previous?.analysisVersion === ANALYSIS_VERSION &&
    (!cachedPlace || (previous.website || "") === (cachedPlace.website || "")) ? previous : null;
  const snapshot = cachedPlace || (previous ? {
    placeId: id, name: previous.ngoName, website: previous.website, address: previous.address,
    phone: previous.phone, rating: previous.googleRating, userRatingCount: previous.googleReviewCount,
    reviews: previous.googleReviews, googleMapsUrl: previous.googleMapsUrl,
  } : null);
  if (snapshot) enqueueMany([snapshot], enrichmentMap);

  if (!enrichment && !snapshot) {
    return res.status(404).json({ error: "NGO profile not found. Try discovering NGOs in your city first." });
  }

  res.json({
    ...(enrichment ? pickEnrichmentFields(enrichment, true) : { placeId: id, enrichmentStatus: "pending" }),
    ...(snapshot || {}),
  });
}

/**
 * GET /api/ngos/enrichment?placeIds=id1,id2,id3
 *
 * Returns enrichment data (trust score, AI summary, scraped links) for
 * a list of place IDs. The frontend polls this after the initial search
 * to progressively update cards as background scraping completes.
 */
async function getEnrichment(req, res) {
  const raw = (req.query.placeIds || "").trim();
  if (!raw) {
    return res.json({ enrichments: {} });
  }
  const placeIds = raw.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 50);
  const enrichmentMap = await getEnrichmentByPlaceIds(placeIds);

  const enrichments = {};
  for (const [placeId, e] of enrichmentMap) {
    if (e.analysisVersion === ANALYSIS_VERSION) enrichments[placeId] = pickEnrichmentFields(e, false);
  }

  res.json({ enrichments, queueStatus: queueStatus() });
}

async function startDiscovery(req, res) {
  const lat = parseCoordinate(req.body.lat, "latitude", isValidLatitude);
  const lng = parseCoordinate(req.body.lng, "longitude", isValidLongitude);
  const radiusKm = Math.min(
    Number(req.body.radius) || env.defaultRadiusKm,
    env.maxRadiusKm
  );
  const records = await discoverNearby({ lat, lng, radiusKm });
  res.status(202).json({ accepted: true, discovered: records.length, records });
}

module.exports = { getHealth, getMlStatus, getCategories, getNearby, searchNgos, getNgoById, getEnrichment, startDiscovery, _filterAndRankByCategory: filterAndRankByCategory };
