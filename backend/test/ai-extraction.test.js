const { test } = require("node:test");
const assert = require("node:assert/strict");

for (const provider of ["GEMINI", "GROK", "GROQ_AI"]) {
  process.env[provider + "_API_KEY"] = "";
  process.env[provider + "_API_KEYS"] = "";
}
process.env.GEMINI_API_KEY = "fixture-key";
const { analyzeTrust } = require("../src/services/aiTrustService");

test("validates Gemini JSON and falls back to the website when the assessment is incomplete", async t => {
  const scraped = { scrapeStatus: "success", rawText: "We provide free meals to students.",
    missionStatement: "We provide free meals to students.", registrations: {}, programNames: ["Lunch Club"] };
  let assessment = { summary: "Offers school lunches.", causes: ["food", "unsupported"], programs: ["Lunch Club"],
    isRealNgoSite: true, aiAuthenticityScore: 8, crisisCapabilities: ["invalid"] };
  t.mock.method(global, "fetch", async (url, options) => {
    assert.match(url, /generativelanguage\.googleapis\.com/);
    assert.ok(JSON.parse(options.body).contents[0].parts[0].text.includes(scraped.rawText));
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(assessment) }] } }] });
  });
  const input = { scraped, ngo: { name: "Community Trust" } };
  const ai = await analyzeTrust(input);
  assert.equal(ai.summarySource, "ai");
  assert.equal(ai.trustBreakdown.aiAuth, 8);
  assert.deepEqual(ai.causes, ["food"]);
  assert.deepEqual(ai.crisisCapabilities, []);
  assessment = { summary: "Missing assessment" };
  const fallback = await analyzeTrust(input);
  assert.equal(fallback.summarySource, "website");
  assert.equal(fallback.trustBreakdown.aiAuth, 0);
  assert.equal(fallback.aiSummary, scraped.missionStatement);
});

