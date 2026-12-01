const mongoose = require("mongoose");
const {
  NGO_CATEGORIES,
  VERIFICATION_STATUSES,
  SOURCE_TYPES,
} = require("../config/constants");

const sourceSchema = new mongoose.Schema(
  {
    type: { type: String, enum: SOURCE_TYPES, required: true },
    name: { type: String, required: true, trim: true },
    url: { type: String, trim: true, default: "" },
    externalId: { type: String, trim: true, default: "" },
    extractedAt: { type: Date, default: Date.now },
    confidence: { type: Number, min: 0, max: 1, default: 0.5 },
  },
  { _id: false }
);

const ngoSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    normalizedName: { type: String, required: true, index: true },
    description: { type: String, default: "", trim: true },
    category: {
      type: String,
      enum: NGO_CATEGORIES,
      default: "other",
      index: true,
    },
    /**
     * GeoJSON Point. Only present when coordinates were returned by
     * Places API (New). If the API returned no geometry, this field
     * is omitted and locationUnresolved is set to true.
     */
    location: {
      type: {
        type: String,
        enum: ["Point"],
      },
      coordinates: {
        type: [Number],
        validate: {
          validator(value) {
            return (
              Array.isArray(value) &&
              value.length === 2 &&
              value[0] >= -180 &&
              value[0] <= 180 &&
              value[1] >= -90 &&
              value[1] <= 90
            );
          },
          message: "GeoJSON coordinates must be [longitude, latitude]",
        },
      },
    },
    /**
     * True when the record has an address but no usable coordinates.
     * Coordinates are NEVER invented; this flag signals that the record
     * requires a future human or automated location resolution step.
     */
    locationUnresolved: { type: Boolean, default: false, index: true },
    address: { type: String, default: "", trim: true },
    phone: { type: String, default: "", trim: true },
    email: { type: String, default: "", trim: true, lowercase: true },
    website: { type: String, default: "", trim: true },
    registration: {
      number: { type: String, default: "", trim: true },
      body: { type: String, default: "", trim: true },
      country: { type: String, default: "", trim: true },
    },
    sources: { type: [sourceSchema], default: [] },
    verificationStatus: {
      type: String,
      enum: VERIFICATION_STATUSES,
      default: "discovered",
      index: true,
    },
    verificationNotes: { type: String, default: "" },
    lastDiscoveredAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

// Sparse index: only documents that have a location field are indexed
ngoSchema.index({ location: "2dsphere" }, { sparse: true });
ngoSchema.index({ name: "text", description: "text", address: "text" });

module.exports = mongoose.model("Ngo", ngoSchema);
