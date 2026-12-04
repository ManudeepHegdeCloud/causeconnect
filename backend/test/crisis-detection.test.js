const test = require("node:test");
const assert = require("node:assert/strict");

const { getAlertsNear } = require("../src/services/crisisService");

test("crisisService detects local USGS earthquakes and Open-Meteo flood/storm hazards with metrics", async (t) => {
  t.mock.method(global, "fetch", async (url) => {
    const u = String(url);
    if (u.includes("earthquake.usgs.gov")) {
      return Response.json({
        features: [
          {
            id: "usgs-test-1",
            geometry: { coordinates: [77.65, 12.99, 10] },
            properties: {
              mag: 4.8,
              place: "12 km E of Bengaluru",
              time: Date.now(),
              tsunami: 0,
              url: "https://earthquake.usgs.gov/earthquakes/eventpage/test1",
            },
          },
        ],
      });
    }
    if (u.includes("api.open-meteo.com")) {
      return Response.json([
        {
          current: {
            temperature_2m: 29,
            precipitation: 18,
            rain: 18,
            wind_speed_10m: 62,
            wind_gusts_10m: 82,
            weather_code: 95,
          },
          daily: {
            precipitation_sum: [88, 12],
            wind_speed_10m_max: [65, 30],
            temperature_2m_max: [31, 30],
          },
        },
        {
          current: { temperature_2m: 26, precipitation: 0, rain: 0, wind_speed_10m: 12, weather_code: 1 },
          daily: { precipitation_sum: [0, 0], wind_speed_10m_max: [15, 14], temperature_2m_max: [28, 28] },
        },
      ]);
    }
    if (u.includes("gdacs.org")) {
      return Response.json({
        features: [
          {
            geometry: { coordinates: [78.6, 11.3] },
            properties: {
              eventid: 1104121,
              episodeid: 1,
              eventtype: "FL",
              name: "Old Expired Flood",
              country: "India",
              alertlevel: "Orange",
              fromdate: "2026-08-09T01:00:00",
              todate: "2026-10-07T01:00:00",
              iscurrent: "false",
            },
          },
        ],
      });
    }
    if (u.includes("bigdatacloud.net")) {
      return Response.json({ city: "Bengaluru", principalSubdivision: "Karnataka", countryName: "India" });
    }
    if (u.includes("reliefweb.int")) {
      return Response.json({ data: [] });
    }
    return Response.json({});
  });

  const alerts = await getAlertsNear({ lat: 12.97, lng: 77.59, radiusKm: 300, query: "Bengaluru" });
  assert.ok(alerts.length >= 3, "Expected EQ, FL, and TC alerts");

  const eq = alerts.find((a) => a.type === "EQ");
  assert.ok(eq);
  assert.equal(eq.source, "USGS Seismic Network");
  assert.ok(eq.locationName.includes("Bengaluru"));
  assert.ok(eq.metrics.some((m) => m.includes("Magnitude 4.8")));
  assert.ok(Array.isArray(eq.actionChecklist) && eq.actionChecklist.length >= 2);

  const fl = alerts.find((a) => a.type === "FL");
  assert.ok(fl);
  assert.equal(fl.source, "Open-Meteo Live Telemetry");
  assert.equal(fl.locationName, "Bengaluru, Karnataka");
  assert.ok(fl.metrics.some((m) => m.includes("88 mm")));

  const tc = alerts.find((a) => a.type === "TC");
  assert.ok(tc);
  assert.ok(tc.metrics.some((m) => m.includes("65 km/h")));
});
