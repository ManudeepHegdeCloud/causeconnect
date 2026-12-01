const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

for (const provider of ["GEMINI", "GROK", "GROQ_AI"]) {
  for (const suffix of ["API_KEY", "API_KEYS"]) process.env[provider + "_" + suffix] = "";
}
process.env.GOOGLE_MAPS_SERVER_KEY = "fixture-key";
process.env.GOOGLE_MAPS_SERVER_KEYS = "";

const { createPageFetcher, publicUrl } = require("../src/services/publicWeb");
const scraper = require("../src/services/scraperService");
const { analyzeTrust, computeTrustScore } = require("../src/services/aiTrustService");
const base = "https://community.example.org";
const mission = "We deliver meals to families and provide flood relief in Bengaluru.";
const pages = {
  "/robots.txt": "User-agent: *\nDisallow: /about\nAllow: /about/team$\nDisallow: /private*",
  "/": '<main><h1>Our mission</h1><p>' + mission + '</p></main><nav><a href="/programs">Programs</a><a href="/financials">Accounts</a><a href="/about">About</a><a href="/about/team">Team</a></nav><footer>Not registered under FCRA. Founded in 2007. <span>80G</span><span>12AB</span> <a href="tel:+919876543210">Call</a></footer>',
  "/programs": '<main><h2>School Meal Program</h2><p>Our volunteers provide meals for 120 students.</p></main><a href="/volunteer">Volunteer</a>',
  "/financials": '<a href="/uploads/2025.pdf">Annual report 2025</a><p>Darpan ID: KA/2012/1234567</p>',
};

function fixtureRequest(visits) {
  return async url => {
    const { pathname, origin } = new URL(url);
    assert.equal(origin, base);
    visits.push(pathname);
    assert.ok(Object.hasOwn(pages, pathname), "unexpected fetch " + pathname);
    return new Response(pages[pathname], { headers: { "Content-Type": pathname === "/robots.txt" ? "text/plain" : "text/html" } });
  };
}

test("extracts a report, program, contact and source URLs within the crawl budget", async () => {
  const visits = [];
  const scraped = await scraper.scrapeNgoWebsite({ websiteUrl: base }, createPageFetcher(fixtureRequest(visits)));
  assert.deepEqual(visits.sort(), ["/", "/financials", "/programs", "/robots.txt"]);
  assert.equal(scraped.scrapeStatus, "success");
  assert.equal(scraped.volunteerUrl, base + "/volunteer");
  assert.equal(scraped.annualReportUrl, base + "/uploads/2025.pdf");
  assert.equal(scraped.registrations.has80G, true);
  assert.equal(scraped.registrations.has12A, true);
  assert.equal(scraped.registrations.hasFcra, false);
  assert.equal(scraped.registrations.darpanId, "KA/2012/1234567");
  assert.equal(scraped.registrationSources.darpanId, base + "/financials");
  assert.equal(scraped.foundedYear, 2007);
  const ngo = { phone: "09876543210", rating: 4.6, userRatingCount: 20 };
  const data = await analyzeTrust({ scraped, ngo });
  assert.equal(data.aiSummary, mission);
  assert.equal(data.summarySource, "website");
  assert.deepEqual(data.causes, ["food"]);
  assert.match(data.beneficiaries, /families/);
  assert.deepEqual(data.programs, ["School Meal Program"]);
  assert.deepEqual(data.crisisCapabilities, ["FL"]);
  assert.deepEqual(data.trustBreakdown, { legal: 25, transparency: 19, digital: 16, reputation: 15, aiAuth: 0 });
  assert.equal(data.trustScore, 75);
  assert.equal(computeTrustScore({ scraped, ngo, aiData: { aiUsed: true, isRealNgoSite: false } }).total, null);
});

test("rejects restricted destinations, oversized pages, and blocked crawl paths", async () => {
  for (const url of ["file:///tmp/test", "http://localhost/", "http://127.0.0.1/", "http://[::1]/", "https://user@site.org"]) {
    assert.throws(() => publicUrl(url));
  }
  const fetchPage = createPageFetcher(async url => {
    const { pathname } = new URL(url);
    if (pathname === "/robots.txt") return new Response(pages[pathname]);
    if (pathname === "/redirect") return Response.redirect("http://127.0.0.1/");
    if (pathname === "/about/team") return new Response("<p>Team page</p>", { headers: { "content-type": "text/html" } });
    if (pathname === "/large") return new Response("x".repeat(2 * 1024 * 1024 + 1), { headers: { "content-type": "text/html" } });
    throw new Error("unexpected fetch");
  });
  assert.equal((await fetchPage(base + "/private/report", 500)).status, 403);
  assert.equal((await fetchPage(base + "/about/team", 500)).ok, true);
  assert.equal((await fetchPage(base + "/redirect", 500)).ok, false);
  assert.match((await fetchPage(base + "/large", 500)).error, /size limit/);
  const missing = await analyzeTrust({ ngo: {}, scraped: { scrapeStatus: "blocked" } });
  assert.equal(missing.trustScore, null);
});

test("nearby search queues once, polling returns results, and profile reads saved evidence", async t => {
  const db = require("../src/config/db");
  const model = require("../src/models/NgoEnrichment");
  const placesCache = require("../src/models/PlacesSearchCache");
  const AdminUser = require("../src/models/AdminUser");
  const { signAuthToken } = require("../src/utils/adminAuth");
  const saved = new Map();
  const visits = [];
  t.mock.method(db, "isDbConnected", () => true);
  const testUser = { _id: "65f000000000000000000001", email: "tester@example.com", name: "Tester", active: true };
  t.mock.method(AdminUser, "findById", () => ({ select: () => ({ lean: async () => testUser }) }));
  const authToken = signAuthToken(testUser);
  t.mock.method(placesCache, "findOne", () => ({ lean: async () => null }));
  t.mock.method(placesCache, "findOneAndUpdate", async () => {});
  t.mock.method(model, "find", ({ placeId }) => ({ lean: async () => placeId.$in.map(id => saved.get(id)).filter(Boolean) }));
  t.mock.method(model, "findOneAndReplace", async ({ placeId }, record) => {
    const doc = new model(record);
    await doc.validate();
    saved.set(placeId, doc.toObject({ flattenMaps: true }));
  });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const originalScrape = scraper.scrapeNgoWebsite;
  t.mock.method(scraper, "scrapeNgoWebsite", async params => {
    await gate;
    return originalScrape(params, createPageFetcher(fixtureRequest(visits)));
  });
  t.mock.method(global, "fetch", async (url, options) => {
    assert.match(url, /^https:\/\/places.googleapis.com\//);
    const name = JSON.parse(options.body).textQuery;
    return Response.json({ places: [{ id: "fixture", displayName: { text: name === "Bangalore" ? "Bangalore" : "Fixture Trust" },
      location: { latitude: 12.97, longitude: 77.59 }, websiteUri: base }] });
  });

  const app = require("../src/app");
  const socketPath = process.platform === "win32" ? "\\\\.\\pipe\\trustaid-test-" + process.pid : path.join(os.tmpdir(), "trustaid-test-" + process.pid + ".sock");
  const server = app.listen(socketPath);
  await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
  t.after(() => { release(); return new Promise(resolve => server.close(resolve)); });
  function read(route, { headers = { Authorization: `Bearer ${authToken}` }, expectedStatus = 200 } = {}) {
    return new Promise((resolve, reject) => http.get({ socketPath, path: route, headers }, res => {
      let body = "";
      res.on("data", chunk => { body += chunk; });
      res.on("end", () => {
        try { assert.equal(res.statusCode, expectedStatus); resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    }).on("error", reject));
  }
  const nearby = "/api/ngos/nearby?location=Bangalore&radius=10";
  await read(nearby, { headers: {}, expectedStatus: 401 });
  const first = await read(nearby);
  assert.equal(first.ngos[0].enrichmentStatus, "pending");
  await read(nearby);
  release();
  for (let attempt = 0; attempt < 50 && !saved.size; attempt++) await new Promise(r => setTimeout(r, 10));
  const poll = await read("/api/ngos/enrichment?placeIds=fixture");
  assert.equal(poll.enrichments.fixture.scrapeStatus, "success");
  const profile = await read("/api/ngos/fixture");
  assert.equal(profile.registrationSources.darpanId, base + "/financials");
  assert.equal((await read(nearby)).ngos[0].trustScore, profile.trustScore);
  assert.equal(visits.filter(p => p === "/").length, 1);
});

