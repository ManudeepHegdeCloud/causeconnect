/**
 * Geocoding service — NOT used by TrustAid.
 *
 * The Geocoding API is not enabled for this project. Coordinates are obtained
 * directly from Places API (New) responses (see placesService.js).
 *
 * If an NGO record has an address but no coordinates, the record is flagged
 * with locationUnresolved: true rather than attempting geocoding.
 *
 * This file is intentionally left as a stub to make that decision explicit.
 */

async function geocodeAddress(_address) {
  throw Object.assign(
    new Error("Geocoding API is not enabled for this project"),
    {
      statusCode: 501,
      publicMessage:
        "Geocoding is not available. Use Places API coordinates instead.",
    }
  );
}

module.exports = { geocodeAddress };
