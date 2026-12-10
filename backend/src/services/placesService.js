/**
 * Google Places API (New) — server-side NGO discovery.
 *
 * Strategy:
 *   Run multiple targeted Text Search queries in parallel (paginated, up to
 *   3 pages × 20 = 60 results per query). Results are merged, deduped by
 *   place ID, type-filtered, haversine-filtered, and sorted nearest-first.
 *
 * No Nearby Search (pollutes with temples). No Geocoding API (coordinates
 * come directly from Places API responses). No invented coordinates.
 */

const env = require("../config/env");
const PlacesSearchCache = require("../models/PlacesSearchCache");
const { isDbConnected } = require("../config/db");
const { cacheKey, getCached, setCached } = require("../utils/cache");
const { isValidLatitude, isValidLongitude, haversineKm } = require("../utils/geo");
const { KeyPool, computeCooldownMs } = require("../utils/keyPool");

const PLACES_TEXT_URL = "https://places.googleapis.com/v1/places:searchText";
const placesKeyPool = new KeyPool("Places", env.googleMapsServerKeys);

// ─── Type filters ─────────────────────────────────────────────────────────────

const NGO_POSITIVE_TYPES = new Set([
  "non_profit_organization",
  "association_or_organization",
  "social_services",
]);

const RELIGIOUS_ONLY_TYPES = new Set([
  "hindu_temple",
  "church",
  "mosque",
  "synagogue",
  "jain_temple",
  "buddhist_temple",
  "place_of_worship",
]);

function isLikelyNgo(place) {
  const types = new Set(place.types || []);
  for (const t of NGO_POSITIVE_TYPES) if (types.has(t)) return true;
  for (const t of RELIGIOUS_ONLY_TYPES) if (types.has(t)) return false;
  return true; // community centres, generics — keep
}

// ─── Query bank ───────────────────────────────────────────────────────────────

/**
 * Base queries that run for every search regardless of category.
 */
const BASE_QUERIES = [
  "NGO nonprofit charity organization",
  "charitable trust foundation",
  "social welfare community service organisation",
  "child welfare women empowerment education NGO",
  "food distribution shelter healthcare relief NGO",
  "disability rehabilitation environment animal NGO",
];

/**
 * Extra queries activated when the user has selected a specific category.
 */
const CATEGORY_QUERIES = {
  education:         ["education NGO school literacy scholarship", "underprivileged children learning trust"],
  healthcare:        ["free hospital clinic medical relief NGO", "charitable health eye care blood bank trust"],
  food:              ["food bank free meal hunger relief NGO", "annadanam community kitchen mid day meal trust"],
  environment:       ["environmental conservation nature tree planting NGO", "ecology climate sustainability wildlife trust"],
  animal_welfare:    ["animal shelter rescue welfare NGO", "stray animal veterinary goshala wildlife rescue trust"],
  women_empowerment: ["women empowerment NGO self help mahila", "women shelter skill training welfare trust"],
  child_welfare:     ["child welfare orphanage child rights NGO", "street children foster care charity trust"],
};

// ─── Field masks ──────────────────────────────────────────────────────────────

const NGO_BASE_FIELDS = [
  "places.id",
  "places.name",
  "places.displayName",
  "places.location",
  "places.formattedAddress",
  "places.shortFormattedAddress",
  "places.nationalPhoneNumber",
  "places.internationalPhoneNumber",
  "places.websiteUri",
  "places.editorialSummary",
  "places.googleMapsUri",
  "places.types",
  "places.rating",
  "places.userRatingCount",
];

const NGO_FIELD_MASK = [...NGO_BASE_FIELDS, "places.reviews"].join(",");
const NGO_FIELD_MASK_NO_REVIEWS = NGO_BASE_FIELDS.join(",");

const LOCATION_FIELD_MASK = [
  "places.id",
  "places.displayName",
  "places.location",
  "places.formattedAddress",
].join(",");

const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_RADIUS_M  = 50_000;
const MAX_PAGES     = 2;   // up to 2 pages × 20 = 40 per query (~60% fewer Places calls)

// ─── Helpers ─────────────────────────────────────────────────────────────────

function requireApiKey() {
  if (!placesKeyPool.hasKeys()) {
    throw Object.assign(new Error("GOOGLE_MAPS_SERVER_KEY is not configured"), {
      statusCode: 503,
      publicMessage: "Places API is not configured. Set GOOGLE_MAPS_SERVER_KEY or GOOGLE_MAPS_SERVER_KEYS in .env.",
    });
  }
}

async function readL2Cache(key) {
  if (!isDbConnected()) return null;
  try {
    const doc = await PlacesSearchCache.findOne({ cacheKey: key }).lean();
    return doc?.records?.length ? doc.records : null;
  } catch {
    return null;
  }
}

async function writeL2Cache(key, records) {
  if (!isDbConnected() || !Array.isArray(records) || !records.length) return;
  try {
    await PlacesSearchCache.findOneAndUpdate(
      { cacheKey: key },
      { $set: { cacheKey: key, records, createdAt: new Date() } },
      { upsert: true }
    );
  } catch {
    // Cache write is best-effort
  }
}

async function placesPost(url, body, fieldMask = NGO_FIELD_MASK) {
  requireApiKey();
  const slots = placesKeyPool.getOrderedSlots();

  if (!slots.length) {
    throw Object.assign(
      new Error("All Google Places API keys are in quota cooldown"),
      {
        statusCode: 429,
        isQuotaExhausted: true,
        publicMessage:
          "Google Places daily search quota reached on all configured API keys. Add extra keys in .env or try again after quota reset.",
      }
    );
  }

  let activeMask = fieldMask;
  let lastError = null;

  for (const { key } of slots) {
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask": activeMask,
        },
        body: JSON.stringify(body),
      });

      if (response.ok) {
        return response.json();
      }

      const text = await response.text().catch(() => "");

      // Quota / billing / permission failure — cool down this key and fail over immediately
      if ([401, 403, 429].includes(response.status)) {
        placesKeyPool.markCooldown(key, key, computeCooldownMs(response.status, text), `HTTP ${response.status}`);
        lastError = Object.assign(
          new Error(`Places API key error (${response.status}): ${text.slice(0, 200)}`),
          {
            statusCode: response.status === 429 ? 429 : 502,
            isQuotaExhausted: response.status === 429 || response.status === 403,
            publicMessage:
              response.status === 429
                ? "Google Places search quota reached on all configured keys. Add extra keys in .env or retry later."
                : "Places API key rejected request.",
          }
        );
        continue;
      }

      // If reviews mask isn't permitted/supported, retry once on same key without reviews
      if (response.status === 400 && activeMask.includes("places.reviews") && text.toLowerCase().includes("reviews")) {
        activeMask = NGO_FIELD_MASK_NO_REVIEWS;
        const retryRes = await fetch(url, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Goog-Api-Key": key,
            "X-Goog-FieldMask": activeMask,
          },
          body: JSON.stringify(body),
        });
        if (retryRes.ok) return retryRes.json();
      }

      throw Object.assign(
        new Error(`Places API request failed (${response.status}): ${text}`),
        { statusCode: 502, publicMessage: "Places API request failed." }
      );
    } catch (err) {
      if (err.statusCode === 502 && !err.isQuotaExhausted) throw err;
      lastError = err;
    }
  }

  throw lastError || Object.assign(
    new Error("All Google Places API keys failed"),
    { statusCode: 503, isQuotaExhausted: true, publicMessage: "Places search unavailable across configured keys." }
  );
}

// ─── Paginated single query ───────────────────────────────────────────────────

/**
 * Run one text query with locationBias, paginating up to MAX_PAGES pages.
 * Uses locationBias (soft) so NGOs slightly outside the circle still appear;
 * strict enforcement is done by haversine post-filter.
 */
async function paginatedQuery({ textQuery, lat, lng, radiusKm }) {
  const radiusMetres = Math.min(radiusKm * 1000, MAX_RADIUS_M);
  const locationBias = {
    circle: { center: { latitude: lat, longitude: lng }, radius: radiusMetres },
  };

  let places = [];
  let pageToken = null;
  let fatalError = null;

  for (let page = 0; page < MAX_PAGES; page++) {
    const body = { textQuery, maxResultCount: 20, locationBias };
    if (pageToken) body.pageToken = pageToken;

    try {
      const data = await placesPost(PLACES_TEXT_URL, body);
      const pagePlaces = data.places || [];
      places = places.concat(pagePlaces);
      pageToken = data.nextPageToken || null;
      if (!pageToken || pagePlaces.length < 20) break;
    } catch (err) {
      if (page === 0) fatalError = err;
      break;
    }
  }

  return { places, fatalError };
}

// ─── Normalisation ────────────────────────────────────────────────────────────

function normalizeReviews(rawReviews) {
  if (!Array.isArray(rawReviews)) return [];
  return rawReviews
    .slice(0, 5)
    .map((r) => ({
      author:       r.authorAttribution?.displayName || "Google User",
      authorUri:    r.authorAttribution?.uri || "",
      rating:       Number(r.rating || 0),
      text:         (r.text?.text || r.originalText?.text || "").trim(),
      relativeTime: r.relativePublishTimeDescription || "",
      publishTime:  r.publishTime || "",
    }))
    .filter((r) => r.text || r.rating > 0);
}

function normalisePlaceToNgo(place) {
  const loc = place.location;
  const hasCoords =
    loc && isValidLatitude(loc.latitude) && isValidLongitude(loc.longitude);

  const record = {
    placeId: place.id || "",
    name: place.displayName?.text || "Unknown",
    description: place.editorialSummary?.text || "",
    address: place.formattedAddress || place.shortFormattedAddress || "",
    phone: place.nationalPhoneNumber || place.internationalPhoneNumber || "",
    website: place.websiteUri || "",
    googleMapsUrl: place.googleMapsUri || "",
    rating: place.rating != null ? Number(place.rating) : null,
    userRatingCount: Number(place.userRatingCount || 0),
    reviews: normalizeReviews(place.reviews),
    category: "other",
    placeTypes: place.types || [],
    sources: [{
      type: "openstreetmap",
      name: "Google Places API (New)",
      url: place.googleMapsUri || "",
      externalId: place.id || "",
      confidence: 0.7,
    }],
    verificationStatus: "discovered",
    locationUnresolved: !hasCoords,
  };

  if (hasCoords) {
    record.location = { type: "Point", coordinates: [loc.longitude, loc.latitude] };
    record._rawLat = loc.latitude;
    record._rawLng = loc.longitude;
  }

  return record;
}

// ─── Location name resolution ─────────────────────────────────────────────────

async function resolveLocationName(locationName) {
  requireApiKey();
  const cKey = cacheKey(["location-resolve-v2", locationName.toLowerCase().trim()]);
  const hit = getCached(cKey);
  if (hit) return hit;

  const l2Hit = await readL2Cache(cKey);
  if (l2Hit && l2Hit[0]) {
    setCached(cKey, l2Hit[0], CACHE_TTL_MS);
    return l2Hit[0];
  }

  const data = await placesPost(
    PLACES_TEXT_URL,
    { textQuery: locationName, maxResultCount: 1 },
    LOCATION_FIELD_MASK
  );

  const place = data.places?.[0];
  if (!place?.location) {
    throw Object.assign(
      new Error(`Could not find location: "${locationName}"`),
      { statusCode: 404, publicMessage: `Location not found: "${locationName}". Try a different spelling.` }
    );
  }

  const result = {
    lat: place.location.latitude,
    lng: place.location.longitude,
    displayName: place.displayName?.text || locationName,
    formattedAddress: place.formattedAddress || locationName,
  };
  setCached(cKey, result, CACHE_TTL_MS);
  await writeL2Cache(cKey, [result]);
  return result;
}

// ─── Main discovery ───────────────────────────────────────────────────────────

/**
 * Find NGOs near coordinates. Runs queries in parallel, checks L1 (RAM) + L2 (MongoDB 24h),
 * merges, deduplicates, type-filters, haversine-filters, sorts nearest-first.
 *
 * @param {{ lat: number, lng: number, radiusKm: number, category?: string }} params
 */
async function findNgosNearWithPlaces({ lat, lng, radiusKm, category }) {
  requireApiKey();

  const key = cacheKey(["places-nearby-v5", lat.toFixed(2), lng.toFixed(2), radiusKm, category || "all"]);
  const cached = getCached(key);
  if (cached) return cached;

  const l2Cached = await readL2Cache(key);
  if (l2Cached) {
    setCached(key, l2Cached, CACHE_TTL_MS);
    return l2Cached;
  }

  // When a specific cause is chosen, query ONLY that cause so unrelated NGOs don't flood the results.
  const hasSpecificCategory = Boolean(category && category !== "all" && CATEGORY_QUERIES[category]);
  const queries = hasSpecificCategory ? [...CATEGORY_QUERIES[category]] : [...BASE_QUERIES];

  // Run queries in parallel (each paginated with multi-key failover)
  const queryResults = await Promise.all(
    queries.map((q) => paginatedQuery({ textQuery: q, lat, lng, radiusKm }))
  );

  const allPlaces = queryResults.flatMap((r) => r.places);
  if (!allPlaces.length) {
    const firstErr = queryResults.find((r) => r.fatalError)?.fatalError;
    if (firstErr) throw firstErr;
  }

  // 1. Deduplicate by place ID
  const seen = new Set();
  const unique = allPlaces.filter((p) => {
    if (!p.id || seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  });

  // 2. Type filter: drop purely-religious, keep genuine NGOs/charities
  const ngoOnly = unique.filter(isLikelyNgo);

  // 3. Haversine post-filter: strict radius
  const withinRadius = ngoOnly.filter((p) =>
    !p.location ||
    haversineKm(lat, lng, p.location.latitude, p.location.longitude) <= radiusKm
  );

  // 4. Normalise, annotate distanceKm, sort nearest-first
  const records = withinRadius
    .map((p) => {
      const rec = normalisePlaceToNgo(p);
      if (rec._rawLat != null) {
        rec.distanceKm = Math.round(haversineKm(lat, lng, rec._rawLat, rec._rawLng) * 10) / 10;
        delete rec._rawLat;
        delete rec._rawLng;
      }
      return rec;
    })
    .sort((a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity));

  if (records.length > 0) {
    setCached(key, records, CACHE_TTL_MS);
    await writeL2Cache(key, records);
  }
  return records;
}

/**
 * Text Search for NGOs by explicit user query string, with optional location bias.
 */
async function searchNgosWithPlaces({ query, lat, lng, radiusKm }) {
  requireApiKey();
  const body = { textQuery: query, maxResultCount: 20 };
  if (lat != null && lng != null) {
    body.locationBias = {
      circle: {
        center: { latitude: lat, longitude: lng },
        radius: Math.min((radiusKm || 15) * 1000, MAX_RADIUS_M),
      },
    };
  }
  const data = await placesPost(PLACES_TEXT_URL, body);
  return (data.places || []).filter(isLikelyNgo).map(normalisePlaceToNgo);
}

module.exports = {
  resolveLocationName,
  findNgosNearWithPlaces,
  searchNgosWithPlaces,
  normalisePlaceToNgo,
};
