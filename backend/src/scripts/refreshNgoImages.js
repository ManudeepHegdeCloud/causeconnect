/**
 * Upgrades existing MongoDB ngoenrichments records that lack a valid hero image
 * (or only captured a tiny sharelink/logo/favicon) using the multi-source image
 * extractor & binary dimension prober in scraperService.js.
 *
 * Run: node src/scripts/refreshNgoImages.js (from backend/)
 */

const mongoose = require("mongoose");
const { connectDb } = require("../config/db");
const NgoEnrichment = require("../models/NgoEnrichment");
const { scrapeNgoWebsite } = require("../services/scraperService");

async function main() {
  await connectDb();
  const candidates = await NgoEnrichment.find({
    scrapeStatus: "success",
    website: { $exists: true, $ne: "" },
    $or: [
      { ogImage: { $in: ["", null] } },
      { ogImage: { $regex: /sharelink|favicon|apple-touch|logo/i } },
    ],
  })
    .select("placeId ngoName website ogImage")
    .lean();

  let updated = 0;
  let scanned = 0;
  const concurrency = 4;
  let idx = 0;

  async function worker() {
    while (idx < candidates.length) {
      const doc = candidates[idx++];
      scanned++;
      try {
        const res = await scrapeNgoWebsite({
          websiteUrl: doc.website,
          ngoName: doc.ngoName || "",
        });
        if (res.ogImage && res.ogImage !== doc.ogImage) {
          await NgoEnrichment.updateOne(
            { placeId: doc.placeId },
            { $set: { ogImage: res.ogImage } }
          );
          updated++;
        }
      } catch {
        // skip unreachable or timed-out sites
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, worker));
  console.log(JSON.stringify({ matchedForUpgrade: candidates.length, scanned, updated }, null, 2));
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error("Image refresh failed:", err);
  process.exit(1);
});
