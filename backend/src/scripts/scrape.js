const { scrapeNgoWebsite } = require("../services/scraperService");
const { analyzeTrust } = require("../services/aiTrustService");

async function main() {
  const [website, name] = process.argv.slice(2);
  if (!website) throw new Error("Usage: npm run scrape -- <website-url> [ngo-name]");
  const scraped = await scrapeNgoWebsite({ websiteUrl: website });
  if (scraped.scrapeStatus !== "success") {
    throw new Error(scraped.scrapeStatus + ": " + scraped.scrapeError);
  }
  const profile = await analyzeTrust({ scraped, ngo: { name: name || "", website } });
  console.log(JSON.stringify(profile, null, 2));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});

