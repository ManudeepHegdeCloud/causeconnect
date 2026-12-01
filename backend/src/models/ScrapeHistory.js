const mongoose = require("mongoose");

const scrapeHistorySchema = new mongoose.Schema(
  {
    sourceKey: { type: String, required: true, index: true },
    sourceUrl: { type: String, required: true },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date },
    status: {
      type: String,
      enum: ["running", "success", "skipped_robots", "error"],
      default: "running",
    },
    recordsFound: { type: Number, default: 0 },
    errorMessage: { type: String, default: "" },
  },
  { timestamps: true }
);

module.exports = mongoose.model("ScrapeHistory", scrapeHistorySchema);
