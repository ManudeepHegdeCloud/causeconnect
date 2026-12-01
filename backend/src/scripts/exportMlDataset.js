/**
 * Exports cleaned NGO enrichment records from MongoDB into ml/data/ngo_dataset.json
 * without leakage from downstream rule-computed trust scores or Gemini outage zeros.
 *
 * Run: node src/scripts/exportMlDataset.js (from backend/)
 */

const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const { connectDb } = require("../config/db");
const { NGO_CATEGORIES } = require("../config/constants");
const NgoEnrichment = require("../models/NgoEnrichment");
const PlacesSearchCache = require("../models/PlacesSearchCache");

const VALID_CAUSE_SET = new Set(NGO_CATEGORIES);
const VALID_CRISIS_SET = new Set(["FL", "TC", "EQ", "WF", "DR"]);

function cleanText(value, maxLen = 4000) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

async function main() {
  await connectDb();

  // Build fallback map from PlacesSearchCache in case older enrichment docs missed base fields
  const caches = await PlacesSearchCache.find({}).lean();
  const cacheByPlaceId = new Map();
  for (const c of caches) {
    for (const p of c.places || []) {
      if (p && p.id && !cacheByPlaceId.has(p.id)) {
        cacheByPlaceId.set(p.id, p);
      }
    }
  }

  const docs = await NgoEnrichment.find({
    $or: [{ scrapeStatus: "success" }, { isRealNgoSite: false }],
  })
    .sort({ updatedAt: -1 })
    .lean();

  const records = [];
  const seenKeys = new Set();

  for (const doc of docs) {
    if (seenKeys.has(doc.placeId)) continue;
    seenKeys.add(doc.placeId);

    const cached = cacheByPlaceId.get(doc.placeId) || {};
    const ngoName = cleanText(doc.ngoName || cached.name, 200);
    const address = cleanText(doc.address || cached.address, 300);
    const siteTitle = cleanText(doc.siteTitle, 250);
    const metaDescription = cleanText(doc.metaDescription, 600);
    const missionStatement = cleanText(doc.missionStatement, 1200);
    const aboutExcerpt = cleanText(doc.aboutExcerpt, 3000);
    const leadershipNotes = cleanText(doc.leadershipNotes, 1200);
    const impactStats = Array.isArray(doc.impactStats)
      ? doc.impactStats.map((s) => cleanText(s, 180)).filter(Boolean)
      : [];
    const discoveredPageLabels = Array.isArray(doc.discoveredPages)
      ? doc.discoveredPages.map((p) => cleanText(p?.label || p?.key, 80)).filter(Boolean)
      : [];

    const causes = Array.isArray(doc.causes)
      ? [...new Set(doc.causes.map((c) => String(c || "").trim()).filter((c) => VALID_CAUSE_SET.has(c)))]
      : [];

    const crisisCapabilities = Array.isArray(doc.crisisCapabilities)
      ? [...new Set(doc.crisisCapabilities.map((c) => String(c || "").trim().toUpperCase()).filter((c) => VALID_CRISIS_SET.has(c)))]
      : [];

    const aiInsight = cleanText(doc.aiInsight, 500);
    const aiEvaluated = Boolean(
      doc.scrapeStatus === "success" &&
        (doc.summarySource === "ai" ||
          aiInsight.length > 5 ||
          doc.isRealNgoSite === false ||
          (doc.trustBreakdown && Number(doc.trustBreakdown.aiAuth) > 0))
    );

    const reg = doc.registrations || {};
    const combinedScrapedText = [
      ngoName,
      siteTitle,
      metaDescription,
      missionStatement,
      aboutExcerpt,
      leadershipNotes,
      impactStats.join(" "),
    ]
      .filter(Boolean)
      .join(" ")
      .trim();

    records.push({
      placeId: doc.placeId,
      ngoName,
      address,
      website: cleanText(doc.website, 300),
      scrapeStatus: doc.scrapeStatus,
      analysisVersion: Number(doc.analysisVersion || 0),
      // Pure pre-AI text features
      siteTitle,
      metaDescription,
      missionStatement,
      aboutExcerpt,
      leadershipNotes,
      impactStats,
      discoveredPageLabels,
      combinedTextLen: combinedScrapedText.length,
      // Structural / credibility signals
      isHttps: Boolean(doc.isHttps),
      foundedYear: typeof doc.foundedYear === "number" ? doc.foundedYear : null,
      hasAnnualReport: Boolean(doc.hasAnnualReport),
      hasTeamPage: Boolean(doc.hasTeamPage),
      hasFinancialPage: Boolean(doc.hasFinancialPage),
      hasDonateUrl: Boolean(doc.donateUrl),
      hasVolunteerUrl: Boolean(doc.volunteerUrl),
      hasAnnualReportUrl: Boolean(doc.annualReportUrl),
      hasTeamUrl: Boolean(doc.teamUrl),
      hasEmail: Boolean(doc.contactEmail),
      phoneCount: Array.isArray(doc.phoneNumbers) ? doc.phoneNumbers.length : 0,
      hasContactAddress: Boolean(doc.contactAddress),
      socialCount: Array.isArray(doc.socialLinks) ? doc.socialLinks.length : 0,
      discoveredPagesCount: Array.isArray(doc.discoveredPages) ? doc.discoveredPages.length : 0,
      has80G: Boolean(reg.has80G),
      has12A: Boolean(reg.has12A),
      hasFcra: Boolean(reg.hasFcra),
      hasCsr1: Boolean(reg.hasCsr1),
      hasDarpan: Boolean(reg.hasDarpan),
      hasEntityReg: Boolean(reg.hasEntityReg),
      googleRating:
        typeof doc.googleRating === "number"
          ? doc.googleRating
          : typeof cached.rating === "number"
            ? cached.rating
            : null,
      googleReviewCount: Number(doc.googleReviewCount || cached.userRatingCount || 0),
      // Clean labels
      causes,
      crisisCapabilities,
      isRealNgoSite: doc.isRealNgoSite === undefined ? null : doc.isRealNgoSite,
      aiEvaluated,
      aiAuthenticityScore:
        doc.trustBreakdown && typeof doc.trustBreakdown.aiAuth === "number"
          ? doc.trustBreakdown.aiAuth
          : null,
      aiInsight,
      summarySource: doc.summarySource || "",
      // Audit metadata (NOT used as features by Python trainer)
      trustScoreRuleRef: typeof doc.trustScore === "number" ? doc.trustScore : null,
    });
  }

  const outDir = path.resolve(__dirname, "../../../ml/data");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, "ngo_dataset.json");

  const payload = {
    exportedAt: new Date().toISOString(),
    totalRecords: records.length,
    withText: records.filter((r) => r.combinedTextLen >= 40).length,
    withCauses: records.filter((r) => r.causes.length > 0 && r.combinedTextLen >= 40).length,
    withAiAuth: records.filter((r) => r.aiEvaluated && r.aiAuthenticityScore !== null).length,
    withCrisis: records.filter((r) => r.crisisCapabilities.length > 0 && r.combinedTextLen >= 40).length,
    nonNgoSites: records.filter((r) => r.isRealNgoSite === false).length,
    records,
  };

  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), "utf8");
  console.log(
    JSON.stringify(
      {
        outPath,
        totalRecords: payload.totalRecords,
        withText: payload.withText,
        withCauses: payload.withCauses,
        withAiAuth: payload.withAiAuth,
        withCrisis: payload.withCrisis,
        nonNgoSites: payload.nonNgoSites,
      },
      null,
      2
    )
  );
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("Failed to export ML dataset:", err);
  process.exit(1);
});
