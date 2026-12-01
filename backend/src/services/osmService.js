/**
 * OpenStreetMap Overpass integration — superseded by Places API (New).
 *
 * NGO discovery now uses Google Places API (New) via placesService.js,
 * which returns coordinates directly without needing Geocoding API.
 *
 * This module is retained as a stub for future OSM augmentation (Stage 2+)
 * and must NOT call geocodingService or invent coordinates.
 */

const env = require("../config/env");

async function findNgosNear({ lat, lng, radiusKm }) {
  throw Object.assign(
    new Error("OSM discovery is deferred — using Places API (New) instead"),
    {
      statusCode: 501,
      publicMessage:
        "OSM Overpass discovery is not active. Use /ngos/nearby for Places API results.",
      context: { lat, lng, radiusKm, endpoint: env.overpassApiUrl },
    }
  );
}

module.exports = { findNgosNear };
