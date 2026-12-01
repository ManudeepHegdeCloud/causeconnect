const mongoose = require("mongoose");

const dataSourceSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true },
    name: { type: String, required: true, trim: true },
    type: {
      type: String,
      enum: ["openstreetmap", "web_directory", "official_site"],
      required: true,
    },
    baseUrl: { type: String, required: true, trim: true },
    robotsTxtUrl: { type: String, default: "", trim: true },
    enabled: { type: Boolean, default: false },
    scrapingApproved: { type: Boolean, default: false },
    rateLimitMs: { type: Number, default: 2000, min: 250 },
    notes: { type: String, default: "" },
    extractorKey: { type: String, default: "", trim: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model("DataSource", dataSourceSchema);
