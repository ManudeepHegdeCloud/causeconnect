/**
 * Orchestrates NGO discovery via Google Places API (New).
 *
 * Coordinates come directly from Places API responses — Geocoding API
 * is not used at any point. Records without geometry are flagged as
 * locationUnresolved rather than having coordinates invented.
 */

const { findNgosNearWithPlaces } = require("./placesService");

/**
 * Discover NGOs near the given coordinates.
 *
 * @param {{ lat: number, lng: number, radiusKm: number }} params
 * @returns {Promise<object[]>} Normalised NGO records
 */
async function discoverNearby({ lat, lng, radiusKm, category }) {
  return findNgosNearWithPlaces({ lat, lng, radiusKm, category });
}

module.exports = { discoverNearby };
