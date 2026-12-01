/**
 * NgoEnrichment — MongoDB model for scraped + AI-analyzed NGO data.
 *
 * Stored separately from the base Ngo model so Places API records (which are
 * ephemeral / in-memory) can be enriched lazily. The placeId is the join key.
 *
 * Trust Score breakdown (0–100):
 *   legal        (30 pts) — 80G, 12A, FCRA, CSR-1, Darpan ID, Reg No.
 *   transparency (25 pts) — Annual report, Team page, clear address/email
 *   digital      (20 pts) — HTTPS, live site, address cross-match, socials
 *   reputation   (15 pts) — Google rating × review count (capped)
 *   aiAuth       (10 pts) — AI content authenticity & specificity score
 */

const mongoose = require("mongoose");

const googleReviewSchema = new mongoose.Schema(
  {
    author:       { type: String, default: "Google User" },
    authorUri:    { type: String, default: "" },
    rating:       { type: Number, default: 0 },
    text:         { type: String, default: "" },
    relativeTime: { type: String, default: "" },
    publishTime:  { type: String, default: "" },
  },
  { _id: false }
);

const discoveredPageSchema = new mongoose.Schema(
  {
    key:   { type: String, default: "" },
    label: { type: String, default: "" },
    url:   { type: String, default: "" },
  },
  { _id: false }
);

const enrichmentSchema = new mongoose.Schema(
  {
    // Join key — Google Places place ID
    placeId: { type: String, required: true, unique: true, index: true },

    // ── Base Places metadata snapshot (so direct /pages/ngo.html?id=... loads full profile)
    ngoName:           { type: String, default: "" },
    address:           { type: String, default: "" },
    phone:             { type: String, default: "" },
    website:           { type: String, default: "" },
    googleMapsUrl:     { type: String, default: "" },
    googleRating:      { type: Number, default: null },
    googleReviewCount: { type: Number, default: 0 },
    googleReviews:     { type: [googleReviewSchema], default: [] },

    // ── Scrape metadata ───────────────────────────────────────────────────
    scrapeStatus: {
      type: String,
      enum: ["pending", "queued", "success", "failed", "blocked", "no_website"],
      default: "pending",
      index: true,
    },
    analysisVersion: { type: Number, default: 0 },
    registrationSources: { type: Map, of: String, default: {} },
    summarySource: { type: String, enum: ["website", "ai", ""], default: "" },
    lastScrapedAt: { type: Date, default: null },
    scrapeHttpStatus: { type: Number, default: null },
    scrapeError: { type: String, default: "" },

    // ── Scraped content ───────────────────────────────────────────────────
    isHttps: { type: Boolean, default: null },
    ogImage: { type: String, default: "" },      // resolved absolute og:image / twitter:image
    siteTitle: { type: String, default: "" },
    metaDescription: { type: String, default: "" },
    missionStatement: { type: String, default: "" },
    aboutExcerpt: { type: String, default: "" },
    impactStats: { type: [String], default: [] },
    leadershipNotes: { type: String, default: "" },
    foundedYear: { type: Number, default: null },

    // ── AI-extracted fields ───────────────────────────────────────────────
    aiSummary: { type: String, default: "" },     // 2-3 sentence plain-English mission
    causes: { type: [String], default: [] },      // normalized to TrustAid categories
    programs: { type: [String], default: [] },    // top concrete programs/initiatives
    impactHighlights: { type: [String], default: [] },
    beneficiaries: { type: String, default: "" }, // who they help & where
    reviewSentiment: { type: String, default: "" }, // concise summary of Google reviews
    isRealNgoSite: { type: Boolean, default: null },
    // ── Python ML predictions & scoring provenance ─────────────────────────
    mlCauses: { type: [String], default: [] },
    mlAuthenticityScore: { type: Number, default: null },
    mlCrisisCapabilities: { type: [String], default: [] },
    scoringProvider: { type: String, default: "" },

    // Indian legal registrations found on site
    registrations: {
      has80G:       { type: Boolean, default: false },
      has12A:       { type: Boolean, default: false },
      hasFcra:      { type: Boolean, default: false },
      hasCsr1:      { type: Boolean, default: false },
      hasDarpan:    { type: Boolean, default: false },
      hasEntityReg: { type: Boolean, default: false },
      darpanId:     { type: String,  default: "" },
      regNumber:    { type: String,  default: "" },
    },

    // Transparency signals
    hasAnnualReport:   { type: Boolean, default: false },
    hasTeamPage:       { type: Boolean, default: false },
    hasFinancialPage:  { type: Boolean, default: false },

    // Direct action links & discovered subpages found on site
    donateUrl:       { type: String, default: "" },
    volunteerUrl:    { type: String, default: "" },
    annualReportUrl: { type: String, default: "" },
    teamUrl:         { type: String, default: "" },
    contactEmail:    { type: String, default: "" },
    phoneNumbers:    { type: [String], default: [] },
    contactAddress:  { type: String, default: "" },
    socialLinks:     { type: [String], default: [] },
    discoveredPages: { type: [discoveredPageSchema], default: [] },

    // ── Trust Score ───────────────────────────────────────────────────────
    trustScore: { type: Number, default: null, min: 0, max: 100 },
    trustTier: {
      type: String,
      enum: ["high", "moderate", "low", "unverified", null],
      default: null,
    },
    trustBreakdown: {
      legal:        { type: Number, default: 0 },
      transparency: { type: Number, default: 0 },
      digital:      { type: Number, default: 0 },
      reputation:   { type: Number, default: 0 },
      aiAuth:       { type: Number, default: 0 },
    },
    trustReasons: { type: [String], default: [] },  // human-readable badge list
    aiInsight: { type: String, default: "" },        // 1-sentence AI trust note

    // ── Crisis matching ───────────────────────────────────────────────────
    // Populated by AI crisis-to-NGO matching; list of crisis type codes this
    // NGO can help with (e.g. ["FL", "TC"]).
    crisisCapabilities: { type: [String], default: [] },
  },
  { timestamps: true }
);

// Expire stale enrichments so old scraped data doesn't last forever.
// TTL index is advisory — the enrichment queue checks lastScrapedAt itself.
enrichmentSchema.index({ lastScrapedAt: 1 });

module.exports = mongoose.model("NgoEnrichment", enrichmentSchema);
