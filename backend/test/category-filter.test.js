const test = require("node:test");
const assert = require("node:assert/strict");

const db = require("../src/config/db");
const env = require("../src/config/env");
const { findNgosNearWithPlaces } = require("../src/services/placesService");
const ngoController = require("../src/controllers/ngoController");

test("category=animal_welfare sends only animal queries and filters unrelated enriched NGOs", async (t) => {
  const origKeys = [...env.googleMapsServerKeys];
  if (!env.googleMapsServerKeys.length) env.googleMapsServerKeys.push("test-key");
  t.after(() => {
    env.googleMapsServerKeys.length = 0;
    env.googleMapsServerKeys.push(...origKeys);
  });

  t.mock.method(db, "isDbConnected", () => false);
  const sentQueries = [];
  t.mock.method(global, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    sentQueries.push(body.textQuery);
    return Response.json({
      places: [
        {
          id: "animal-1",
          displayName: { text: "Charlie's Animal Rescue Centre" },
          location: { latitude: 12.97, longitude: 77.59 },
        },
        {
          id: "edu-1",
          displayName: { text: "Bright Future School Trust" },
          location: { latitude: 12.98, longitude: 77.60 },
        },
      ],
    });
  });

  const places = await findNgosNearWithPlaces({
    lat: 12.97,
    lng: 77.59,
    radiusKm: 15,
    category: "animal_welfare",
  });
  assert.ok(sentQueries.length >= 1);
  assert.ok(sentQueries.every((q) => /animal/i.test(q)), `Unexpected non-animal queries: ${sentQueries}`);
  assert.equal(places.length, 2);

  // Verify controller helper drops unrelated enriched education NGOs and ranks animal matches first
  const ranked = ngoController._filterAndRankByCategory(
    [
      { placeId: "edu-1", name: "Bright Future School Trust", causes: ["education"], distanceKm: 1.0 },
      { placeId: "animal-1", name: "Charlie's Animal Rescue Centre", causes: ["animal_welfare"], distanceKm: 4.5 },
      { placeId: "unriched-1", name: "Karuna Trust", causes: [], distanceKm: 2.0 },
    ],
    "animal_welfare"
  );
  assert.deepEqual(ranked.map((r) => r.placeId), ["animal-1", "unriched-1"]);
});
