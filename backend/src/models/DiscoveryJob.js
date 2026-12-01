const mongoose = require("mongoose");

const discoveryJobSchema = new mongoose.Schema(
  {
    origin: {
      type: {
        type: String,
        enum: ["Point"],
        default: "Point",
      },
      coordinates: { type: [Number], required: true },
    },
    radiusKm: { type: Number, required: true },
    status: {
      type: String,
      enum: ["queued", "running", "completed", "failed"],
      default: "queued",
      index: true,
    },
    sourcesRequested: { type: [String], default: [] },
    stats: {
      osmFound: { type: Number, default: 0 },
      scrapedFound: { type: Number, default: 0 },
      persisted: { type: Number, default: 0 },
      duplicatesMerged: { type: Number, default: 0 },
    },
    errorMessage: { type: String, default: "" },
    startedAt: { type: Date },
    finishedAt: { type: Date },
  },
  { timestamps: true }
);

module.exports = mongoose.model("DiscoveryJob", discoveryJobSchema);
