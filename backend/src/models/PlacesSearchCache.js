const mongoose = require("mongoose");

/**
 * L2 persistent MongoDB cache for Google Places API search results.
 * Prevents burning the daily Places API quota when searches are repeated
 * or the server restarts. Automatically expires after 24 hours.
 */
const placesSearchCacheSchema = new mongoose.Schema({
  cacheKey: { type: String, required: true, unique: true, index: true },
  records:  { type: [mongoose.Schema.Types.Mixed], default: [] },
  createdAt: { type: Date, default: Date.now, expires: 60 * 60 * 24 },
});

module.exports = mongoose.model("PlacesSearchCache", placesSearchCacheSchema);
